import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { bs, usd } from '../lib/format'
import { canCancelOrders, isKitchen, type Role } from './roles'
import type { DriverPosition } from '../lib/geo'
import DriverDialog from './DriverDialog'
import { IconPlus } from './icons'
import ManualOrder from './ManualOrder'
import { useLiveEvents } from './useLiveEvents'

type PanelOrder = {
  id: string
  number: number
  status: string
  channel: string
  fulfillment: 'delivery' | 'pickup'
  created_at: string
  scheduled_for: string | null
  when_label: string
  customer_name: string
  customer_phone: string
  zone_name: string | null
  address: string | null
  map_url: string | null
  notes: string | null
  payment_label: string
  rider_id: string | null
  rider_name: string | null
  delivery_stage: string | null
  delivery_note: string | null
  driver: DriverPosition | null
  total_usd_cents: number
  total_bs_cents: number
  items: { name: string; quantity: number; options: string[]; note: string | null }[]
}

// El aviso llega al instante por WebSocket; esta consulta es solo el respaldo si la conexión se cae.
const POLL_MS = 30_000
const LATE_MINUTES = 30
const SCHEDULED_AHEAD_MIN = 60

type Column = { key: string; title: string; empty: string; filter: (o: PanelOrder, now: number) => boolean }

const isFarScheduled = (o: PanelOrder, now: number) =>
  o.scheduled_for != null && new Date(o.scheduled_for).getTime() - now > SCHEDULED_AHEAD_MIN * 60_000

const COLUMNS: Column[] = [
  { key: 'new', title: 'Nuevos', empty: 'Sin pedidos por aceptar', filter: (o, now) => o.status === 'new' && !isFarScheduled(o, now) },
  { key: 'preparing', title: 'En preparación', empty: 'La cocina está libre', filter: (o) => o.status === 'preparing' },
  { key: 'ready', title: 'Listos o en camino', empty: 'Nada esperando salida', filter: (o) => o.status === 'ready' || o.status === 'on_the_way' },
  { key: 'scheduled', title: 'Programados', empty: 'Sin pedidos para más tarde', filter: (o, now) => o.status === 'new' && isFarScheduled(o, now) },
]

function nextActions(o: PanelOrder): [string, string][] {
  switch (o.status) {
    case 'new':
      return [['preparing', 'Preparar']]
    case 'preparing':
      return [['ready', 'Marcar listo']]
    case 'ready':
      return o.fulfillment === 'delivery' ? [['on_the_way', 'Salió']] : [['delivered', 'Entregado']]
    case 'on_the_way':
      return [['delivered', 'Entregado']]
    default:
      return []
  }
}

/** `dispatch`: el plan incluye asignar motorizados y seguirlos. */
export default function OrdersBoard({ slug, role, dispatch }: { slug: string; role: Role; dispatch: boolean }) {
  const [manual, setManual] = useState(false)
  const [created, setCreated] = useState<number | null>(null)
  const [orders, setOrders] = useState<PanelOrder[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [soundOn, setSoundOn] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const seen = useRef<Set<string> | null>(null)
  const audio = useRef<AudioContext | null>(null)
  const liveRef = useRef(false)
  // Aviso visible de pedidos nuevos: sirve con el teléfono en silencio y para quien no oye.
  const [fresh, setFresh] = useState<number[]>([])

  const notify = useCallback((numbers: number[]) => {
    ring(audio.current)
    if (numbers.length) setFresh((prev) => [...new Set([...prev, ...numbers])])
    navigator.vibrate?.([200, 100, 200])
  }, [])

  useEffect(() => {
    const base = document.title.replace(/^\(\d+\) /, '')
    document.title = fresh.length ? `(${fresh.length}) ${base}` : base
    return () => {
      document.title = base
    }
  }, [fresh.length])

  const load = useCallback(async () => {
    try {
      const list = await api<PanelOrder[]>(`/api/panel/${encodeURIComponent(slug)}/orders`, { auth: true })
      const ids = new Set(list.filter((o) => o.status !== 'pending_payment').map((o) => o.id))
      // Sin conexión en vivo, el sonido sale al detectar un pedido nuevo en la consulta de respaldo.
      if (!liveRef.current && seen.current) {
        const added = list.filter((o) => ids.has(o.id) && !seen.current!.has(o.id)).map((o) => o.number)
        if (added.length) notify(added)
      }
      seen.current = ids
      setOrders(list)
      setNow(Date.now())
      setError(null)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No pudimos cargar los pedidos.')
    }
  }, [slug, notify])

  const [battery, setBattery] = useState<Record<string, number | null>>({})
  const [riding, setRiding] = useState<PanelOrder | null>(null)

  const live = useLiveEvents(slug, (event) => {
    if (event.type === 'driver.location_updated') {
      const id = String(event.order_id)
      setOrders((prev) => prev?.map((o) => (o.id === id ? { ...o, driver: event.driver as DriverPosition } : o)) ?? null)
      setBattery((prev) => ({ ...prev, [id]: (event.battery as number | null) ?? null }))
      return
    }
    if (event.type === 'order.new' || event.type === 'order.paid') notify(typeof event.number === 'number' ? [event.number] : [])
    if (event.type.startsWith('order.') || event.type === 'hello') load()
  })
  liveRef.current = live

  useEffect(() => {
    load()
    const timer = window.setInterval(load, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  async function move(order: PanelOrder, status: string) {
    try {
      const updated = await api<PanelOrder>(`/api/panel/${encodeURIComponent(slug)}/orders/${order.id}`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify({ status }),
      })
      setOrders((prev) => prev?.map((o) => (o.id === updated.id ? updated : o)) ?? null)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo cambiar el estado.')
      load()
    }
  }

  function enableSound() {
    // El navegador solo deja sonar después de un toque del usuario.
    audio.current ??= new AudioContext()
    audio.current.resume()
    ring(audio.current)
    setSoundOn(true)
  }

  if (!orders && !error) return <div className="skeleton-row tall" aria-busy="true" />

  const closed = (orders ?? []).filter((o) => o.status === 'delivered' || o.status === 'cancelled')
  const active = (orders ?? []).length - closed.length

  return (
    <section className="orders">
      <div className="orders-bar">
        <span className={`live-chip ${live ? 'on' : ''}`} title={live ? 'Conectado en vivo' : 'Reconectando…'}>
          <i aria-hidden="true" />
          {live ? 'En vivo' : 'Reconectando…'}
        </span>
        {orders && (
          <span className="orders-count">
            {plural(active, 'pedido activo', 'pedidos activos')} · {plural(closed.length, 'cerrado', 'cerrados')} hoy
          </span>
        )}
        {canCancelOrders(role) && (
          <button className="btn btn-primary small new-order-btn" onClick={() => setManual(true)}>
            <IconPlus size={16} /> Nuevo pedido
          </button>
        )}
        <button className={`btn small btn-outline sound-btn ${soundOn ? 'is-on' : ''}`} onClick={enableSound} disabled={soundOn}>
          <SoundIcon on={soundOn} />
          {soundOn ? 'Sonido activo' : 'Activar sonido'}
        </button>
      </div>
      {error && <p className="notice notice-closed">{error}</p>}
      <div role="alert" aria-live="assertive">
        {fresh.length > 0 && (
          <div className="new-order-banner">
            <strong>
              {fresh.length === 1 ? `Pedido nuevo #${fresh[0]}` : `${fresh.length} pedidos nuevos: #${fresh.join(', #')}`}
            </strong>
            <button className="btn" onClick={() => setFresh([])}>
              Visto
            </button>
          </div>
        )}
      </div>

      <div className="board">
        {COLUMNS.map((col) => {
          const list = (orders ?? []).filter((o) => col.filter(o, now))
          return (
            <div key={col.key} className={`board-col col-${col.key}`}>
              <h3>
                <span className="col-dot" aria-hidden="true" />
                {col.title} <span className="count">{list.length}</span>
              </h3>
              {list.length === 0 && <p className="col-empty">{col.empty}</p>}
              {list.map((o) => (
                <OrderCard key={o.id} order={o} now={now} role={role} battery={battery[o.id]} onMove={(s) => move(o, s)} onRider={dispatch ? () => setRiding(o) : undefined} />
              ))}
            </div>
          )
        })}
      </div>

      {closed.length > 0 && (
        <details className="closed-orders">
          <summary>Cerrados hoy ({closed.length})</summary>
          <ul>
            {closed.map((o) => (
              <li key={o.id}>
                #{o.number} · {o.customer_name} · {usd(o.total_usd_cents)} ·{' '}
                {o.status === 'cancelled' ? 'Cancelado' : 'Entregado'}
                {o.delivery_note && ` · ${o.delivery_note}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      {riding && (
        <DriverDialog
          slug={slug}
          order={orders?.find((o) => o.id === riding.id) ?? riding}
          position={orders?.find((o) => o.id === riding.id)?.driver ?? null}
          onClose={() => setRiding(null)}
        />
      )}
      {manual && (
        <ManualOrder
          slug={slug}
          onClose={() => setManual(false)}
          onCreated={(n) => {
            setManual(false)
            setCreated(n)
            // Lo cargó esta misma pantalla: el aviso de «pedido nuevo» sobra aquí (en cocina sí sale).
            setFresh((prev) => prev.filter((x) => x !== n))
            load()
            window.setTimeout(() => setCreated(null), 4000)
          }}
        />
      )}
      <div className={`toast${created !== null ? ' show' : ''}`} role="status" aria-live="polite">
        {created !== null && `Pedido #${created} creado. Ya está en «Nuevos».`}
      </div>
    </section>
  )
}

function OrderCard({
  order: o,
  now,
  role,
  battery,
  onMove,
  onRider,
}: {
  order: PanelOrder
  now: number
  role: Role
  battery?: number | null
  onMove: (s: string) => void
  onRider?: () => void
}) {
  // La cocina solo pasa a «En preparación» y «Listo»; la entrega y la cancelación son de caja.
  const actions = nextActions(o).filter(([s]) => !isKitchen(role) || s === 'preparing' || s === 'ready')
  const ref = o.scheduled_for ?? o.created_at
  const minutes = Math.floor((now - new Date(ref).getTime()) / 60_000)
  const late = ['new', 'preparing'].includes(o.status) && minutes > LATE_MINUTES

  return (
    <article className={`order-card st-${o.status} ${late ? 'late' : ''}`}>
      <header>
        <strong>#{o.number}</strong>
        <span className={`pill pill-${o.fulfillment}`}>{o.fulfillment === 'delivery' ? 'Delivery' : 'Pick-up'}</span>
        {o.channel === 'whatsapp' && <span className="pill">WhatsApp</span>}
        {o.channel === 'web' && <span className="pill pill-paid">Pagado</span>}
        {o.channel === 'manual' && <span className="pill pill-manual">Caja</span>}
        <span className={`order-age ${late ? 'is-late' : ''}`}>{late ? `Atrasado ${minutes} min` : o.scheduled_for ? o.when_label : `hace ${Math.max(0, minutes)} min`}</span>
      </header>
      <ul className="order-items">
        {o.items.map((i, idx) => (
          <li key={idx}>
            <b>{i.quantity}×</b> {i.name}
            {i.options.length > 0 && <small>{i.options.join(', ')}</small>}
            {i.note && <small className="note">Nota: {i.note}</small>}
          </li>
        ))}
      </ul>
      <p className="order-meta">
        <b>{o.customer_name}</b> · <a href={`tel:${o.customer_phone}`}>{o.customer_phone}</a>
        {o.fulfillment === 'delivery' && (
          <>
            <br />
            {o.zone_name}: {o.address}
            {o.map_url && (
              <>
                {' '}
                <a href={o.map_url} target="_blank" rel="noreferrer">
                  Ver en el mapa
                </a>
              </>
            )}
          </>
        )}
        {o.notes && (
          <>
            <br />
            <i>{o.notes}</i>
          </>
        )}
      </p>
      {o.fulfillment === 'delivery' && (o.rider_name || o.driver || o.delivery_stage) && <RiderLine order={o} battery={battery} />}
      <footer>
        <span>
          <b className="order-total">{usd(o.total_usd_cents)}</b> <small>{bs(o.total_bs_cents)}</small>
          <br />
          <small>{o.payment_label}</small>
        </span>
        <span className="order-actions">
          {canCancelOrders(role) && ['new', 'preparing'].includes(o.status) && (
            <button
              className="btn btn-ghost small"
              onClick={() => window.confirm(`¿Cancelar el pedido #${o.number}?`) && onMove('cancelled')}
            >
              Cancelar
            </button>
          )}
          {onRider && o.fulfillment === 'delivery' && !isKitchen(role) && ['preparing', 'ready', 'on_the_way'].includes(o.status) && (
            <button className="btn btn-outline small" onClick={onRider}>
              Motorizado
            </button>
          )}
          {actions.map(([s, label]) => (
            <button key={s} className="btn btn-primary small" onClick={() => onMove(s)}>
              {label}
            </button>
          ))}
        </span>
      </footer>
    </article>
  )
}

const LIVE_MS = 60_000
const STAGES: Record<string, string> = {
  at_store: 'esperando en el local',
  picked_up: 'ya lo recogió',
  on_the_way: 'en camino',
  arriving: 'afuera del cliente',
}

/** Quién lo lleva, en qué va y si su GPS está transmitiendo. */
function RiderLine({ order: o, battery }: { order: PanelOrder; battery?: number | null }) {
  // Se recalcula con cada aviso y en cada consulta de respaldo del tablero.
  const age = o.driver ? Date.now() - new Date(o.driver.updated_at).getTime() : null
  const live = age != null && age < LIVE_MS
  const gps =
    age == null ? 'GPS apagado' : live ? 'GPS en vivo' : `Sin GPS desde hace ${Math.max(1, Math.round(age / 60_000))} min`
  return (
    <p className={`rider-line ${live ? 'is-live' : ''}`}>
      <i aria-hidden="true" />
      <span>
        <b>{o.rider_name ?? 'Motorizado'}</b>
        {o.delivery_stage && STAGES[o.delivery_stage] ? `, ${STAGES[o.delivery_stage]}` : ''} · {gps}
        {live && battery != null && battery <= 20 && ` · Batería ${battery} %`}
      </span>
    </p>
  )
}

function plural(n: number, one: string, many: string) {
  return `${n} ${n === 1 ? one : many}`
}

function SoundIcon({ on }: { on: boolean }) {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M11 5 6 9H3v6h3l5 4z" />
      {on ? <path d="M15.5 8.5a5 5 0 0 1 0 7M18.5 5.5a9 9 0 0 1 0 13" /> : <path d="m16 9 6 6M22 9l-6 6" />}
    </svg>
  )
}

function ring(ctx: AudioContext | null) {
  if (!ctx) return
  const t = ctx.currentTime
  ;[0, 0.18].forEach((offset, i) => {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    osc.frequency.value = i === 0 ? 880 : 1320
    gain.gain.setValueAtTime(0.0001, t + offset)
    gain.gain.exponentialRampToValueAtTime(0.3, t + offset + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, t + offset + 0.16)
    osc.connect(gain).connect(ctx.destination)
    osc.start(t + offset)
    osc.stop(t + offset + 0.18)
  })
}
