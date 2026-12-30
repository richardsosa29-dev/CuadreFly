import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { bs, usd } from '../lib/format'
import DeliveryMap from '../lib/DeliveryMap'
import { distanceKm, km, remaining, type DriverPosition, type LatLng } from '../lib/geo'
import { WhatsAppIcon } from '../store/StorePage'
import type { Charge, RiderOrder, Stage } from './api'
import type { Pending } from './RiderApp'
import type { GpsState } from './useGeoTracker'

const GPS_TEXT: Record<GpsState, string> = {
  off: 'GPS apagado',
  searching: 'Buscando GPS…',
  live: 'GPS activo · En línea',
  offline: 'Reconectando señal…',
}

type Props = {
  order: RiderOrder
  gps: { state: GpsState; mine: DriverPosition | null }
  sharing: boolean
  onShare: (on: boolean) => void
  pending: Pending | null
  problem: string | null
  onAdvance: (p: Pending) => Promise<string | null>
  onBack?: () => void
  onLogout?: () => void
}

/** Una entrega: a dónde ir, qué cobrar y un solo botón grande con el paso que sigue. */
export default function Ride({ order: o, gps, sharing, onShare, pending, problem, onAdvance, onBack, onLogout }: Props) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [closing, setClosing] = useState(false)

  // Sin señal se sigue adelante con lo que ya marcó: se enviará solo.
  const stage = pending?.status ?? o.stage
  const toCustomer = stage === 'on_the_way' || stage === 'arriving' || stage === 'delivered'
  const next = nextStep(stage, o)

  async function go(p: Pending) {
    setBusy(true)
    setError(null)
    // El mismo toque enciende el GPS: el navegador pide el permiso cuando la persona hace algo.
    if (o.map && !sharing && p.status !== 'delivered') onShare(true)
    const why = await onAdvance(p)
    setBusy(false)
    if (why) setError(why)
    return why
  }

  return (
    <main className="ride-app">
      <header className="ride-top">
        {onBack && (
          <button type="button" className="btn ride-back" onClick={onBack} aria-label="Volver a tus entregas">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m15 5-7 7 7 7" />
            </svg>
          </button>
        )}
        <div>
          <p>{o.store_name}</p>
          <h1>Pedido #{o.number}</h1>
        </div>
        {o.map && (
          <button
            type="button"
            className={`gps gps-${gps.state}`}
            onClick={() => onShare(!sharing)}
            aria-label={`${GPS_TEXT[gps.state]}. ${sharing ? 'Dejar de compartir' : 'Activar'}`}
          >
            <i aria-hidden="true" />
            <span role="status">{GPS_TEXT[gps.state]}</span>
          </button>
        )}
      </header>

      {(error || problem) && !closing && (
        <p className="form-error" role="alert">
          {error ?? problem}
        </p>
      )}

      {o.map && <Navigation order={o} mine={gps.mine} toCustomer={toCustomer} />}

      <div className="ride-body">
        {toCustomer ? (
          <section className="ride-where">
            <h2>{o.customer_name}</h2>
            <p>{[o.zone_name, o.address].filter(Boolean).join(': ')}</p>
            {o.notes && <p className="ride-note">Nota: {o.notes}</p>}
          </section>
        ) : (
          <section className="ride-where">
            <h2>Retira en {o.store_name}</h2>
            <p>{o.store_address ?? 'Pregunta la dirección al restaurante.'}</p>
            <p>
              Va para {o.customer_name}: {[o.zone_name, o.address].filter(Boolean).join(', ')}
            </p>
          </section>
        )}
        <QuickActions order={o} toCustomer={toCustomer} />
        <ChargeCard charge={o.charge} storePhone={o.store_phone} />
        {o.map && <p className="ride-hint">Mientras usas Maps o Waze, el cliente no ve avanzar la moto. Vuelve aquí al llegar.</p>}
        <details className="ride-items">
          <summary>Qué lleva ({o.items.length})</summary>
          <ul>
            {o.items.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </details>
        {!onBack && onLogout && (
          <button type="button" className="btn btn-ghost" onClick={onLogout}>
            Cerrar sesión
          </button>
        )}
      </div>

      <footer className="ride-foot">
        {pending && (
          <p className="ride-pending" role="status">
            Sin señal: guardamos este paso y lo enviamos al reconectar.
          </p>
        )}
        {next ? (
          <button
            type="button"
            className="btn btn-primary ride-next"
            disabled={busy || next.wait}
            onClick={() => (next.status === 'delivered' ? setClosing(true) : void go({ status: next.status }))}
          >
            {next.label}
          </button>
        ) : (
          <p className="ride-pending">Cerrando la entrega…</p>
        )}
      </footer>
      {closing && next && (
        <CloseSheet order={o} busy={busy} onCancel={() => { setError(null); setClosing(false) }} onConfirm={async (p) => {
          const why = await go(p)
          if (!why) setClosing(false)
          return why
        }} />
      )}
    </main>
  )
}

function nextStep(stage: Stage | null, o: RiderOrder): { status: Stage; label: string; wait?: boolean } | null {
  if (stage === null) return { status: 'at_store', label: 'Llegué al local' }
  if (stage === 'at_store' || stage === 'picked_up')
    return o.ready
      ? { status: 'on_the_way', label: 'Iniciar viaje hacia el cliente' }
      : { status: 'on_the_way', label: 'Esperando que esté listo…', wait: true }
  if (stage === 'on_the_way') return { status: 'arriving', label: 'Estoy afuera' }
  if (stage === 'arriving') return { status: 'delivered', label: 'Marcar como entregado' }
  return null
}

const RECENTER_KM = 0.3

function Navigation({ order: o, mine, toCustomer }: { order: RiderOrder; mine: DriverPosition | null; toCustomer: boolean }) {
  const map = o.map!
  const at = mine ?? map.driver
  const leg = toCustomer
    ? { route: map.route, km: map.distance_km, min: map.duration_min }
    : o.to_store && { route: o.to_store.geometry, km: o.to_store.distance_km, min: o.to_store.duration_min }
  const left = useMemo(
    () => (leg && at ? remaining(leg.route, at, leg.km, leg.min) : null),
    [leg?.route, leg?.km, leg?.min, at?.lat, at?.lng],
  )
  // La cámara vuelve a encuadrar cuando la moto ya avanzó un buen tramo.
  const framed = useRef<{ at: LatLng; n: number } | null>(null)
  if (at && (!framed.current || distanceKm(framed.current.at, at) > RECENTER_KM))
    framed.current = { at, n: (framed.current?.n ?? 0) + 1 }

  const line = left?.line ?? leg?.route ?? null
  return (
    <section className="ride-map" aria-label="Navegación">
      <p className="ride-eta" role="status">
        {left ? (
          <>
            <strong>{left.min} min</strong>
            <span>
              {km(left.km)} {toCustomer ? 'hasta el cliente' : 'hasta el local'}
            </span>
          </>
        ) : toCustomer ? (
          <>
            <strong>{map.duration_min} min</strong>
            <span>{km(map.distance_km)} de recorrido</span>
          </>
        ) : (
          <span>Activa el GPS para ver la ruta al local.</span>
        )}
      </p>
      <DeliveryMap
        label={toCustomer ? 'Ruta hasta el cliente' : 'Ruta hasta el local'}
        center={toCustomer ? map.dropoff : map.store}
        store={toCustomer ? null : { at: map.store, name: o.store_name, color: '#16130f' }}
        pin={toCustomer ? map.dropoff : null}
        route={line}
        estimated={leg?.route.coordinates.length === 2}
        driver={at}
        fitKey={`${toCustomer}-${Boolean(line)}-${framed.current?.n ?? 0}`}
        oneFinger
      />
    </section>
  )
}

function QuickActions({ order: o, toCustomer }: { order: RiderOrder; toCustomer: boolean }) {
  const target = o.map ? (toCustomer ? o.map.dropoff : o.map.store) : null
  const place = target ? `${target.lat},${target.lng}` : encodeURIComponent((toCustomer ? o.address : o.store_address) ?? '')
  const hello = encodeURIComponent(`Hola, llevo tu pedido #${o.number} de ${o.store_name}.`)
  return (
      <nav className="ride-quick" aria-label="Accesos rápidos">
        {place && (
          <a className="btn" href={`https://www.google.com/maps/${target ? 'dir/?api=1&travelmode=driving&destination' : 'search/?api=1&query'}=${place}`} target="_blank" rel="noreferrer">
            Google Maps
          </a>
        )}
        {target && (
          <a className="btn" href={`https://waze.com/ul?ll=${place}&navigate=yes`} target="_blank" rel="noreferrer">
            Waze
          </a>
        )}
        <a className="btn ride-wa" href={`https://wa.me/${o.customer_whatsapp}?text=${hello}`} target="_blank" rel="noreferrer">
          <WhatsAppIcon size={20} /> Cliente
        </a>
        <a className="btn" href={`tel:${o.customer_phone}`}>
          Llamar
        </a>
      </nav>
  )
}

function ChargeCard({ charge: c, storePhone }: { charge: Charge; storePhone: string | null }) {
  if (c.kind === 'paid') {
    return (
      <section className="charge charge-paid">
        <h2>Ya está pagado</h2>
        <p>No cobres nada.</p>
      </section>
    )
  }
  const total = `${usd(c.total_usd_cents)} / ${bs(c.total_bs_cents)}`
  if (c.kind === 'ask') {
    return (
      <section className="charge charge-ask">
        <h2>Confirma el pago con la caja</h2>
        <p>
          {c.label} por {total}. Todavía nadie lo ha verificado.{' '}
          {storePhone && <a href={`tel:+${storePhone}`}>Llamar al restaurante</a>}
        </p>
      </section>
    )
  }
  const inBs = c.label === 'Efectivo en Bs'
  return (
    <section className="charge charge-collect">
      <h2>
        Cobra {inBs ? bs(c.total_bs_cents) : usd(c.total_usd_cents)}
        <small>{inBs ? usd(c.total_usd_cents) : bs(c.total_bs_cents)}</small>
      </h2>
      <p>{c.label}</p>
      {c.tendered_cents != null && (
        <p>
          Paga con {c.currency === 'usd' ? usd(c.tendered_cents) : bs(c.tendered_cents)}.{' '}
          <strong>
            {c.change_bs_cents === 0
              ? 'Monto exacto, sin vuelto.'
              : `Vuelto: ${c.change_usd_cents ? `${usd(c.change_usd_cents)} / ` : ''}${bs(c.change_bs_cents ?? 0)}`}
          </strong>
        </p>
      )}
    </section>
  )
}

function CloseSheet({ order: o, busy, onCancel, onConfirm }: {
  order: RiderOrder
  busy: boolean
  onCancel: () => void
  onConfirm: (p: Pending) => Promise<string | null>
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [pin, setPin] = useState('')
  const [note, setNote] = useState('')
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (o.needs_pin && pin.length !== 4) return setError('Pide al cliente su código de 4 dígitos.')
    setError(await onConfirm({ status: 'delivered', pin: pin || undefined, note: note.trim() || undefined }))
  }

  return (
    <dialog
      ref={ref}
      className="ride-close"
      aria-labelledby="ride-close-title"
      onCancel={(e) => {
        e.preventDefault()
        onCancel()
      }}
    >
      <form onSubmit={submit} noValidate>
        <h2 id="ride-close-title">¿Entregaste el pedido #{o.number}?</h2>
        <ChargeCard charge={o.charge} storePhone={o.store_phone} />
        {o.needs_pin && (
          <label className="field">
            <span>Código del cliente</span>
            <input
              className="ride-pin"
              inputMode="numeric"
              autoComplete="off"
              maxLength={4}
              value={pin}
              onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))}
            />
          </label>
        )}
        <label className="field">
          <span>
            Nota <span className="optional">(opcional)</span>
          </span>
          <input value={note} maxLength={300} placeholder="Quién lo recibió" onChange={(e) => setNote(e.target.value)} />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary ride-next" disabled={busy}>
          {busy ? 'Enviando…' : 'Confirmar entrega'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={onCancel}>
          Todavía no
        </button>
      </form>
    </dialog>
  )
}
