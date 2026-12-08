import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { bs, rate, usd } from '../lib/format'
import { useLiveEvents } from './useLiveEvents'

export type CashSummary = {
  day: string
  rate: string | null
  orders: number
  sales_usd_cents: number
  sales_bs_cents: number
  average_usd_cents: number
  discounts_usd_cents: number
  delivery_fees_usd_cents: number
  delivery_orders: number
  pickup_orders: number
  delivered_orders: number
  cancelled_orders: number
  cancelled_usd_cents: number
  pending_payment_orders: number
  unmatched_payments: number
  unmatched_bs_cents: number
  by_method: {
    method: string
    label: string
    orders: number
    usd_cents: number
    bs_cents: number
    confirmed_bs_cents: number
  }[]
  by_hour: { hour: number; orders: number; usd_cents: number }[]
  top_products: { name: string; quantity: number; usd_cents: number }[]
}

const dayFmt = new Intl.DateTimeFormat('es-VE', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })

export function todayCaracas(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Caracas' }).format(new Date())
}

function shiftDay(day: string, delta: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}

function hourLabel(h: number): string {
  const suffix = h < 12 ? 'a. m.' : 'p. m.'
  return `${h % 12 === 0 ? 12 : h % 12} ${suffix}`
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Cierre de caja del día: ventas en $ y Bs, cobros por método, horas y platos más pedidos. */
export default function CashPanel({ slug }: { slug: string }) {
  const today = todayCaracas()
  const [day, setDay] = useState(today)
  const [data, setData] = useState<CashSummary | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(() => {
    api<CashSummary>(`/api/panel/${encodeURIComponent(slug)}/summary?day=${day}`, { auth: true })
      .then((s) => {
        setData(s)
        setError(null)
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar la caja.'))
  }, [slug, day])

  useEffect(() => {
    load()
  }, [load])

  useLiveEvents(slug, (e) => {
    if (day === today && (e.type.startsWith('order.') || e.type === 'payment.unmatched')) load()
  })

  const title = day === today ? 'Hoy' : day === shiftDay(today, -1) ? 'Ayer' : dayFmt.format(new Date(`${day}T00:00:00Z`))

  return (
    <section className="cash">
      <div className="cash-day">
        <button className="btn btn-ghost" onClick={() => setDay(shiftDay(day, -1))} aria-label="Día anterior">
          ‹
        </button>
        <div>
          <h2>{title}</h2>
          {data?.rate && <small>Tasa BCV {rate(data.rate)}</small>}
        </div>
        <button
          className="btn btn-ghost"
          onClick={() => setDay(shiftDay(day, 1))}
          disabled={day >= today}
          aria-label="Día siguiente"
        >
          ›
        </button>
      </div>

      {error && <p className="notice notice-closed">{error}</p>}
      {!data && !error && <div className="skeleton-row tall" aria-busy="true" />}
      {data && data.day === day && <Summary s={data} />}
    </section>
  )
}

function Summary({ s }: { s: CashSummary }) {
  // Horas seguidas desde la primera hasta la última venta: una hora sin ventas también cuenta.
  const hours: CashSummary['by_hour'] = []
  if (s.by_hour.length) {
    const byHour = new Map(s.by_hour.map((b) => [b.hour, b]))
    for (let h = s.by_hour[0].hour; h <= s.by_hour[s.by_hour.length - 1].hour; h++) {
      hours.push(byHour.get(h) ?? { hour: h, orders: 0, usd_cents: 0 })
    }
  }
  const peak = Math.max(1, ...hours.map((b) => b.usd_cents))
  const peakHour = hours.find((b) => b.usd_cents === peak)

  return (
    <>
      <div className="kpis">
        <div className="kpi kpi-hero">
          <span>Ventas</span>
          <strong>{usd(s.sales_usd_cents)}</strong>
          <small>{bs(s.sales_bs_cents)} a la tasa de cada pedido</small>
        </div>
        <div className="kpi">
          <span>Pedidos</span>
          <strong>{s.orders}</strong>
          <small>
            Ticket promedio {usd(s.average_usd_cents)} · {s.delivery_orders} delivery · {s.pickup_orders} pick-up
          </small>
        </div>
        <div className={`kpi ${s.pending_payment_orders || s.unmatched_payments ? 'warn' : ''}`}>
          <span>Por cuadrar</span>
          <strong>{s.pending_payment_orders + s.unmatched_payments}</strong>
          <small>
            {plural(s.pending_payment_orders, 'pedido espera', 'pedidos esperan')} su pago ·{' '}
            {plural(s.unmatched_payments, 'pago', 'pagos')} sin pedido
            {s.unmatched_payments > 0 && ` (${bs(s.unmatched_bs_cents)})`}
          </small>
        </div>
      </div>

      {s.orders === 0 ? (
        <p className="empty">No hubo ventas este día.</p>
      ) : (
        <div className="cash-grid">
          <div>
            <h3>Cobros por método</h3>
            <div className="table-wrap" role="region" aria-label="Cobros por método" tabIndex={0}>
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Método</th>
                    <th className="num">Pedidos</th>
                    <th className="num">$</th>
                    <th className="num">Bs</th>
                    <th>Confirmación</th>
                  </tr>
                </thead>
                <tbody>
                  {s.by_method.map((m) => (
                    <tr key={m.method}>
                      <td>{m.label}</td>
                      <td className="num">{m.orders}</td>
                      <td className="num">{usd(m.usd_cents)}</td>
                      <td className="num">{bs(m.bs_cents)}</td>
                      <td>
                        {m.confirmed_bs_cents === m.bs_cents ? (
                          <span className="pill pill-paid">Conciliado por R4</span>
                        ) : m.confirmed_bs_cents > 0 ? (
                          <span className="pill">R4: {bs(m.confirmed_bs_cents)}</span>
                        ) : (
                          <span className="pill">Verificar en caja</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr>
                    <th>Total</th>
                    <th className="num">{s.orders}</th>
                    <th className="num">{usd(s.sales_usd_cents)}</th>
                    <th className="num">{bs(s.sales_bs_cents)}</th>
                    <th />
                  </tr>
                </tfoot>
              </table>
            </div>
            <ul className="cash-notes">
              {s.discounts_usd_cents > 0 && <li>Descuentos por cupón: {usd(s.discounts_usd_cents)}</li>}
              {s.delivery_fees_usd_cents > 0 && <li>Cobrado por delivery: {usd(s.delivery_fees_usd_cents)}</li>}
              <li>Entregados: {s.delivered_orders} de {s.orders}</li>
              {s.cancelled_orders > 0 && (
                <li>
                  {plural(s.cancelled_orders, 'cancelado', 'cancelados')} ({usd(s.cancelled_usd_cents)}), fuera de la venta
                </li>
              )}
            </ul>
          </div>

          <div>
            <h3>Ventas por hora</h3>
            <div className="hour-chart" role="img" aria-label="Ventas en dólares por hora del día" tabIndex={0}>
              {hours.map((b) => (
                <div
                  key={b.hour}
                  className="hour-bar"
                  title={`${hourLabel(b.hour)}: ${usd(b.usd_cents)} · ${plural(b.orders, 'pedido', 'pedidos')}`}
                >
                  <span className="hour-value">{b === peakHour ? usd(b.usd_cents) : ''}</span>
                  <span
                    className="hour-fill"
                    style={{ height: b.usd_cents ? `${Math.max(4, (b.usd_cents / peak) * 100)}%` : 0 }}
                  />
                  <span className="hour-label">{hourLabel(b.hour)}</span>
                </div>
              ))}
            </div>

            <h3>Lo más pedido</h3>
            <ol className="top-list">
              {s.top_products.map((p) => (
                <li key={p.name}>
                  <span>{p.name}</span>
                  <span className="num">
                    {p.quantity} · {usd(p.usd_cents)}
                  </span>
                </li>
              ))}
            </ol>
          </div>
        </div>
      )}
    </>
  )
}
