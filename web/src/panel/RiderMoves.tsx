import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { bs, usd } from '../lib/format'
import Drawer from './Drawer'
import { cents, newId } from './fields'
import { when, type RiderRow } from './riderCash'
import { isManager, type Role } from './roles'

type Entry = {
  id: string
  created_at: string
  kind: string
  category: string | null
  order_number: number | null
  amount_usd_cents: number
  cash_currency: 'usd' | 'bs' | null
  cash_cents: number
  reason: string | null
  by: string | null
}

const KINDS: Record<string, string> = {
  delivery_earning: 'Carrera',
  tip: 'Propina',
  cash_collected: 'Cobró en efectivo',
  cash_handover: 'Entregó efectivo',
  cash_kept: 'Se quedó con efectivo',
  cash_returned: 'Vuelve a tener efectivo',
  payout: 'Abono por R4',
  payout_reversal: 'Abono que no salió',
}
const CATEGORIES: Record<string, [label: string, sign: 1 | -1]> = {
  rain_bonus: ['Bono por lluvia', 1],
  goal_bonus: ['Bono por meta', 1],
  fuel_advance: ['Adelanto de gasolina', -1],
  manual_payout: ['Pago ya hecho por fuera', -1],
  other_plus: ['Otro: sumarle', 1],
  other_minus: ['Otro: restarle', -1],
}
const label = (e: Entry) =>
  e.kind === 'adjustment'
    ? e.category === 'other'
      ? 'Ajuste'
      : CATEGORIES[e.category ?? '']?.[0] ?? 'Ajuste'
    : (KINDS[e.kind] ?? e.kind) + (e.order_number ? ` · pedido #${e.order_number}` : '')

const signed = (n: number) => `${n < 0 ? '−' : '+'}${usd(Math.abs(n))}`

/** El libro de un motorizado en el período, y los ajustes que se le hacen a mano. */
export default function RiderMoves({
  base,
  rider,
  range,
  role,
  onChanged,
  onClose,
}: {
  base: string
  rider: RiderRow
  range: { from: string; to: string }
  role: Role
  onChanged: () => void
  onClose: () => void
}) {
  const url = `${base}/settlements/riders/${rider.rider_id}`
  const [list, setList] = useState<Entry[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    api<Entry[]>(`${url}/entries?from=${range.from}&to=${range.to}`, { auth: true })
      .then(setList)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar los movimientos.'))
  }, [url, range.from, range.to])
  useEffect(load, [load])

  return (
    <Drawer title={rider.name} onClose={onClose}>
      <p>
        {rider.net_usd_cents === 0
          ? 'Está al día.'
          : rider.net_usd_cents > 0
            ? `La tienda le debe ${usd(rider.net_usd_cents)}.`
            : `Debe entregar ${usd(-rider.net_usd_cents)}.`}
      </p>
      {isManager(role) && (
        <Adjust
          url={url}
          owner={role === 'owner' || role === 'superadmin'}
          onDone={() => {
            load()
            onChanged()
          }}
        />
      )}
      <section>
        <h3>Movimientos del período</h3>
        {error && <p className="form-error">{error}</p>}
        {!list && !error && <div className="skeleton-row" aria-busy="true" />}
        {list?.length === 0 && <p className="hint">No hay movimientos en estas fechas.</p>}
        <ul className="moves">
          {list?.map((e) => (
            <li key={e.id}>
              <span>
                <strong>{label(e)}</strong>
                <small>
                  {when(e.created_at)}
                  {e.by && ` · ${e.by}`}
                </small>
                {e.reason && <small>{e.reason}</small>}
              </span>
              <span className="num">
                {e.amount_usd_cents !== 0 && signed(e.amount_usd_cents)}
                {e.cash_currency === 'bs' && <small>{bs(Math.abs(e.cash_cents))}</small>}
                {e.cash_currency === 'usd' && e.amount_usd_cents === 0 && <small>{usd(Math.abs(e.cash_cents))}</small>}
              </span>
            </li>
          ))}
        </ul>
      </section>
    </Drawer>
  )
}

function Adjust({ url, owner, onDone }: { url: string; owner: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false)
  const [category, setCategory] = useState('rain_bonus')
  const [amount, setAmount] = useState('')
  const [reason, setReason] = useState('')
  const [requestId, setRequestId] = useState(newId)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (!open) {
    return (
      <button type="button" className="btn btn-outline" onClick={() => setOpen(true)}>
        Hacer un ajuste
      </button>
    )
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const value = cents(amount)
    if (!value) return setError('Escribe el monto en dólares, por ejemplo 2,00.')
    if (reason.trim().length < 3) return setError('Escribe el motivo: queda en el registro.')
    setBusy(true)
    setError(null)
    try {
      await api(`${url}/adjustments`, {
        auth: true,
        method: 'POST',
        body: JSON.stringify({
          request_id: requestId,
          category: category.startsWith('other') ? 'other' : category,
          amount_usd_cents: value * CATEGORIES[category][1],
          reason: reason.trim(),
        }),
      })
      setAmount('')
      setReason('')
      setRequestId(newId())
      setOpen(false)
      onDone()
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar. Vuelve a intentar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="card-section" onSubmit={submit} noValidate>
      <label className="field">
        <span>Tipo de ajuste</span>
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          {Object.entries(CATEGORIES)
            .filter(([key]) => owner || key !== 'manual_payout')
            .map(([key, [text]]) => (
              <option key={key} value={key}>
                {text}
              </option>
            ))}
        </select>
      </label>
      <label className="field">
        <span>Monto</span>
        <span className="input-prefix">
          $
          <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="2,00" />
        </span>
      </label>
      <label className="field">
        <span>Motivo</span>
        <input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} />
      </label>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="drawer-buttons">
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Guardando…' : 'Guardar ajuste'}
        </button>
        <button type="button" className="btn btn-ghost" onClick={() => setOpen(false)}>
          Cancelar
        </button>
      </div>
    </form>
  )
}
