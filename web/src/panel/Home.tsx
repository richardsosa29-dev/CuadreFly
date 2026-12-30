import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../lib/api'
import { bs, onColor, rate, usd } from '../lib/format'
import type { Storefront } from '../lib/types'
import { todayCaracas, type CashSummary } from './CashPanel'
import { IconArrow, IconCash, IconCheck, IconDelivery, IconExternal, IconImage, IconOrders, IconPayments, IconSparkle, IconStore } from './icons'
import { includes, Upgrade, type Feature, type PlanInfo } from './plan'

function greeting() {
  const h = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: 'America/Caracas' }).format(new Date()))
  return h < 12 ? 'Buenos días' : h < 19 ? 'Buenas tardes' : 'Buenas noches'
}

type Step = { done: boolean; title: string; text: string; to: string; cta: string; icon: ReactNode }

/** Inicio del panel: cómo va el día y qué falta para que la tienda luzca y venda. */
export default function Home({ slug, firstName, plan }: { slug: string; firstName: string; plan: PlanInfo | null }) {
  const [store, setStore] = useState<Storefront | null>(null)
  const [today, setToday] = useState<CashSummary | null>(null)

  useEffect(() => {
    const s = encodeURIComponent(slug)
    api<Storefront>(`/api/public/stores/${s}`).then(setStore).catch(() => {})
  }, [slug])

  useEffect(() => {
    const s = encodeURIComponent(slug)
    if (!plan || !includes(plan, 'cash')) return
    api<CashSummary>(`/api/panel/${s}/summary?day=${todayCaracas()}`, { auth: true }).then(setToday).catch(() => {})
  }, [slug, plan])

  const info = store?.store
  const products = store?.categories.flatMap((c) => c.products) ?? []
  const withPhoto = products.filter((p) => p.image_url).length
  const storeUrl = `/t/${slug}`

  const allSteps: (Step & { feature?: Feature })[] = info
    ? [
        {
          done: Boolean(info.logo_url),
          title: 'Ponle tu logo y tus colores',
          text: 'Es lo primero que ve tu cliente y el ícono con el que instala tu tienda.',
          to: 'mi-tienda',
          cta: 'Personalizar',
          icon: <IconStore />,
        },
        {
          done: products.length > 0 && withPhoto >= Math.ceil(products.length / 2),
          title: 'Sube fotos de tus platos',
          text: products.length
            ? `${withPhoto} de ${products.length} platos tienen foto. Con foto se venden más.`
            : 'Agrega tus platos con foto, precio y opciones.',
          to: 'menu',
          cta: 'Ir al menú',
          icon: <IconImage />,
        },
        {
          done: info.zones.length > 0 || Boolean(info.gps) || !info.delivery_enabled,
          title: includes(plan, 'zones') ? 'Define tus zonas de delivery' : 'Pon tu tarifa de delivery',
          text: includes(plan, 'zones') ? 'Cada zona con su tarifa y su tiempo de entrega.' : 'Cuánto cobras por llevar el pedido y cuánto tardas.',
          to: 'entrega',
          cta: 'Configurar',
          icon: <IconDelivery />,
        },
        {
          done: info.online_payment,
          title: 'Cobra con Pago Móvil automático',
          text: 'Conecta R4 y cada pago se confirma solo, sin revisar capturas.',
          to: 'pagos',
          cta: 'Ver pagos',
          icon: <IconPayments />,
          feature: 'online_payment',
        },
      ]
    : []
  // Lo que el plan no trae no cuenta como paso pendiente.
  const steps = allSteps.filter((s) => !s.feature || includes(plan, s.feature))
  const doneCount = steps.filter((s) => s.done).length

  return (
    <div className="home">
      <section className="home-hero">
        <div className="home-hero-text">
          <p className="eyebrow">
            <IconSparkle size={16} /> {greeting()}, {firstName}
          </p>
          <h1>{info ? info.name : 'Tu tienda'}</h1>
          <div className="home-hero-chips">
            {info && (
              <span className={`status-chip ${info.is_open ? 'open' : 'closed'}`}>
                <i aria-hidden="true" />
                {info.is_open ? 'Abierta ahora' : 'Cerrada'}
              </span>
            )}
            {store && <span className="glass-chip">BCV {rate(store.rate.value)}</span>}
            {info && <span className="glass-chip">{products.length} platos en el menú</span>}
          </div>
        </div>
        <div className="home-hero-actions">
          <a className="btn btn-light" href={storeUrl} target="_blank" rel="noreferrer">
            <IconExternal size={18} /> Ver mi tienda
          </a>
          <Link className="btn btn-glass" to="menu">
            Editar menú
          </Link>
        </div>
        {info && <PhonePeek store={store!} />}
      </section>

      {includes(plan, 'cash') && (
        <section className="kpi-row" aria-label="Hoy">
          <Kpi
            accent
            icon={<IconCash />}
            label="Ventas de hoy"
            value={today ? usd(today.sales_usd_cents) : '—'}
            hint={today ? bs(today.sales_bs_cents) : 'Cargando…'}
          />
          <Kpi icon={<IconOrders />} label="Pedidos" value={today ? String(today.orders) : '—'} hint={today ? `${today.delivery_orders} delivery · ${today.pickup_orders} pick-up` : ''} />
          <Kpi icon={<IconSparkle />} label="Ticket promedio" value={today ? usd(today.average_usd_cents) : '—'} hint="por pedido" />
          <Kpi
            warn={Boolean(today && (today.unmatched_payments || today.pending_payment_orders))}
            icon={<IconPayments />}
            label="Por revisar"
            value={today ? String(today.unmatched_payments + today.pending_payment_orders) : '—'}
            hint={today ? `${today.pending_payment_orders} esperan pago · ${today.unmatched_payments} pagos sueltos` : ''}
          />
        </section>
      )}

      <div className="home-grid">
        {steps.length > 0 && (
          <section className="card setup" aria-labelledby="setup-title">
            <header className="setup-head">
              <div>
                <h2 id="setup-title">Pon tu tienda a punto</h2>
                <p>
                  {doneCount === steps.length ? '¡Todo listo! Tu tienda está completa.' : `${doneCount} de ${steps.length} pasos listos`}
                </p>
              </div>
              <Ring value={doneCount / steps.length} />
            </header>
            <ol className="setup-steps">
              {steps.map((s) => (
                <li key={s.title} className={s.done ? 'done' : ''}>
                  <span className="step-icon">{s.done ? <IconCheck /> : s.icon}</span>
                  <div>
                    <strong>{s.title}</strong>
                    <p>{s.text}</p>
                  </div>
                  {!s.done && (
                    <Link className="step-cta" to={s.to}>
                      {s.cta} <IconArrow size={16} />
                    </Link>
                  )}
                </li>
              ))}
            </ol>
          </section>
        )}

        {includes(plan, 'cash') && (
          <section className="card top-today" aria-labelledby="top-title">
            <h2 id="top-title">Lo más pedido hoy</h2>
            {today && today.top_products.length > 0 ? (
              <ol className="top-list">
                {today.top_products.slice(0, 5).map((p, i) => {
                  const max = today.top_products[0].quantity || 1
                  return (
                    <li key={p.name}>
                      <span className="top-rank">{i + 1}</span>
                      <div className="top-body">
                        <div className="top-line">
                          <strong>{p.name}</strong>
                          <span>{p.quantity}</span>
                        </div>
                        <div className="top-bar">
                          <span style={{ '--w': p.quantity / max } as CSSProperties} />
                        </div>
                      </div>
                    </li>
                  )
                })}
              </ol>
            ) : (
              <div className="empty-soft">
                <IconOrders size={28} />
                <p>Cuando entren pedidos hoy, aquí verás los platos que más salen.</p>
                <Link className="step-cta" to="pedidos">
                  Ver pedidos <IconArrow size={16} />
                </Link>
              </div>
            )}
          </section>
        )}

        {!includes(plan, 'cash') && (
          <Upgrade
            title="Mira cómo va tu día con el plan Crece"
            text="Ventas de hoy, platos más pedidos y caja por método de pago. También confirma el Pago Móvil solo y te deja cobrar el delivery por zonas."
            storeName={info?.name ?? slug}
          />
        )}
      </div>
    </div>
  )
}

function Kpi(props: { icon: ReactNode; label: string; value: string; hint: string; accent?: boolean; warn?: boolean }) {
  return (
    <div className={`kpi-card${props.accent ? ' accent' : ''}${props.warn ? ' warn' : ''}`}>
      <span className="kpi-icon">{props.icon}</span>
      <span className="kpi-label">{props.label}</span>
      <strong className="kpi-value">{props.value}</strong>
      <small className="kpi-hint">{props.hint}</small>
    </div>
  )
}

function Ring({ value }: { value: number }) {
  const r = 22
  const c = 2 * Math.PI * r
  return (
    <svg className="ring" width="56" height="56" viewBox="0 0 56 56" role="img" aria-label={`${Math.round(value * 100)} % listo`}>
      <circle cx="28" cy="28" r={r} fill="none" stroke="var(--line)" strokeWidth="6" />
      <circle
        cx="28"
        cy="28"
        r={r}
        fill="none"
        stroke="var(--accent)"
        strokeWidth="6"
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - value)}
        transform="rotate(-90 28 28)"
      />
      <text x="28" y="32.5" textAnchor="middle" fontSize="13" fontWeight="700" fill="currentColor">
        {Math.round(value * 100)}%
      </text>
    </svg>
  )
}

/** Un teléfono que asoma con la tienda real: el dueño ve lo que ve su cliente. */
function PhonePeek({ store }: { store: Storefront }) {
  const s = store.store
  const items = store.categories.flatMap((c) => c.products).slice(0, 3)
  const style = { '--brand': s.brand_color, '--on-brand': onColor(s.brand_color) } as CSSProperties
  return (
    <div className="phone-peek" style={style} aria-hidden="true">
      <div className="pp-hero" style={s.cover_url ? { backgroundImage: `url(${s.cover_url})` } : undefined}>
        <span className="pp-logo">{s.logo_url ? <img src={s.logo_url} alt="" /> : s.name.charAt(0)}</span>
      </div>
      <div className="pp-body">
        <b>{s.name}</b>
        {items.map((p) => (
          <div key={p.id} className="pp-item">
            <span>
              {p.name}
              <small>{usd(p.price_usd_cents)}</small>
            </span>
            <i style={p.image_url ? { backgroundImage: `url(${p.image_url})` } : undefined}>{p.image_url ? '' : p.name.charAt(0)}</i>
          </div>
        ))}
        <div className="pp-cart">Ver carrito</div>
      </div>
    </div>
  )
}
