import { useCallback, useEffect, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { api, ApiError } from '../lib/api'
import { bs, usd } from '../lib/format'
import type { DriverPosition, OrderMap } from '../lib/geo'
import RideMap from '../lib/RideMap'
import { PageHeader } from './CartPage'
import { WhatsAppIcon } from './StorePage'
import { useStore } from './StoreContext'
import { useOrderLive } from './useOrderLive'
import type { QuoteLine } from './useQuote'

export type PaymentInfo = {
  status: 'pending' | 'confirmed'
  amount_bs_cents: number
  rate: string
  locked_until: string | null
  expired: boolean
  bank_label: string
  commerce_phone: string
  rif: string | null
  payer_cedula: string | null
  reference: string | null
}

export type OrderView = {
  id: string
  number: number
  status: string
  channel: string
  fulfillment: 'delivery' | 'pickup'
  created_at: string
  when_label: string
  lines: QuoteLine[]
  subtotal_usd_cents: number
  discount_usd_cents: number
  coupon_code: string | null
  delivery_fee_usd_cents: number
  total_usd_cents: number
  total_bs_cents: number
  zone_name: string | null
  address: string | null
  customer_name: string
  payment_label: string
  whatsapp_url: string | null
  payment: PaymentInfo | null
  delivery_stage: string | null
  delivery_pin: string | null
  map: OrderMap | null
}

const POLL_MS = 15_000

function steps(fulfillment: 'delivery' | 'pickup') {
  return fulfillment === 'delivery'
    ? [
        ['new', 'Recibido'],
        ['preparing', 'En preparación'],
        ['on_the_way', 'En camino'],
        ['delivered', 'Entregado'],
      ]
    : [
        ['new', 'Recibido'],
        ['preparing', 'En preparación'],
        ['ready', 'Listo para retirar'],
        ['delivered', 'Retirado'],
      ]
}

// «ready» en un delivery cuenta como paso previo a «en camino».
const RANK: Record<string, number> = { pending_payment: 0, new: 0, preparing: 1, ready: 2, on_the_way: 2, delivered: 3 }

export default function TrackingPage() {
  const { orderId = '' } = useParams()
  const { slug, base, data } = useStore()
  const location = useLocation()
  const justPlaced = Boolean((location.state as { justPlaced?: boolean } | null)?.justPlaced)
  const [order, setOrder] = useState<OrderView | null>(null)
  const [error, setError] = useState<ApiError | null>(null)

  const load = useCallback(() => {
    api<OrderView>(`/api/public/stores/${encodeURIComponent(slug)}/orders/${encodeURIComponent(orderId)}`)
      .then((o) => {
        setOrder(o)
        setError(null)
      })
      .catch((e) => setError(e instanceof ApiError ? e : new ApiError(0, 'No pudimos cargar tu pedido.')))
  }, [slug, orderId])

  useEffect(() => {
    load()
    const timer = window.setInterval(load, POLL_MS)
    return () => window.clearInterval(timer)
  }, [load])

  // Entre una consulta y otra, la moto llega por el canal en vivo del pedido.
  const open = order != null && !['delivered', 'cancelled'].includes(order.status)
  useOrderLive(slug, orderId, open && order.fulfillment === 'delivery', (event) => {
    if (event.type === 'driver.location_updated') {
      setOrder((o) => (o?.map ? { ...o, map: { ...o.map, driver: event.driver as DriverPosition } } : o))
    } else if (event.type.startsWith('order.')) load()
  })

  if (error && !order) {
    return (
      <>
        <PageHeader title="Tu pedido" back={base || '/'} />
        <main className="state-screen">
          <h2>{error.status === 404 ? 'No encontramos ese pedido' : 'No pudimos cargar tu pedido'}</h2>
          <p>{error.message}</p>
        </main>
      </>
    )
  }
  if (!order) {
    return (
      <>
        <PageHeader title="Tu pedido" back={base || '/'} />
        <div className="store-body">
          <div className="skeleton-row tall" aria-busy="true" />
        </div>
      </>
    )
  }

  const cancelled = order.status === 'cancelled'
  // En delivery, «listo» todavía no ha salido: se sigue mostrando en preparación.
  const rank = order.fulfillment === 'delivery' && order.status === 'ready' ? 1 : (RANK[order.status] ?? 0)
  const outside = order.delivery_stage === 'arriving'
  const storePhone = data.store.whatsapp

  return (
    <>
      <PageHeader title={`Pedido #${order.number}`} back={base || '/'} />
      <main className="store-body">
        {justPlaced && order.status === 'new' && order.channel === 'whatsapp' && order.whatsapp_url && (
          <section className="wa-step" aria-labelledby="wa-step-title">
            <h2 id="wa-step-title">Último paso: envíalo por WhatsApp</h2>
            <p>
              Tu pedido ya le llegó a {data.store.name}. Envía el mensaje por WhatsApp para coordinar el pago y la
              entrega.
            </p>
            <a className="btn btn-wa big" href={order.whatsapp_url} target="_blank" rel="noreferrer">
              <WhatsAppIcon size={22} /> Enviar por WhatsApp
            </a>
          </section>
        )}

        {order.status === 'pending_payment' && order.payment && (
          <div className="notice notice-closed" role="status">
            <strong>Falta tu pago.</strong> El pedido pasa a la cocina apenas recibamos tu Pago Móvil.{' '}
            <Link to={`${base}/pago/${order.id}`}>Ir a pagar</Link>
          </div>
        )}
        {order.payment?.status === 'confirmed' && (
          <div className="notice notice-ok" role="status">
            <strong>Pago confirmado.</strong> Ref. {order.payment.reference}
          </div>
        )}

        <section className="card-section track-card">
          {!cancelled && (
            <div className="track-head">
              <small>{order.fulfillment === 'delivery' ? `Delivery a ${order.zone_name}` : 'Pick-up'} · {order.when_label}</small>
              <strong>{outside ? 'Tu pedido está afuera' : steps(order.fulfillment)[rank]?.[1]}</strong>
              <span className="track-bar" aria-hidden="true">
                <span style={{ width: `${((rank + 1) / steps(order.fulfillment).length) * 100}%` }} />
              </span>
            </div>
          )}
          {cancelled ? (
            <p className="notice notice-closed">Este pedido fue cancelado. Escribe al restaurante si tienes dudas.</p>
          ) : (
            <ol className="steps">
              {steps(order.fulfillment).map(([key, label], i) => (
                <li key={key} className={i < rank ? 'done' : i === rank ? 'current' : ''}>
                  <span className="dot" aria-hidden="true" />
                  <span>{label}</span>
                  {i === rank && <span className="visually-hidden">(estado actual)</span>}
                </li>
              ))}
            </ol>
          )}
          {cancelled && (
            <p className="hint">
              {order.fulfillment === 'delivery' ? `Delivery a ${order.zone_name}` : 'Pick-up'} · {order.when_label}
            </p>
          )}
        </section>

        {order.delivery_pin && (
          <section className="card-section track-pin">
            <h2>Tu código de entrega</h2>
            <p>Dáselo al motorizado cuando tengas el pedido en la mano.</p>
            <strong aria-label={order.delivery_pin.split('').join(' ')}>{order.delivery_pin}</strong>
          </section>
        )}

        {order.map && (
          <section className="card-section" aria-label="Mapa de la entrega">
            <RideMap
              map={order.map}
              store={{ name: data.store.name, color: data.store.brand_color, logo: data.store.logo_url }}
              onTheWay={order.status === 'on_the_way'}
              outside={outside}
              forCustomer
            />
          </section>
        )}

        <section className="card-section">
          <h2>Resumen</h2>
          <ul className="summary-lines">
            {order.lines.map((l, i) => (
              <li key={i}>
                <span>
                  {l.quantity} × {l.name}
                  {l.options.length > 0 && <small>{l.options.map((o) => o.name).join(', ')}</small>}
                </span>
                <span>{usd(l.line_total_usd_cents)}</span>
              </li>
            ))}
          </ul>
          <dl className="totals plain">
            {order.discount_usd_cents > 0 && (
              <div>
                <dt>Cupón {order.coupon_code}</dt>
                <dd>−{usd(order.discount_usd_cents)}</dd>
              </div>
            )}
            {order.fulfillment === 'delivery' && (
              <div>
                <dt>Delivery</dt>
                <dd>{order.delivery_fee_usd_cents ? usd(order.delivery_fee_usd_cents) : 'Gratis'}</dd>
              </div>
            )}
            <div className="total-row">
              <dt>Total</dt>
              <dd>
                {usd(order.total_usd_cents)}
                <small>{bs(order.total_bs_cents)}</small>
              </dd>
            </div>
          </dl>
          <p className="hint">Pago: {order.payment_label}</p>
        </section>

        <div className="track-actions">
          {storePhone && (
            <a
              className="btn"
              href={`https://wa.me/${storePhone}?text=${encodeURIComponent(`Hola, escribo por mi pedido #${order.number}.`)}`}
              target="_blank"
              rel="noreferrer"
            >
              <WhatsAppIcon size={18} /> Escribir al restaurante
            </a>
          )}
          {storePhone && (
            <a className="btn" href={`tel:+${storePhone}`}>
              Llamar
            </a>
          )}
          <Link className="btn btn-ghost" to={base || '/'}>
            Volver al menú
          </Link>
        </div>
      </main>
    </>
  )
}
