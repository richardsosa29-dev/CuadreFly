import { useEffect, useMemo, useState, type FormEvent } from 'react'
import './settings.css'
import { api, ApiError } from '../lib/api'
import DeliveryMapSettings from './DeliveryMapSettings'
import { cents, money, Toggle } from './fields'
import { includes, Upgrade, upgradeLink, type PlanInfo } from './plan'

type Commission = 'none' | 'percent' | 'fixed'
type Zone = { id?: string; name: string; fee_usd_cents: number; eta_minutes: number; is_active: boolean }
type Hours = { weekday: number; opens_at: string; closes_at: string }
type Delivery = {
  accepting_orders: boolean
  delivery_enabled: boolean
  pickup_enabled: boolean
  scheduling_enabled: boolean
  prep_minutes: number
  min_order_usd_cents: number
  free_delivery_from_usd_cents: number | null
  slot_minutes: number
  slot_capacity: number
  schedule_days_ahead: number
  whatsapp: string | null
  address: string | null
  delivery_pin_enabled: boolean
  rider_commission_kind: Commission
  rider_commission_value: number
  zones: Zone[]
  hours: Hours[]
  notes?: string[]
}

// Lo que se edita en pantalla: montos como texto («1,50») para escribir con coma.
type ZoneDraft = { key: string; id?: string; name: string; fee: string; eta: string; is_active: boolean }
type Range = { key: string; opens: string; closes: string }
type Draft = Omit<Delivery, 'zones' | 'hours' | 'min_order_usd_cents' | 'free_delivery_from_usd_cents' | 'rider_commission_value' | 'notes'> & {
  commission: string
  minOrder: string
  freeFrom: string
  zones: ZoneDraft[]
  days: Range[][] // 0 = lunes
}

const DAYS = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo']
const SLOT_OPTIONS = [15, 20, 30, 45, 60]
let seq = 0
const key = () => `k${++seq}`

function toDraft(d: Delivery): Draft {
  const days: Range[][] = DAYS.map(() => [])
  for (const h of d.hours) days[h.weekday].push({ key: key(), opens: h.opens_at.slice(0, 5), closes: h.closes_at.slice(0, 5) })
  return {
    accepting_orders: d.accepting_orders,
    delivery_enabled: d.delivery_enabled,
    pickup_enabled: d.pickup_enabled,
    scheduling_enabled: d.scheduling_enabled,
    prep_minutes: d.prep_minutes,
    slot_minutes: d.slot_minutes,
    slot_capacity: d.slot_capacity,
    schedule_days_ahead: d.schedule_days_ahead,
    whatsapp: d.whatsapp ?? '',
    address: d.address ?? '',
    delivery_pin_enabled: d.delivery_pin_enabled,
    rider_commission_kind: d.rider_commission_kind,
    commission: money(d.rider_commission_value || null),
    minOrder: money(d.min_order_usd_cents || null),
    freeFrom: money(d.free_delivery_from_usd_cents),
    zones: d.zones.map((z) => ({
      key: key(),
      id: z.id,
      name: z.name,
      fee: money(z.fee_usd_cents),
      eta: String(z.eta_minutes),
      is_active: z.is_active,
    })),
    days,
  }
}

/** Convierte lo que hay en pantalla al formato de la API; devuelve el primer error en palabras simples. */
function toPayload(d: Draft): { payload?: Omit<Delivery, 'notes'>; problem?: string } {
  const minOrder = cents(d.minOrder)
  const freeFrom = cents(d.freeFrom)
  if (Number.isNaN(minOrder)) return { problem: 'Revisa el pedido mínimo: escribe un monto como 5,00.' }
  if (Number.isNaN(freeFrom)) return { problem: 'Revisa «delivery gratis desde»: escribe un monto como 25,00.' }
  // Tanto el % como los $ se guardan en centésimas: 10 % es 1000 y $0,50 es 50.
  const commission = d.rider_commission_kind === 'none' ? 0 : cents(d.commission)
  if (commission == null || Number.isNaN(commission) || commission > 10000)
    return { problem: 'Revisa la comisión por entrega: escribe un número como 10 o 0,50.' }
  const zones: Zone[] = []
  for (const z of d.zones) {
    const fee = cents(z.fee)
    const eta = Number(z.eta)
    if (!z.name.trim()) return { problem: 'Hay una zona sin nombre.' }
    if (fee == null || Number.isNaN(fee)) return { problem: `Revisa la tarifa de «${z.name}».` }
    if (!Number.isInteger(eta) || eta < 5) return { problem: `Revisa el tiempo de «${z.name}» (en minutos, 5 o más).` }
    zones.push({ id: z.id, name: z.name.trim(), fee_usd_cents: fee, eta_minutes: eta, is_active: z.is_active })
  }
  const hours: Hours[] = d.days.flatMap((ranges, weekday) =>
    ranges.map((r) => ({ weekday, opens_at: r.opens, closes_at: r.closes })),
  )
  return {
    payload: {
      accepting_orders: d.accepting_orders,
      delivery_enabled: d.delivery_enabled,
      pickup_enabled: d.pickup_enabled,
      scheduling_enabled: d.scheduling_enabled,
      prep_minutes: Number(d.prep_minutes),
      slot_minutes: Number(d.slot_minutes),
      slot_capacity: Number(d.slot_capacity),
      schedule_days_ahead: Number(d.schedule_days_ahead),
      whatsapp: d.whatsapp?.trim() || null,
      address: d.address?.trim() || null,
      delivery_pin_enabled: d.delivery_pin_enabled,
      rider_commission_kind: d.rider_commission_kind,
      rider_commission_value: commission,
      min_order_usd_cents: minOrder ?? 0,
      free_delivery_from_usd_cents: freeFrom,
      zones,
      hours,
    },
  }
}

/** «Entrega y horarios»: zonas con tarifa, pick-up, pedidos programados, horario y WhatsApp. */
export default function DeliverySettings({ slug, plan, storeName }: { slug: string; plan: PlanInfo | null; storeName: string }) {
  const url = `/api/panel/${encodeURIComponent(slug)}/settings/delivery`
  const [draft, setDraft] = useState<Draft | null>(null)
  const [savedJson, setSavedJson] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [notes, setNotes] = useState<string[]>([])
  const [status, setStatus] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [tab, setTab] = useState<'general' | 'mapa'>('general')
  const [byRoute, setByRoute] = useState(false)

  function load(d: Delivery) {
    const next = toDraft(d)
    setDraft(next)
    setSavedJson(JSON.stringify(toPayload(next).payload))
    setNotes(d.notes ?? [])
  }

  useEffect(() => {
    api<Delivery>(url, { auth: true })
      .then(load)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar los ajustes.'))
  }, [url])

  const built = useMemo(() => (draft ? toPayload(draft) : null), [draft])
  // Un dato mal escrito también cuenta como cambio: así el botón sigue activo y al tocarlo dice qué corregir.
  const dirty = Boolean(built?.problem) || (Boolean(built?.payload) && JSON.stringify(built?.payload) !== savedJson)

  if (!draft) {
    return error ? <p className="notice notice-closed">{error}</p> : <div className="skeleton-row tall" aria-busy="true" />
  }

  // Sin zonas en el plan hay una sola tarifa: la primera activa. La API pausa las demás al guardar.
  const oneFee = !includes(plan, 'zones')
  const canAdd = !oneFee || draft.zones.length === 0

  const set = <K extends keyof Draft>(field: K, value: Draft[K]) => {
    setStatus(null)
    setDraft((d) => (d ? { ...d, [field]: value } : d))
  }
  const setZone = (k: string, patch: Partial<ZoneDraft>) =>
    set(
      'zones',
      draft.zones.map((z) => (z.key === k ? { ...z, ...patch } : z)),
    )
  const setRange = (day: number, k: string, patch: Partial<Range>) =>
    set(
      'days',
      draft.days.map((ranges, i) => (i === day ? ranges.map((r) => (r.key === k ? { ...r, ...patch } : r)) : ranges)),
    )
  const setDay = (day: number, ranges: Range[]) => set('days', draft.days.map((r, i) => (i === day ? ranges : r)))

  async function save(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setStatus(null)
    if (built?.problem) {
      setError(built.problem)
      return
    }
    setSaving(true)
    try {
      const updated = await api<Delivery>(url, { method: 'PUT', auth: true, body: JSON.stringify(built?.payload) })
      load(updated)
      setStatus('Guardado. La tienda ya usa estos ajustes.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section className="settings">
      <div className="seg settings-tabs" role="group" aria-label="Ajustes de entrega">
        <button type="button" aria-pressed={tab === 'general'} onClick={() => setTab('general')}>
          Zonas y horario
        </button>
        <button type="button" aria-pressed={tab === 'mapa'} onClick={() => setTab('mapa')}>
          Delivery por GPS
        </button>
      </div>
      {!includes(plan, 'gps') ? (
        tab === 'mapa' && (
          <Upgrade
            title="Cobra el delivery por distancia real"
            text="Tu cliente marca su ubicación, ve la ruta y el precio exacto, y sigue a la moto en el mapa. Viene con el plan Crece."
            storeName={storeName}
          />
        )
      ) : (
        <div hidden={tab !== 'mapa'}>
          <DeliveryMapSettings slug={slug} storeName={storeName} visible={tab === 'mapa'} onMode={setByRoute} />
        </div>
      )}
      <div hidden={tab !== 'general'}>
      <div className="page-intro">
        <div>
          <p className="hint">Cómo y cuándo te pueden pedir. Se aplica en la tienda al guardar.</p>
        </div>
      </div>

      <form className="settings-form wide" onSubmit={save} noValidate>
        <section className={`card-section pause-card ${draft.accepting_orders ? '' : 'paused'}`}>
          <Toggle
            checked={draft.accepting_orders}
            onChange={(v) => set('accepting_orders', v)}
            label="Recibir pedidos"
            hint={
              draft.accepting_orders
                ? 'La tienda recibe pedidos en su horario.'
                : 'Pausada: la tienda se ve, pero dice que está cerrada.'
            }
          />
          <label className="field inline">
            <span>Tiempo de preparación</span>
            <span className="input-suffix">
              <input
                type="number"
                inputMode="numeric"
                min={5}
                max={180}
                value={draft.prep_minutes}
                onChange={(e) => set('prep_minutes', Number(e.target.value))}
              />
              min
            </span>
          </label>
        </section>

        <section className="card-section">
          <Toggle
            checked={draft.delivery_enabled}
            onChange={(v) => set('delivery_enabled', v)}
            label="Delivery"
            hint={byRoute ? 'Cobras por distancia. Las zonas quedan de respaldo, para quien no quiera usar el mapa.' : oneFee ? 'Con una tarifa para toda tu área.' : 'Por zonas, cada una con su tarifa y su tiempo.'}
          />
          {draft.delivery_enabled && (
            <>
              <div className="zone-list" role="list">
                {draft.zones.length === 0 && <p className="hint">{oneFee ? 'Escribe hasta dónde llegas y cuánto cobras.' : byRoute ? 'Sin zonas de respaldo: todos marcan su ubicación.' : 'Todavía no tienes zonas. Agrega al menos una.'}</p>}
                {draft.zones.map((z, i) => (
                  <div className={`zone-row ${z.is_active ? '' : 'inactive'}`} role="listitem" key={z.key}>
                    <label className="field">
                      <span>Zona</span>
                      <input
                        value={z.name}
                        onChange={(e) => setZone(z.key, { name: e.target.value })}
                        placeholder="Centro"
                        maxLength={80}
                        autoFocus={!z.id && i === draft.zones.length - 1}
                      />
                    </label>
                    <label className="field">
                      <span>Tarifa</span>
                      <span className="input-prefix">
                        $
                        <input inputMode="decimal" value={z.fee} onChange={(e) => setZone(z.key, { fee: e.target.value })} />
                      </span>
                    </label>
                    <label className="field">
                      <span>Tiempo</span>
                      <span className="input-suffix">
                        <input inputMode="numeric" value={z.eta} onChange={(e) => setZone(z.key, { eta: e.target.value })} />
                        min
                      </span>
                    </label>
                    <label className="check zone-active">
                      <input
                        type="checkbox"
                        checked={z.is_active}
                        onChange={(e) => setZone(z.key, { is_active: e.target.checked })}
                      />
                      Activa
                    </label>
                    <button
                      type="button"
                      className="btn small btn-ghost"
                      aria-label={`Borrar la zona ${z.name || 'sin nombre'}`}
                      onClick={() => set('zones', draft.zones.filter((x) => x.key !== z.key))}
                    >
                      Borrar
                    </button>
                  </div>
                ))}
              </div>
              {!canAdd && (
                <p className="hint">
                  Tu plan incluye una tarifa. Para cobrar distinto en cada zona,{' '}
                  <a href={upgradeLink(storeName)} target="_blank" rel="noopener noreferrer">
                    pasa al plan Crece
                  </a>
                  .
                </p>
              )}
              {canAdd && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    set('zones', [...draft.zones, { key: key(), name: '', fee: '1,50', eta: '40', is_active: true }])
                  }
                >
                  {oneFee ? '+ Agregar tarifa' : '+ Agregar zona'}
                </button>
              )}
              <div className="field-pair">
                <label className="field">
                  <span>Delivery gratis desde</span>
                  <span className="input-prefix">
                    $
                    <input
                      inputMode="decimal"
                      value={draft.freeFrom}
                      onChange={(e) => set('freeFrom', e.target.value)}
                      placeholder="Sin delivery gratis"
                    />
                  </span>
                </label>
                <label className="field">
                  <span>Pedido mínimo</span>
                  <span className="input-prefix">
                    $
                    <input
                      inputMode="decimal"
                      value={draft.minOrder}
                      onChange={(e) => set('minOrder', e.target.value)}
                      placeholder="Sin mínimo"
                    />
                  </span>
                </label>
              </div>
              {includes(plan, 'gps') && (
                <Toggle
                  checked={draft.delivery_pin_enabled}
                  onChange={(v) => set('delivery_pin_enabled', v)}
                  label="Pedir un código al entregar"
                  hint="El cliente ve un código de 4 dígitos en su pedido y se lo da al motorizado al recibir. No aplica a los pedidos que carga la caja."
                />
              )}
              {includes(plan, 'cash') && (
                <div className="field-pair">
                  <label className="field">
                    <span>Comisión que retienes al motorizado</span>
                    <select
                      value={draft.rider_commission_kind}
                      onChange={(e) => set('rider_commission_kind', e.target.value as Commission)}
                    >
                      <option value="none">Ninguna: la tarifa es toda suya</option>
                      <option value="percent">Un porcentaje de la tarifa</option>
                      <option value="fixed">Un monto fijo por entrega</option>
                    </select>
                  </label>
                  {draft.rider_commission_kind !== 'none' && (
                    <label className="field">
                      <span>{draft.rider_commission_kind === 'percent' ? 'Porcentaje' : 'Monto por entrega'}</span>
                      <span className={draft.rider_commission_kind === 'percent' ? 'input-suffix' : 'input-prefix'}>
                        {draft.rider_commission_kind === 'fixed' && '$'}
                        <input
                          inputMode="decimal"
                          value={draft.commission}
                          onChange={(e) => set('commission', e.target.value)}
                          placeholder={draft.rider_commission_kind === 'percent' ? '10' : '0,50'}
                        />
                        {draft.rider_commission_kind === 'percent' && '%'}
                      </span>
                    </label>
                  )}
                  <p className="hint">
                    Se calcula sobre la tarifa completa, aunque el cliente reciba el delivery gratis. Puedes poner una distinta
                    a cada motorizado en «Equipo».
                  </p>
                </div>
              )}
            </>
          )}
        </section>

        <section className="card-section">
          <Toggle
            checked={draft.pickup_enabled}
            onChange={(v) => set('pickup_enabled', v)}
            label="Pick-up"
            hint="El cliente retira en el local."
          />
          <label className="field">
            <span>Dirección del local</span>
            <input
              value={draft.address ?? ''}
              onChange={(e) => set('address', e.target.value)}
              maxLength={300}
              placeholder="Av. Principal de Las Mercedes, local 4"
            />
          </label>
        </section>

        <section className="card-section">
          <Toggle
            checked={draft.scheduling_enabled}
            onChange={(v) => set('scheduling_enabled', v)}
            label="Pedidos programados"
            hint="El cliente elige día y hora, dentro de tu horario."
          />
          {draft.scheduling_enabled && (
            <div className="field-trio">
              <label className="field">
                <span>Días de anticipación</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={14}
                  value={draft.schedule_days_ahead}
                  onChange={(e) => set('schedule_days_ahead', Number(e.target.value))}
                />
              </label>
              <label className="field">
                <span>Franjas de</span>
                <select value={draft.slot_minutes} onChange={(e) => set('slot_minutes', Number(e.target.value))}>
                  {SLOT_OPTIONS.map((m) => (
                    <option key={m} value={m}>
                      {m} minutos
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                <span>Pedidos por franja</span>
                <input
                  type="number"
                  inputMode="numeric"
                  min={1}
                  max={100}
                  value={draft.slot_capacity}
                  onChange={(e) => set('slot_capacity', Number(e.target.value))}
                />
              </label>
            </div>
          )}
        </section>

        <section className="card-section">
          <h3>Horario de atención</h3>
          <ul className="hours-list">
            {draft.days.map((ranges, day) => (
              <li key={DAYS[day]} className="hours-day">
                <label className="check">
                  <input
                    type="checkbox"
                    checked={ranges.length > 0}
                    onChange={(e) =>
                      setDay(day, e.target.checked ? [{ key: key(), opens: '11:00', closes: '22:00' }] : [])
                    }
                  />
                  <strong>{DAYS[day]}</strong>
                </label>
                {ranges.length === 0 ? (
                  <span className="hint">Cerrado</span>
                ) : (
                  <div className="hours-ranges">
                    {ranges.map((r, i) => (
                      <div className="hours-range" key={r.key}>
                        <input
                          type="time"
                          value={r.opens}
                          aria-label={`${DAYS[day]}, abre${ranges.length > 1 ? ` (turno ${i + 1})` : ''}`}
                          onChange={(e) => setRange(day, r.key, { opens: e.target.value })}
                        />
                        <span aria-hidden="true">a</span>
                        <input
                          type="time"
                          value={r.closes}
                          aria-label={`${DAYS[day]}, cierra${ranges.length > 1 ? ` (turno ${i + 1})` : ''}`}
                          onChange={(e) => setRange(day, r.key, { closes: e.target.value })}
                        />
                        {i > 0 && (
                          <button
                            type="button"
                            className="btn small btn-ghost"
                            aria-label={`Quitar el turno ${i + 1} del ${DAYS[day].toLowerCase()}`}
                            onClick={() => setDay(day, ranges.filter((x) => x.key !== r.key))}
                          >
                            Quitar
                          </button>
                        )}
                      </div>
                    ))}
                    {ranges.length < 3 && (
                      <button
                        type="button"
                        className="btn small btn-ghost"
                        onClick={() => setDay(day, [...ranges, { key: key(), opens: '18:00', closes: '22:00' }])}
                      >
                        + Turno
                      </button>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
          <button
            type="button"
            className="btn small"
            onClick={() => {
              const monday = draft.days[0]
              set(
                'days',
                draft.days.map(() => monday.map((r) => ({ ...r, key: key() }))),
              )
            }}
          >
            Copiar el lunes a todos los días
          </button>
        </section>

        <section className="card-section">
          <h3>WhatsApp</h3>
          <label className="field">
            <span>Número del restaurante</span>
            <input
              type="tel"
              inputMode="tel"
              value={draft.whatsapp ?? ''}
              onChange={(e) => set('whatsapp', e.target.value)}
              placeholder="0414-555-1234"
              maxLength={20}
            />
          </label>
          <p className="hint">Es el botón verde de la tienda y adonde llegan los pedidos enviados por WhatsApp.</p>
        </section>

        <div className="settings-actions sticky">
          <div role="status" aria-live="polite" className="settings-status">
            {status && <span className="ok-text">{status}</span>}
            {notes.map((n) => (
              <span key={n} className="hint">
                {n}
              </span>
            ))}
            {error && <span className="form-error">{error}</span>}
          </div>
          <button className="btn btn-primary" disabled={!dirty || saving}>
            {saving ? 'Guardando…' : dirty ? 'Guardar cambios' : 'Sin cambios'}
          </button>
        </div>
      </form>
      </div>
    </section>
  )
}
