import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { downloadCsv } from '../lib/csvFile'
import { bs, rate, usd } from '../lib/format'
import { todayCaracas } from './CashPanel'
import { newId } from './fields'
import PayoutDrawer, { ResolveDrawer } from './PayoutDrawer'
import ReceiveCash from './ReceiveCash'
import {
  PAYOUT_STATUS,
  whereTo,
  when,
  type Batch,
  type Payout,
  type Payouts,
  type RiderRow,
  type Settlements,
  type Skipped,
} from './riderCash'
import RiderMoves from './RiderMoves'
import './ridersCash.css'
import { isManager, type Role } from './roles'
import { useLiveEvents } from './useLiveEvents'

function daysAgo(n: number): string {
  const d = new Date(`${todayCaracas()}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() - n)
  return d.toISOString().slice(0, 10)
}
const RANGES: [string, number][] = [
  ['Hoy', 0],
  ['7 días', 6],
  ['30 días', 29],
]

type Open =
  | { kind: 'cash'; rider: RiderRow }
  | { kind: 'moves'; rider: RiderRow }
  | { kind: 'payout'; batch: Batch; skipped: Skipped[] }
  | { kind: 'resolve'; payout: Payout }

/** «Cuadre y pagos a motorizados»: cuánto ganó cada uno, qué efectivo lleva y a quién hay que abonarle. */
export default function RidersCash({ slug, role }: { slug: string; role: Role }) {
  const base = `/api/panel/${encodeURIComponent(slug)}`
  const manager = isManager(role)
  const [from, setFrom] = useState(todayCaracas)
  const [to, setTo] = useState(todayCaracas)
  const [data, setData] = useState<Settlements | null>(null)
  const [pays, setPays] = useState<Payouts | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [open, setOpen] = useState<Open | null>(null)

  const load = useCallback(async () => {
    const range = `from=${from}&to=${to}`
    try {
      const [s, p] = await Promise.all([
        api<Settlements>(`${base}/settlements?${range}`, { auth: true }),
        manager ? api<Payouts>(`${base}/payouts?${range}`, { auth: true }) : null,
      ])
      setData(s)
      setPays(p)
      setError(null)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No pudimos cargar el cuadre.')
    }
  }, [base, from, to, manager])
  useEffect(() => void load(), [load])
  useLiveEvents(slug, (e) => {
    if (e.type === 'payout.updated' || e.type === 'order.updated') void load()
  })

  async function run(work: () => Promise<string | null>) {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      setNote(await work())
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo. Vuelve a intentar.')
    } finally {
      setBusy(false)
    }
  }

  const prepare = (ids: string[] | null) =>
    run(async () => {
      const r = await api<{ batch: Batch; skipped: Skipped[] }>(`${base}/payouts`, {
        auth: true,
        method: 'POST',
        body: JSON.stringify({ request_id: newId(), rider_ids: ids }),
      })
      setOpen({ kind: 'payout', batch: r.batch, skipped: r.skipped })
      void load()
      return null
    })

  const claim = (orderId: string, riderId: string) =>
    run(async () => {
      await api(`${base}/settlements/orders/${orderId}/rider`, {
        auth: true,
        method: 'POST',
        body: JSON.stringify({ rider_id: riderId }),
      })
      await load()
      return 'Listo: la entrega quedó en su cuenta.'
    })

  const ask = (batchId: string) =>
    run(async () => {
      const b = await api<Batch>(`${base}/payouts/${batchId}/refresh`, { auth: true, method: 'POST' })
      await load()
      return b.status === 'processing' ? 'El banco todavía no responde. Te avisamos aquí cuando lo haga.' : null
    })

  if (!data) {
    return error ? <p className="notice notice-closed">{error}</p> : <div className="skeleton-row tall" aria-busy="true" />
  }

  const riders = data.riders
  const owed = riders.filter((r) => r.net_usd_cents > 0)
  const owing = riders.filter((r) => r.net_usd_cents < 0)
  const payable = owed.filter((r) => r.payout_enabled)
  const sum = (rows: RiderRow[], pick: (r: RiderRow) => number) => rows.reduce((n, r) => n + pick(r), 0)
  const drafts = pays?.batches.filter((b) => b.status === 'draft') ?? []
  const history = (pays?.batches ?? [])
    .filter((b) => b.status !== 'draft')
    .flatMap((b) => b.payouts.map((p) => ({ b, p })))
  const today = todayCaracas()

  const exportRiders = () =>
    downloadCsv(`motorizados-${from}-a-${to}.csv`, [
      ['Motorizado', 'Carreras', 'Tarifas $', 'Comisión $', 'Propinas $', 'Ganancia $', 'Efectivo en mano $', 'Efectivo en mano Bs', 'Saldo $'],
      ...riders.map((r) => [
        r.name,
        r.rides,
        r.gross_usd_cents / 100,
        r.commission_usd_cents / 100,
        r.tips_usd_cents / 100,
        r.earned_usd_cents / 100,
        r.cash.usd_cents / 100,
        r.cash.bs_cents / 100,
        r.net_usd_cents / 100,
      ]),
    ])
  const exportPayouts = () =>
    downloadCsv(`abonos-motorizados-${from}-a-${to}.csv`, [
      ['Autorizado', 'Motorizado', 'Destino', 'Monto $', 'Tasa BCV', 'Monto Bs', 'Estado', 'Referencia', 'Respuesta del banco', 'Autorizó'],
      ...history.map(({ b, p }) => [
        b.approved_at ? when(b.approved_at) : '',
        p.rider_name,
        whereTo(p.destination),
        p.amount_usd_cents / 100,
        b.rate ? Number(b.rate) : null,
        p.amount_ves_cents === null ? null : p.amount_ves_cents / 100,
        PAYOUT_STATUS[p.status][0],
        p.r4_reference ?? '',
        p.bank_message ?? '',
        b.approved_by ?? '',
      ]),
    ])

  return (
    <section className="riders-cash">
      <div className="riders-range">
        <div className="seg" role="group" aria-label="Período">
          {RANGES.map(([label, back]) => (
            <button
              key={label}
              type="button"
              aria-pressed={from === daysAgo(back) && to === today}
              onClick={() => {
                setFrom(daysAgo(back))
                setTo(today)
              }}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="field">
          <span>Desde</span>
          <input type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} />
        </label>
        <label className="field">
          <span>Hasta</span>
          <input type="date" value={to} min={from} max={today} onChange={(e) => e.target.value && setTo(e.target.value)} />
        </label>
      </div>

      <div role="status" aria-live="polite">
        {note && <p className="ok-text">{note}</p>}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <div className="kpis">
        <div className="kpi kpi-hero">
          <span>Por abonar</span>
          <strong>{usd(sum(owed, (r) => r.net_usd_cents))}</strong>
          <small>
            {data.rate
              ? `${bs(sum(owed, (r) => r.net_bs_cents ?? 0))} a la tasa BCV de hoy, ${rate(data.rate)}`
              : 'Todavía no hay tasa BCV'}
          </small>
        </div>
        <div className="kpi">
          <span>Deben entregar en efectivo</span>
          <strong>{usd(sum(owing, (r) => Math.abs(r.net_usd_cents)))}</strong>
          <small>Ya descontadas sus ganancias</small>
        </div>
        <div className="kpi">
          <span>Carreras del período</span>
          <strong>{sum(riders, (r) => r.rides)}</strong>
          <small>Comisión de la tienda: {usd(sum(riders, (r) => r.commission_usd_cents))}</small>
        </div>
      </div>

      {data.unassigned.length > 0 && (
        <section className="card-section" aria-labelledby="loose-title">
          <h2 id="loose-title">Entregas sin motorizado</h2>
          <p className="hint">Di quién las llevó para sumarle la ganancia y anotar el efectivo que cobró.</p>
          <ul className="loose-list">
            {data.unassigned.map((o) => (
              <li key={o.id}>
                <span>
                  <strong>Pedido #{o.number}</strong>
                  <small>
                    {when(o.delivered_at)} · tarifa {usd(o.gross_usd_cents)}
                  </small>
                </span>
                <select
                  aria-label={`Quién llevó el pedido #${o.number}`}
                  value=""
                  disabled={busy || !riders.length}
                  onChange={(e) => void claim(o.id, e.target.value)}
                >
                  <option value="" disabled>
                    {riders.length ? 'Elegir…' : 'No hay motorizados'}
                  </option>
                  {riders
                    .filter((r) => r.is_active)
                    .map((r) => (
                      <option key={r.rider_id} value={r.rider_id}>
                        {r.name}
                      </option>
                    ))}
                </select>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="riders-head">
        <h2>Cuadre por motorizado</h2>
        <div>
          {riders.length > 0 && (
            <button type="button" className="btn btn-ghost small" onClick={exportRiders}>
              Descargar CSV
            </button>
          )}
          {manager && pays?.available && payable.length > 1 && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void prepare(null)}>
              Abonar a todos ({payable.length})
            </button>
          )}
        </div>
      </div>

      {riders.length === 0 ? (
        <p className="empty">
          Todavía no tienes motorizados. {manager ? 'Agrégalos en «Equipo».' : 'El dueño o el gerente los agregan en «Equipo».'}
        </p>
      ) : (
        <div className="table-wrap">
          <table className="data-table stack-table">
            <thead>
              <tr>
                <th>Motorizado</th>
                <th className="num">Carreras</th>
                <th className="num">Tarifas</th>
                <th className="num">Comisión</th>
                <th className="num">Efectivo en mano</th>
                <th className="num">Saldo</th>
                <th>
                  <span className="sr-only">Acciones</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {riders.map((r) => (
                <tr key={r.rider_id}>
                  <td className="stack-title">
                    {r.name} {!r.is_active && <span className="pill">Ya no trabaja aquí</span>}
                  </td>
                  <td className="num" data-label="Carreras">
                    {r.rides}
                  </td>
                  <td className="num" data-label="Tarifas">
                    {usd(r.gross_usd_cents)}
                    {r.tips_usd_cents > 0 && <small>+ {usd(r.tips_usd_cents)} de propina</small>}
                  </td>
                  <td className="num" data-label="Comisión">
                    {usd(r.commission_usd_cents)}
                  </td>
                  <td className="num" data-label="Efectivo en mano">
                    {r.cash.usd_cents > 0 && <span>{usd(r.cash.usd_cents)}</span>}
                    {r.cash.bs_cents > 0 && <span>{bs(r.cash.bs_cents)}</span>}
                    {!r.cash.usd_cents && !r.cash.bs_cents && '—'}
                  </td>
                  <td className="num" data-label="Saldo">
                    <Net row={r} />
                  </td>
                  <td className="stack-actions">
                    {(r.cash.usd_cents > 0 || r.cash.bs_cents > 0) && (
                      <button type="button" className="btn small btn-outline" onClick={() => setOpen({ kind: 'cash', rider: r })}>
                        Recibir efectivo
                      </button>
                    )}
                    {manager && pays?.available && r.net_usd_cents > 0 && r.payout_enabled && (
                      <button
                        type="button"
                        className="btn small btn-primary"
                        disabled={busy}
                        onClick={() => void prepare([r.rider_id])}
                      >
                        Abonar
                      </button>
                    )}
                    <button type="button" className="btn small btn-ghost" onClick={() => setOpen({ kind: 'moves', rider: r })}>
                      Movimientos
                    </button>
                    {manager && r.net_usd_cents > 0 && !r.payout_enabled && (
                      <small className="hint">Para abonarle, carga sus datos en «Equipo».</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {manager && pays && !pays.available && (
        <p className="hint">
          Los abonos por R4 aún no están activos en esta tienda. Mientras tanto, paga por fuera y anótalo en «Movimientos» como
          pago ya hecho.
        </p>
      )}

      {drafts.length > 0 && (
        <section className="card-section" aria-labelledby="draft-title">
          <h2 id="draft-title">Por autorizar</h2>
          <ul className="loose-list">
            {drafts.map((b) => (
              <li key={b.id}>
                <span>
                  <strong>
                    {usd(b.total_usd_cents)} para {b.payouts.length === 1 ? b.payouts[0].rider_name : `${b.payouts.length} motorizados`}
                  </strong>
                  <small>Preparado el {when(b.created_at)}</small>
                </span>
                <button type="button" className="btn small btn-outline" onClick={() => setOpen({ kind: 'payout', batch: b, skipped: [] })}>
                  Revisar
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {manager && (
        <>
          <div className="riders-head">
            <h2>Abonos hechos</h2>
            {history.length > 0 && (
              <button type="button" className="btn btn-ghost small" onClick={exportPayouts}>
                Descargar CSV
              </button>
            )}
          </div>
          {history.length === 0 ? (
            <p className="empty">No hay abonos en este período.</p>
          ) : (
            <div className="table-wrap">
              <table className="data-table stack-table">
                <thead>
                  <tr>
                    <th>Motorizado</th>
                    <th>Fecha</th>
                    <th className="num">Monto</th>
                    <th>Estado</th>
                    <th>
                      <span className="sr-only">Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {history.map(({ b, p }) => {
                    const row = riders.find((r) => r.rider_id === p.rider_id)
                    return (
                      <tr key={p.id}>
                        <td className="stack-title">
                          {p.rider_name}
                          <small>{whereTo(p.destination)}</small>
                        </td>
                        <td data-label="Fecha">{b.approved_at && when(b.approved_at)}</td>
                        <td className="num" data-label="Monto">
                          {p.amount_ves_cents !== null && bs(p.amount_ves_cents)}
                          <small>{usd(p.amount_usd_cents)}</small>
                        </td>
                        <td data-label="Estado" className="pay-state">
                          <span className={`pill ${PAYOUT_STATUS[p.status][1]}`}>{PAYOUT_STATUS[p.status][0]}</span>
                          {p.r4_reference && <small className="mono">Ref. {p.r4_reference}</small>}
                          {p.status !== 'paid' && p.bank_message && <small>{p.bank_message}</small>}
                          {p.review_note && <small className="form-error">{p.review_note}</small>}
                        </td>
                        <td className="stack-actions">
                          {(p.status === 'processing' || p.status === 'approved') && (
                            <button type="button" className="btn small btn-outline" disabled={busy} onClick={() => void ask(b.id)}>
                              Consultar
                            </button>
                          )}
                          {pays?.can_approve && (p.can_resolve || p.status === 'paid') && (
                            <button type="button" className="btn small btn-ghost" onClick={() => setOpen({ kind: 'resolve', payout: p })}>
                              {p.status === 'paid' ? 'Me lo devolvieron' : 'Cerrar a mano'}
                            </button>
                          )}
                          {p.status === 'failed' && row && row.net_usd_cents > 0 && row.payout_enabled && (
                            <button
                              type="button"
                              className="btn small btn-outline"
                              disabled={busy}
                              onClick={() => void prepare([p.rider_id])}
                            >
                              Intentar de nuevo
                            </button>
                          )}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {open?.kind === 'cash' && (
        <ReceiveCash
          base={base}
          rider={open.rider}
          onClose={() => setOpen(null)}
          onDone={(text) => {
            setOpen(null)
            setNote(text)
            void load()
          }}
        />
      )}
      {open?.kind === 'moves' && (
        <RiderMoves
          base={base}
          rider={riders.find((r) => r.rider_id === open.rider.rider_id) ?? open.rider}
          range={{ from, to }}
          role={role}
          onChanged={load}
          onClose={() => setOpen(null)}
        />
      )}
      {open?.kind === 'payout' && (
        <PayoutDrawer
          base={base}
          initial={open.batch}
          skipped={open.skipped}
          canApprove={pays?.can_approve ?? false}
          simulated={pays?.simulated ?? false}
          onClose={() => {
            setOpen(null)
            void load()
          }}
        />
      )}
      {open?.kind === 'resolve' && (
        <ResolveDrawer
          base={base}
          payout={open.payout}
          onClose={() => setOpen(null)}
          onDone={(text) => {
            setOpen(null)
            setNote(text)
            void load()
          }}
        />
      )}
    </section>
  )
}

function Net({ row }: { row: RiderRow }) {
  if (row.net_usd_cents === 0) return <span className="net">Al día</span>
  const owes = row.net_usd_cents < 0
  return (
    <span className={`net ${owes ? 'net-owes' : 'net-owed'}`}>
      <small>{owes ? 'Debe entregar' : 'Por abonar'}</small>
      <strong>{usd(Math.abs(row.net_usd_cents))}</strong>
      {row.net_bs_cents !== null && <small>{bs(Math.abs(row.net_bs_cents))}</small>}
    </span>
  )
}
