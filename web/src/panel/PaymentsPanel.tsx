import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { bs } from '../lib/format'
import { includes, Upgrade, type PlanInfo } from './plan'
import { useLiveEvents } from './useLiveEvents'

type PanelPayment = {
  id: string
  method: string
  status: 'confirmed' | 'unmatched' | 'pending' | 'failed' | 'refunded'
  amount_bs_cents: number
  payer_cedula: string | null
  payer_phone: string | null
  payer_bank: string | null
  reference: string | null
  received_at: string
  order_id: string | null
  order_number: number | null
}

const timeFmt = new Intl.DateTimeFormat('es-VE', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Caracas' })

/** Pagos y caja (demo): movimientos del día conciliados con pedidos y pagos sin pedido. */
export default function PaymentsPanel({ slug, plan, storeName }: { slug: string; plan: PlanInfo | null; storeName: string }) {
  const [list, setList] = useState<PanelPayment[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    api<PanelPayment[]>(`/api/panel/${encodeURIComponent(slug)}/payments`, { auth: true })
      .then((p) => {
        setList(p)
        setError(null)
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar los pagos.'))
  }, [slug])

  useEffect(() => {
    load()
  }, [load])

  useLiveEvents(slug, (e) => {
    if (e.type === 'order.paid' || e.type === 'payment.unmatched') load()
  })

  if (error) return <p className="notice notice-closed">{error}</p>
  if (!list) return <div className="skeleton-row tall" aria-busy="true" />

  // Si la tienda bajó de plan, los pagos que ya recibió se siguen viendo.
  if (!list.length && !includes(plan, 'online_payment')) {
    return (
      <Upgrade
        title="El Pago Móvil verificado viene con el plan Crece"
        text="Cada pago se confirma solo con R4 y el pedido llega a la cocina ya pagado. Hoy tus clientes te pagan por WhatsApp y tú revisas."
        storeName={storeName}
      />
    )
  }

  const today = list.filter((p) => p.status === 'confirmed')
  const unmatched = list.filter((p) => p.status === 'unmatched')
  const totalToday = today.reduce((n, p) => n + p.amount_bs_cents, 0)

  return (
    <section className="payments">
      <div className="kpis">
        <div className="kpi">
          <span>Cobrado hoy por Pago Móvil</span>
          <strong>{bs(totalToday)}</strong>
          <small>
            {today.length} {today.length === 1 ? 'pago' : 'pagos'} conciliados
          </small>
        </div>
        <div className={`kpi ${unmatched.length ? 'warn' : ''}`}>
          <span>Pagos sin pedido</span>
          <strong>{unmatched.length}</strong>
          <small>{unmatched.length ? 'El cliente los asocia pegando la referencia' : 'Todo cuadrado'}</small>
        </div>
      </div>

      {unmatched.length > 0 && (
        <>
          <h3>Sin pedido</h3>
          <PaymentTable rows={unmatched} />
        </>
      )}

      <h3>Movimientos de hoy</h3>
      {today.length === 0 ? <p className="empty">Todavía no hay pagos hoy.</p> : <PaymentTable rows={today} />}
    </section>
  )
}

function PaymentTable({ rows }: { rows: PanelPayment[] }) {
  return (
    <div className="table-wrap" role="region" aria-label="Lista de pagos" tabIndex={0}>
      <table className="data-table">
        <thead>
          <tr>
            <th>Hora</th>
            <th>Monto</th>
            <th>Cédula</th>
            <th>Referencia</th>
            <th>Pedido</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id}>
              <td>{timeFmt.format(new Date(p.received_at))}</td>
              <td className="num">{bs(p.amount_bs_cents)}</td>
              <td>{p.payer_cedula ?? '—'}</td>
              <td className="mono">{p.reference ?? '—'}</td>
              <td>{p.order_number ? `#${p.order_number}` : <span className="pill pill-warn">Sin pedido</span>}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
