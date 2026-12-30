import { useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { bs, usd } from '../lib/format'
import Drawer from './Drawer'
import { bigCents, money, newId } from './fields'
import type { RiderRow } from './riderCash'

/** El motorizado entrega en caja lo que cobró en la puerta. */
export default function ReceiveCash({
  base,
  rider,
  onClose,
  onDone,
}: {
  base: string
  rider: RiderRow
  onClose: () => void
  onDone: (text: string) => void
}) {
  const both = rider.cash.usd_cents > 0 && rider.cash.bs_cents > 0
  const [currency, setCurrency] = useState<'usd' | 'bs'>(rider.cash.usd_cents > 0 ? 'usd' : 'bs')
  const held = currency === 'usd' ? rider.cash.usd_cents : rider.cash.bs_cents
  const show = currency === 'usd' ? usd : bs
  // Lo que falta si se queda con sus ganancias. Con las dos monedas en mano no se puede repartir solo.
  const least = both
    ? null
    : rider.net_usd_cents >= 0
      ? 0
      : Math.min(held, Math.ceil((held * -rider.net_usd_cents) / rider.cash.value_usd_cents))
  const [amount, setAmount] = useState(money(held))
  const [keep, setKeep] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [requestId] = useState(newId)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const cents = bigCents(amount) ?? 0
    if (Number.isNaN(cents) || cents > held) return setError(`Escribe un monto de hasta ${show(held)}.`)
    if (cents === 0 && !keep) return setError('Escribe cuánto efectivo entrega.')
    setBusy(true)
    setError(null)
    try {
      await api(`${base}/settlements/riders/${rider.rider_id}/cash`, {
        auth: true,
        method: 'POST',
        body: JSON.stringify({ request_id: requestId, currency, amount_cents: cents, keep_rest: keep, note: note.trim() || null }),
      })
      onDone(cents ? `${rider.name} entregó ${show(cents)}.` : `${rider.name} se quedó con el efectivo como pago.`)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo registrar. Vuelve a intentar.')
      setBusy(false)
    }
  }

  return (
    <Drawer title={`Efectivo de ${rider.name}`} onClose={onClose} busy={busy}>
      <form className="settings-form" onSubmit={submit} noValidate>
        <p>
          Lleva encima {rider.cash.usd_cents > 0 && <strong>{usd(rider.cash.usd_cents)}</strong>}
          {both && ' y '}
          {rider.cash.bs_cents > 0 && <strong>{bs(rider.cash.bs_cents)}</strong>} de sus entregas.
        </p>
        {both && (
          <div className="seg" role="group" aria-label="Moneda">
            {(['usd', 'bs'] as const).map((c) => (
              <button
                key={c}
                type="button"
                aria-pressed={currency === c}
                onClick={() => {
                  setCurrency(c)
                  setAmount(money(c === 'usd' ? rider.cash.usd_cents : rider.cash.bs_cents))
                }}
              >
                {c === 'usd' ? 'Dólares' : 'Bolívares'}
              </button>
            ))}
          </div>
        )}
        <label className="field">
          <span>Cuánto entrega</span>
          <span className="input-prefix">
            {currency === 'usd' ? '$' : 'Bs.'}
            <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </span>
        </label>
        {least !== null && least < held && (
          <button
            type="button"
            className="btn btn-outline"
            onClick={() => {
              setAmount(money(least))
              setKeep(true)
            }}
          >
            {least === 0 ? 'Se queda con todo: es menos de lo que ganó' : `Entrega ${show(least)} y se queda con su ganancia`}
          </button>
        )}
        <label className="check">
          <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          Se queda con el resto como pago de sus carreras
        </label>
        <label className="field">
          <span>Nota (opcional)</span>
          <input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Registrando…' : 'Registrar entrega en caja'}
        </button>
      </form>
    </Drawer>
  )
}
