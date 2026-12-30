import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Navigate, useNavigate } from 'react-router-dom'
import { api, ApiError } from '../lib/api'
import CashTendered, { isCash, tendered } from '../lib/CashTendered'
import DropoffPicker from '../lib/DropoffPicker'
import { usd } from '../lib/format'
import { usePersistentState } from '../lib/persist'
import { useOnline } from '../lib/pwa'
import { PageHeader, Totals } from './CartPage'
import { useStore, type SavedCustomer } from './StoreContext'
import { draftItems, useQuote } from './useQuote'

type Slot = { start: string; label: string; available: boolean }

const PAYMENT_METHODS = [
  ['pago_movil', 'Pago Móvil'],
  ['efectivo_usd', 'Efectivo en $'],
  ['efectivo_bs', 'Efectivo en Bs'],
  ['zelle', 'Zelle'],
  ['punto', 'Punto de venta en la entrega'],
] as const
// «online»: Pago Móvil que se confirma solo con R4. El resto se coordina por WhatsApp.
type PaymentMethod = (typeof PAYMENT_METHODS)[number][0] | 'online'

/** Entrega, datos y forma de pago en una sola pantalla. El pedido sale por WhatsApp. */
export default function CheckoutPage() {
  const { slug, base, data, cart, prefs, setPrefs } = useStore()
  const { store } = data
  const navigate = useNavigate()

  const [saved, setSaved] = usePersistentState<SavedCustomer | null>(`cf.customer.${slug}`, null)
  const [name, setName] = useState(saved?.name ?? '')
  const [phone, setPhone] = useState(saved?.phone ?? '')
  const [cedula, setCedula] = useState(saved?.cedula ?? '')
  const [remember, setRemember] = useState(true)
  const [payment, setPayment] = useState<PaymentMethod>(store.online_payment ? 'online' : 'pago_movil')
  const connected = useOnline()
  const online = payment === 'online'
  const [notes, setNotes] = useState('')
  const [cash, setCash] = useState('')

  const canAsap = store.is_open
  const [when, setWhen] = useState<'asap' | 'scheduled'>(canAsap ? 'asap' : 'scheduled')
  const [slot, setSlot] = useState<string | null>(null)
  const [slots, setSlots] = useState<Slot[] | null>(null)
  const [day, setDay] = useState<string | null>(null)

  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  // Evita que, al vaciar el carrito tras enviar, esta pantalla redirija al carrito vacío.
  const placed = useRef(false)

  const mode = prefs.mode
  const { quote, error: quoteError, loading, refresh } = useQuote(slug, cart.lines, {
    fulfillment: mode,
    zone_id: mode === 'delivery' ? prefs.zoneId : null,
    dropoff: mode === 'delivery' ? prefs.pin : null,
    scheduled_for: when === 'scheduled' ? slot : null,
    coupon_code: prefs.coupon || null,
  })

  useEffect(() => {
    if (when !== 'scheduled' || slots) return
    api<Slot[]>(`/api/public/stores/${encodeURIComponent(slug)}/slots`)
      .then((s) => {
        setSlots(s)
        const first = s.find((x) => x.available)
        if (first) setDay(dayOf(first.label))
      })
      .catch(() => setSlots([]))
  }, [when, slots, slug])

  const days = useMemo(() => [...new Set((slots ?? []).map((s) => dayOf(s.label)))], [slots])

  if (cart.count === 0 && !placed.current) return <Navigate to={`${base}/carrito`} replace />

  // Problemas que el cliente puede resolver en esta pantalla.
  const blocking = (quote?.problems ?? []).filter((p) => !(p.code === 'coupon_invalid'))
  const byMap = mode === 'delivery' && !prefs.byZone
  const zoneMissing = mode === 'delivery' && (byMap ? !prefs.pin : !prefs.zoneId)
  const addressMissing = mode === 'delivery' && !prefs.address.trim()
  const slotMissing = when === 'scheduled' && !slot

  async function submit(e: FormEvent) {
    e.preventDefault()
    setSubmitError(null)
    if (!connected) {
      setSubmitError('Sin conexión. Tu pedido sigue aquí: envíalo cuando vuelva la señal.')
      return
    }
    if (zoneMissing || addressMissing || slotMissing) {
      setSubmitError(
        zoneMissing
          ? byMap
            ? 'Marca en el mapa dónde lo recibes.'
            : 'Elige tu zona.' : addressMissing ? 'Escribe tu dirección.' : 'Elige la hora de entrega.',
      )
      return
    }
    if (byMap && (loading || !quote)) {
      setSubmitError('Estamos calculando tu delivery. Intenta en un momento.')
      return
    }
    if (online && !cedula.trim()) {
      setSubmitError('Escribe la cédula de quien paga: con ella confirmamos tu pago solos.')
      return
    }
    const cashCents = tendered(payment, mode === 'delivery', cash)
    if (Number.isNaN(cashCents)) {
      setSubmitError('Revisa con cuánto vas a pagar: escribe un monto como 20,00.')
      return
    }
    setSubmitting(true)
    try {
      const order = await api<{ id: string }>(`/api/public/stores/${encodeURIComponent(slug)}/orders`, {
        method: 'POST',
        body: JSON.stringify({
          fulfillment: mode,
          zone_id: mode === 'delivery' ? prefs.zoneId : null,
          dropoff: mode === 'delivery' ? prefs.pin : null,
          delivery_token: quote?.delivery?.token ?? null,
          address: mode === 'delivery' ? prefs.address : null,
          scheduled_for: when === 'scheduled' ? slot : null,
          coupon_code: quote?.coupon_code ?? null,
          items: draftItems(cart.lines),
          payment_method: online ? 'pago_movil' : payment,
          cash_tendered_cents: cashCents || null,
          send_via: online ? 'pasarela' : 'whatsapp',
          notes: notes || null,
          customer: { name, phone, cedula: cedula || null },
        }),
      })
      placed.current = true
      setSaved(remember ? { name, phone, cedula } : null)
      navigate(online ? `${base}/pago/${order.id}` : `${base}/pedido/${order.id}`, { state: { justPlaced: true } })
      cart.update(() => [])
    } catch (err) {
      // Venció la cotización o cambió algo: se trae el precio de ahora para que lo revise.
      if (err instanceof ApiError && err.problems.some((p) => p.code === 'delivery_quote_expired')) refresh()
      setSubmitError(err instanceof ApiError ? err.message : 'No pudimos enviar tu pedido. Intenta de nuevo.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <PageHeader title="Entrega y pago" back={`${base}/carrito`} />
      <form className="store-body checkout" onSubmit={submit} noValidate>
        {/* --- Entrega --- */}
        <section className="card-section">
          <h2>¿Cómo lo recibes?</h2>
          {store.delivery_enabled && store.pickup_enabled && (
            <div className="segmented" role="group" aria-label="Tipo de entrega">
              {(['delivery', 'pickup'] as const).map((m) => (
                <button
                  type="button"
                  key={m}
                  aria-pressed={mode === m}
                  className={mode === m ? 'active' : ''}
                  onClick={() => setPrefs((p) => ({ ...p, mode: m }))}
                >
                  {m === 'delivery' ? 'Delivery' : 'Pick-up'}
                </button>
              ))}
            </div>
          )}

          {mode === 'delivery' ? (
            <>
              {store.gps && byMap && (
                <DropoffPicker
                  gps={store.gps}
                  store={{ name: store.name, color: store.brand_color, logo: store.logo_url }}
                  pin={prefs.pin ?? null}
                  onPin={(pin) => setPrefs((p) => ({ ...p, pin }))}
                  quote={quote}
                  loading={loading}
                  error={quoteError}
                  prepMinutes={store.prep_minutes}
                  onMapError={() => store.zones.length > 0 && setPrefs((p) => ({ ...p, byZone: true }))}
                />
              )}
              {store.gps && store.zones.length > 0 && (
                <button type="button" className="link-btn" onClick={() => setPrefs((p) => ({ ...p, byZone: byMap }))}>
                  {byMap ? 'Prefiero elegir mi zona de una lista' : 'Marcar mi ubicación en el mapa'}
                </button>
              )}
              {!byMap && (
              <fieldset className="choice-list">
                <legend>Tu zona</legend>
                {store.zones.map((z) => (
                  <label key={z.id} className={`choice ${prefs.zoneId === z.id ? 'selected' : ''}`}>
                    <input
                      type="radio"
                      name="zone"
                      checked={prefs.zoneId === z.id}
                      onChange={() => setPrefs((p) => ({ ...p, zoneId: z.id }))}
                    />
                    <span className="choice-main">{z.name}</span>
                    <span className="choice-side">
                      {usd(z.fee_usd_cents)} · {z.eta_minutes} min
                    </span>
                  </label>
                ))}
                <p className="hint">¿No ves tu zona? Aún no llegamos ahí; puedes cambiar a pick-up.</p>
              </fieldset>
              )}
              <label className="field">
                Dirección
                <textarea
                  rows={2}
                  maxLength={300}
                  placeholder="Calle, edificio o casa, piso y un punto de referencia"
                  value={prefs.address}
                  onChange={(e) => setPrefs((p) => ({ ...p, address: e.target.value }))}
                />
              </label>
            </>
          ) : (
            <div className="pickup-info">
              <strong>Retiras en {store.address ?? 'el local'}</strong>
              <span>Listo en unos {store.prep_minutes} minutos.</span>
            </div>
          )}
        </section>

        {/* --- Cuándo --- */}
        <section className="card-section">
          <h2>¿Para cuándo?</h2>
          <div className="segmented">
            <button
              type="button"
              className={when === 'asap' ? 'active' : ''}
              aria-pressed={when === 'asap'}
              disabled={!canAsap}
              onClick={() => setWhen('asap')}
            >
              Lo antes posible
            </button>
            <button
              type="button"
              className={when === 'scheduled' ? 'active' : ''}
              aria-pressed={when === 'scheduled'}
              disabled={!store.scheduling_enabled}
              onClick={() => setWhen('scheduled')}
            >
              Programar
            </button>
          </div>
          {!canAsap && <p className="hint">{store.closed_message}. Programa tu pedido.</p>}

          {when === 'scheduled' && (
            <>
              {!slots && <div className="skeleton-row" aria-busy="true" />}
              {slots && slots.length === 0 && <p className="hint">No hay horas disponibles en los próximos días.</p>}
              {slots && slots.length > 0 && (
                <>
                  <div className="chips" role="group" aria-label="Día">
                    {days.map((d) => (
                      <button
                        type="button"
                        key={d}
                        aria-pressed={day === d}
                        className={`chip ${day === d ? 'chip-active' : ''}`}
                        onClick={() => setDay(d)}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                  <div className="slot-grid" role="radiogroup" aria-label="Hora">
                    {slots
                      .filter((s) => dayOf(s.label) === day)
                      .map((s) => (
                        <button
                          type="button"
                          key={s.start}
                          role="radio"
                          aria-checked={slot === s.start}
                          disabled={!s.available}
                          className={`slot ${slot === s.start ? 'selected' : ''}`}
                          onClick={() => setSlot(s.start)}
                          title={s.available ? undefined : 'Esa hora ya está llena'}
                        >
                          {timeOf(s.label)}
                        </button>
                      ))}
                  </div>
                </>
              )}
            </>
          )}
        </section>

        {/* --- Datos --- */}
        <section className="card-section">
          <h2>Tus datos</h2>
          <label className="field">
            Nombre y apellido
            <input autoComplete="name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <label className="field">
            Teléfono
            <input
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              placeholder="0412-555-1234"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
            />
          </label>
          <label className="field">
            <span>
              {online ? 'Cédula de quien paga' : 'Cédula'}{' '}
              {!online && <span className="optional">(opcional)</span>}
            </span>
            <input
              inputMode="text"
              placeholder="V-12345678"
              maxLength={15}
              value={cedula}
              onChange={(e) => setCedula(e.target.value)}
            />
          </label>
          <label className="check">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            Guardar mis datos en este teléfono para la próxima
          </label>
        </section>

        {/* --- Pago --- */}
        <section className="card-section">
          <h2>¿Cómo vas a pagar?</h2>
          <fieldset className="choice-list">
            <legend className="visually-hidden">Forma de pago</legend>
            {store.online_payment && (
              <label className={`choice choice-featured ${online ? 'selected' : ''}`}>
                <input type="radio" name="payment" checked={online} onChange={() => setPayment('online')} />
                <span className="choice-main">
                  Pago Móvil
                  <small>Se confirma solo, sin enviar capture</small>
                </span>
                <span className="badge-fast">Al instante</span>
              </label>
            )}
            {store.online_payment && <p className="hint choice-divider">O coordina el pago por WhatsApp:</p>}
            {PAYMENT_METHODS.map(([value, label]) => (
              <label key={value} className={`choice ${payment === value ? 'selected' : ''}`}>
                <input type="radio" name="payment" checked={payment === value} onChange={() => { setPayment(value); setCash('') }} />
                <span className="choice-main">{label}</span>
              </label>
            ))}
          </fieldset>
          {mode === 'delivery' && isCash(payment) && (
            <CashTendered method={payment} label="¿Con cuánto pagas?" value={cash} onChange={setCash} />
          )}
          {!online && <p className="hint">Coordinas el pago con {store.name} por WhatsApp.</p>}
          <label className="field">
            <span>
              Comentario <span className="optional">(opcional)</span>
            </span>
            <textarea rows={2} maxLength={300} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
        </section>

        <Totals
          quote={quote}
          fallbackUsd={cart.totalUsdCents}
          rateValue={data.rate.value}
          mode={mode}
          loading={loading}
          zoneChosen={!zoneMissing}
        />

        {blocking
          .filter((p) => !['zone_required', 'slot_invalid'].includes(p.code) || (p.code === 'slot_invalid' && slot))
          .slice(0, 1)
          .map((p) => (
            <p key={p.code} className="form-error" role="alert">
              {p.message}
            </p>
          ))}
        {submitError && (
          <p className="form-error" role="alert">
            {submitError}
          </p>
        )}

        <div className="bottom-action">
          <button className={`btn big ${online ? 'btn-brand' : 'btn-wa'}`} disabled={submitting || !connected}>
            {submitting
              ? 'Enviando…'
              : !connected
                ? 'Sin conexión · tu pedido te espera'
                : `${online ? 'Ir a pagar' : 'Enviar pedido por WhatsApp'} · ${usd(quote?.total_usd_cents ?? cart.totalUsdCents)}`}
          </button>
        </div>
      </form>
    </>
  )
}

// Las etiquetas llegan como «Hoy, 1:00 p. m.»: día antes de la coma, hora después.
const dayOf = (label: string) => label.split(', ')[0]
const timeOf = (label: string) => label.split(', ').slice(1).join(', ')
