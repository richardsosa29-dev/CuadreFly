import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { bankName } from '../lib/banks'
import { bs, rate, usd } from '../lib/format'
import Drawer from './Drawer'
import { PAYOUT_STATUS, type Batch, type Payout, type Skipped } from './riderCash'

/** Revisar un abono, autorizarlo con la contraseña del dueño y ver qué contesta el banco. */
export default function PayoutDrawer({
  base,
  initial,
  skipped,
  canApprove,
  simulated,
  onClose,
}: {
  base: string
  initial: Batch
  skipped: Skipped[]
  canApprove: boolean
  simulated: boolean
  onClose: () => void
}) {
  const url = `${base}/payouts/${initial.id}`
  const [batch, setBatch] = useState(initial)
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const draft = batch.status === 'draft'
  const waiting = batch.status === 'approved' || batch.status === 'processing'

  const load = useCallback(async () => setBatch(await api<Batch>(url, { auth: true })), [url])
  useEffect(() => {
    if (!waiting) return
    const timer = window.setInterval(() => void load().catch(() => {}), 1500)
    return () => window.clearInterval(timer)
  }, [waiting, load])

  async function approve(e: FormEvent) {
    e.preventDefault()
    if (!password) return setError('Escribe tu contraseña para autorizar.')
    setBusy(true)
    setError(null)
    try {
      setBatch(
        await api<Batch>(`${url}/approve`, {
          auth: true,
          method: 'POST',
          body: JSON.stringify({ password, rate: batch.rate }),
        }),
      )
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo autorizar. No se envió nada.')
      // Si cambió un saldo, unos datos o la tasa, el borrador ya trae lo nuevo.
      if (err instanceof ApiError && err.status === 409) await load().catch(() => {})
    } finally {
      setPassword('')
      setBusy(false)
    }
  }

  async function discard() {
    setBusy(true)
    try {
      await api(url, { auth: true, method: 'DELETE' })
      onClose()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo descartar.')
      setBusy(false)
    }
  }

  return (
    <Drawer title={draft ? 'Revisa el abono' : waiting ? 'Enviando al banco…' : 'Resultado del abono'} onClose={onClose} busy={busy}>
      {simulated && <p className="hint">Demo: el banco es simulado y no se mueve dinero.</p>}
      <ul className="pay-list">
        {batch.payouts.map((p) => (
          <li key={p.id}>
            <div className="pay-top">
              <strong>{p.rider_name}</strong>
              <strong className="num">{p.amount_ves_cents !== null ? bs(p.amount_ves_cents) : usd(p.amount_usd_cents)}</strong>
            </div>
            <dl>
              {p.destination.account ? (
                <div>
                  <dt>Cuenta</dt>
                  <dd className="mono">{p.destination.account}</dd>
                </div>
              ) : (
                <div>
                  <dt>Teléfono</dt>
                  <dd className="mono">{p.destination.phone}</dd>
                </div>
              )}
              <div>
                <dt>Banco</dt>
                <dd>{bankName(p.destination.bank_code)}</dd>
              </div>
              <div>
                <dt>Cédula o RIF</dt>
                <dd className="mono">{p.destination.cedula}</dd>
              </div>
              <div>
                <dt>En dólares</dt>
                <dd>{usd(p.amount_usd_cents)}</dd>
              </div>
            </dl>
            {p.data_changed_recently && (
              <p className="notice">Estos datos se cambiaron en las últimas 24 horas. Confírmalos con {p.rider_name}.</p>
            )}
            {!draft && (
              <p className="pay-state" role="status">
                <span className={`pill ${PAYOUT_STATUS[p.status][1]}`}>{PAYOUT_STATUS[p.status][0]}</span>
                {p.r4_reference && <span className="mono">Ref. {p.r4_reference}</span>}
                {p.status !== 'paid' && p.bank_message && <span>{p.bank_message}</span>}
              </p>
            )}
          </li>
        ))}
      </ul>
      {skipped.length > 0 && (
        <div className="notice">
          <strong>Quedaron por fuera</strong>
          <ul>
            {skipped.map((s) => (
              <li key={s.rider_id}>
                {s.name}: {s.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      <dl className="pay-total">
        <div>
          <dt>Tasa BCV{batch.rate_day && ` del ${batch.rate_day.split('-').reverse().join('/')}`}</dt>
          <dd>{batch.rate ? rate(batch.rate) : 'Sin tasa al día'}</dd>
        </div>
        <div>
          <dt>Total ({usd(batch.total_usd_cents)})</dt>
          <dd>
            <strong>{batch.total_ves_cents !== null ? bs(batch.total_ves_cents) : '—'}</strong>
          </dd>
        </div>
      </dl>

      {draft && canApprove && batch.payouts.length > 0 && (
        <form className="settings-form" onSubmit={approve} noValidate>
          <label className="field">
            <span>Tu contraseña de CuadreFly</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </label>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <button className="btn btn-primary big" disabled={busy || !batch.rate}>
            {busy ? 'Autorizando…' : `Abonar ${batch.total_ves_cents !== null ? bs(batch.total_ves_cents) : ''}`}
          </button>
          <p className="hint">Sale de la cuenta R4 de la tienda por Crédito Inmediato. Una vez enviado no se puede cancelar.</p>
        </form>
      )}
      {draft && !canApprove && <p className="notice">Quedó preparado. El dueño lo autoriza desde Caja, en «Por autorizar».</p>}
      {error && !(draft && canApprove && batch.payouts.length > 0) && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {draft ? (
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void discard()}>
          Descartar
        </button>
      ) : (
        <>
          {waiting && <p className="hint">Puedes cerrar esta ventana: el resultado queda en «Abonos hechos».</p>}
          <button type="button" className="btn btn-outline" onClick={onClose}>
            {waiting ? 'Cerrar' : 'Listo'}
          </button>
        </>
      )}
    </Drawer>
  )
}

/** El dueño miró su banco: qué pasó con un abono sin respuesta, o con uno cuyo dinero regresó. */
export function ResolveDrawer({
  base,
  payout: p,
  onClose,
  onDone,
}: {
  base: string
  payout: Payout
  onClose: () => void
  onDone: (text: string) => void
}) {
  const wasPaid = p.status === 'paid'
  const [outcome, setOutcome] = useState<'paid' | 'failed' | 'returned' | null>(wasPaid ? 'returned' : null)
  const [reference, setReference] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!outcome) return setError('Di qué viste en tu banco.')
    if (outcome === 'paid' && !/^\d{4,40}$/.test(reference.trim())) return setError('Escribe la referencia que aparece en tu banco.')
    if (!password) return setError('Escribe tu contraseña para confirmar.')
    setBusy(true)
    setError(null)
    try {
      await api(`${base}/payouts/items/${p.id}/resolve`, {
        auth: true,
        method: 'POST',
        body: JSON.stringify({ password, outcome, reference: outcome === 'paid' ? reference.trim() : null }),
      })
      onDone(outcome === 'paid' ? 'El abono quedó como pagado.' : `El saldo volvió a la cuenta de ${p.rider_name}.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo cerrar. Vuelve a intentar.')
      setPassword('')
      setBusy(false)
    }
  }

  return (
    <Drawer title={wasPaid ? 'El dinero regresó' : 'Cerrar a mano'} onClose={onClose} busy={busy}>
      <form className="settings-form" onSubmit={submit} noValidate>
        <p>
          {p.amount_ves_cents !== null && bs(p.amount_ves_cents)} a {p.rider_name}.{' '}
          {wasPaid
            ? 'Hazlo solo si ya viste el dinero de vuelta en la cuenta de la tienda.'
            : 'R4 no contestó. Entra a tu banco en línea y busca el movimiento antes de seguir.'}
        </p>
        {p.concept && (
          <p>
            Concepto en tu estado de cuenta: <strong className="mono">{p.concept}</strong>
          </p>
        )}
        {!wasPaid && (
          <fieldset className="choice-list">
            <legend>¿Qué viste en tu banco?</legend>
            {(
              [
                ['paid', 'El pago salió'],
                ['failed', 'El pago no aparece'],
              ] as const
            ).map(([value, text]) => (
              <label key={value} className={`choice ${outcome === value ? 'selected' : ''}`}>
                <input type="radio" name="outcome" checked={outcome === value} onChange={() => setOutcome(value)} />
                <span className="choice-main">{text}</span>
              </label>
            ))}
          </fieldset>
        )}
        {outcome === 'paid' && (
          <label className="field">
            <span>Referencia</span>
            <input inputMode="numeric" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={40} />
          </label>
        )}
        {outcome === 'failed' && (
          <p className="notice notice-closed">
            El saldo vuelve al motorizado y se le podrá abonar otra vez. Si el pago sí había salido, le pagarías dos veces.
          </p>
        )}
        <label className="field">
          <span>Tu contraseña de CuadreFly</span>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Guardando…' : 'Confirmar'}
        </button>
      </form>
    </Drawer>
  )
}
