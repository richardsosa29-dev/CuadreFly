import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError } from '../lib/api'
import { bs, rate, usd } from '../lib/format'
import { PageHeader } from './CartPage'
import { useStore } from './StoreContext'
import type { OrderView } from './TrackingPage'

// Mientras se espera el pago se pregunta seguido: el criterio es verlo en menos de 5 segundos.
const POLL_MS = 2_000

/** Pago Móvil conciliado: el cliente paga el monto exacto en Bs y R4 nos avisa. Sin capturas. */
export default function PaymentPage() {
  const { orderId = '' } = useParams()
  const { slug, base, data } = useStore()
  const navigate = useNavigate()
  const [order, setOrder] = useState<OrderView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [paidClicked, setPaidClicked] = useState(false)
  const [showRef, setShowRef] = useState(false)
  const [reference, setReference] = useState('')
  const [payerPhone, setPayerPhone] = useState('')
  const [refError, setRefError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [now, setNow] = useState(() => Date.now())
  const [copied, setCopied] = useState<string | null>(null)

  const url = `/api/public/stores/${encodeURIComponent(slug)}/orders/${encodeURIComponent(orderId)}`

  const load = useCallback(() => {
    api<OrderView>(url)
      .then((o) => {
        setOrder(o)
        setError(null)
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar tu pedido.'))
  }, [url])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, POLL_MS)
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    return () => {
      window.clearInterval(timer)
      window.clearInterval(clock)
    }
  }, [load])

  const pay = order?.payment
  const confirmed = pay?.status === 'confirmed' || (order != null && order.status !== 'pending_payment')
  const secondsLeft = pay?.locked_until ? Math.max(0, Math.floor((new Date(pay.locked_until).getTime() - now) / 1000)) : 0
  const expired = !confirmed && (pay?.expired || (pay?.locked_until != null && secondsLeft === 0))

  async function refreshRate() {
    setBusy(true)
    try {
      setOrder(await api<OrderView>(`${url}/refresh-rate`, { method: 'POST' }))
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No pudimos actualizar el monto.')
    } finally {
      setBusy(false)
    }
  }

  async function sendReference(e: FormEvent) {
    e.preventDefault()
    setRefError(null)
    setBusy(true)
    try {
      setOrder(
        await api<OrderView>(`${url}/reference`, {
          method: 'POST',
          body: JSON.stringify({ reference, payer_phone: payerPhone }),
        }),
      )
    } catch (err) {
      setRefError(err instanceof ApiError ? err.message : 'No pudimos validar la referencia.')
    } finally {
      setBusy(false)
    }
  }

  async function simulate() {
    if (!order?.payment) return
    setBusy(true)
    setPaidClicked(true)
    try {
      await api('/api/dev/r4/pago-movil', {
        method: 'POST',
        body: JSON.stringify({ slug, cedula: order.payment.payer_cedula, amount_bs_cents: order.payment.amount_bs_cents }),
      })
      load()
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'El simulador no respondió.')
    } finally {
      setBusy(false)
    }
  }

  function copy(label: string, value: string) {
    navigator.clipboard
      ?.writeText(value)
      .then(() => {
        setCopied(label)
        window.setTimeout(() => setCopied((c) => (c === label ? null : c)), 1500)
      })
      .catch(() => undefined)
  }

  if (!order || !pay) {
    return (
      <>
        <PageHeader title="Pagar" back={base || '/'} />
        <main className="store-body">
          {error ? <p className="notice notice-closed">{error}</p> : <div className="skeleton-row tall" aria-busy="true" />}
          {order && !pay && (
            <Link className="btn" to={`${base}/pedido/${order.id}`}>
              Ver mi pedido
            </Link>
          )}
        </main>
      </>
    )
  }

  const amountPlain = (pay.amount_bs_cents / 100).toFixed(2).replace('.', ',')
  const rows: [string, string, string][] = [
    ['Banco', pay.bank_label, '0169'],
    ['Teléfono', pay.commerce_phone, pay.commerce_phone.replace(/\D/g, '')],
    ...(pay.rif ? ([['RIF', pay.rif, pay.rif.replace(/\W/g, '')]] as [string, string, string][]) : []),
    ['Monto', bs(pay.amount_bs_cents), amountPlain],
  ]

  return (
    <>
      <PageHeader title={`Pagar ${usd(order.total_usd_cents)}`} back={base || '/'} />
      <main className="store-body">
        {confirmed ? (
          <section className="pay-done" aria-live="assertive">
            <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="9" />
              <path d="M8 12l3 3 5-6" />
            </svg>
            <div>
              <h2>¡Pago confirmado!</h2>
              <p>
                Ref. {pay.reference} · Pedido #{order.number}. Ya pasó a la cocina.
              </p>
            </div>
            <button className="btn btn-brand big" onClick={() => navigate(`${base}/pedido/${order.id}`)}>
              Seguir mi pedido
            </button>
          </section>
        ) : expired ? (
          <section className="card-section" role="alert">
            <h2>El monto en Bs cambió</h2>
            <p className="hint">
              Pasaron más de 15 minutos y la tasa se actualiza. En dólares sigue igual: {usd(order.total_usd_cents)}.
              Si ya pagaste el monto anterior, ingresa la referencia abajo.
            </p>
            <button className="btn btn-brand big" onClick={refreshRate} disabled={busy}>
              Usar el nuevo monto
            </button>
          </section>
        ) : (
          <>
            <section className="pay-amount">
              <span>Paga exactamente</span>
              <strong>{bs(pay.amount_bs_cents)}</strong>
              <span className="pay-lock">
                Monto válido por {Math.floor(secondsLeft / 60)}:{String(secondsLeft % 60).padStart(2, '0')} · tasa BCV{' '}
                {rate(pay.rate)} congelada
              </span>
            </section>

            <ul className="pay-rows">
              {rows.map(([k, label, value]) => (
                <li key={k}>
                  <span>
                    <small>{k}</small>
                    <b>{label}</b>
                  </span>
                  <button type="button" className="btn small" onClick={() => copy(k, value)}>
                    {copied === k ? 'Copiado' : 'Copiar'}
                  </button>
                </li>
              ))}
            </ul>

            <p className="hint">
              Paga desde la cédula <b>{pay.payer_cedula}</b>. Con ella y el monto exacto confirmamos tu pago solos; no hace
              falta enviar capture.
            </p>

            {paidClicked && (
              <div className="pay-waiting" role="status">
                <span className="spinner" aria-hidden="true" />
                <div>
                  <b>Esperando tu pago…</b>
                  <div>Apenas R4 lo reciba, tu pedido pasa a la cocina.</div>
                </div>
              </div>
            )}
          </>
        )}

        {!confirmed && (
          <>
            <button type="button" className="link-btn left" onClick={() => setShowRef((s) => !s)}>
              ¿Pagaste desde otra cédula? Ingresa la referencia
            </button>
            {showRef && (
              <form className="ref-form" onSubmit={sendReference}>
                <p className="hint">Escribe los datos tal como aparecen en el comprobante de tu banco.</p>
                <label className="field">
                  Referencia completa del pago
                  <input
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="Ej.: 83736278"
                    value={reference}
                    onChange={(e) => setReference(e.target.value)}
                  />
                </label>
                <label className="field">
                  Teléfono desde el que pagaste
                  <input
                    type="tel"
                    inputMode="tel"
                    autoComplete="tel"
                    placeholder="Ej.: 0414-555-1234"
                    value={payerPhone}
                    onChange={(e) => setPayerPhone(e.target.value)}
                  />
                </label>
                <button
                  className="btn btn-primary"
                  disabled={busy || reference.replace(/\D/g, '').length < 6 || payerPhone.replace(/\D/g, '').length < 10}
                >
                  Validar pago
                </button>
                {refError && (
                  <p className="form-error" role="alert">
                    {refError}
                  </p>
                )}
              </form>
            )}
          </>
        )}

        {error && <p className="form-error">{error}</p>}
      </main>

      {!confirmed && !expired && (
        <div className="bottom-action">
          {data.store.payment_simulator && (
            <button className="btn big sim-btn" onClick={simulate} disabled={busy}>
              Demo: simular el Pago Móvil desde el banco
            </button>
          )}
          {!paidClicked && (
            <button className="btn btn-brand big" onClick={() => setPaidClicked(true)}>
              Ya hice el Pago Móvil
            </button>
          )}
        </div>
      )}
    </>
  )
}
