import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import { bs, rate, TAG_LABELS, toBsCents, usd } from '../lib/format'
import { useInstall } from '../lib/pwa'
import type { ProductCard } from '../lib/types'
import ProductSheet from './ProductSheet'
import { useStore } from './StoreContext'
import './store-front.css'

export default function StorePage() {
  const { data, cart, prefs, setPrefs, base, slug } = useStore()
  const { store, categories } = data
  const [query, setQuery] = useState('')
  const [openProduct, setOpenProduct] = useState<string | null>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const mode = prefs.mode

  const popular = useMemo(
    () => categories.flatMap((c) => c.products).filter((p) => p.tags.includes('mas_pedido') && p.is_available),
    [categories],
  )

  const filtered = useMemo(() => {
    const q = normalize(query.trim())
    if (!q) return categories
    return categories
      .map((c) => ({
        ...c,
        products: c.products.filter((p) => normalize(`${p.name} ${p.description ?? ''}`).includes(q)),
      }))
      .filter((c) => c.products.length > 0)
  }, [categories, query])

  const minFee = store.zones.length ? Math.min(...store.zones.map((z) => z.fee_usd_cents)) : 0
  const etas = store.zones.map((z) => z.eta_minutes)
  const etaText = etas.length ? `${Math.min(...etas)}–${Math.max(...etas)} min` : null
  const active = useScrollSpy(query ? [] : categories.map((c) => `cat-${c.id}`))

  const goSearch = () => {
    const input = searchRef.current
    if (!input) return
    input.scrollIntoView({ block: 'center', behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
    input.focus({ preventScroll: true })
  }

  return (
    <div className="sf">
      <AnnounceBar
        open={store.is_open}
        closedMessage={store.closed_message}
        nextOpenAt={store.next_open_at}
        freeFrom={store.delivery_enabled ? store.free_delivery_from_usd_cents : null}
      />

      <header className="sf-header">
        <div className="sf-header-in">
          <span className="sf-header-logo" aria-hidden="true">
            {store.logo_url ? <img src={store.logo_url} alt="" /> : store.name.charAt(0)}
          </span>
          <span className="sf-header-name">{store.name}</span>
          <button className="sf-icon-btn" onClick={goSearch} aria-label="Buscar en el menú">
            <SearchIcon />
          </button>
          <Link
            className="sf-icon-btn sf-cart-btn"
            to={`${base}/carrito`}
            aria-label={cart.count ? `Ver carrito, ${cart.count} productos` : 'Ver carrito'}
          >
            <BagIcon />
            {cart.count > 0 && (
              <span key={cart.count} className="sf-cart-count" aria-hidden="true">
                {cart.count}
              </span>
            )}
          </Link>
        </div>
      </header>

      <section
        className={`sf-hero ${store.cover_url ? 'has-cover' : ''}`}
        style={store.cover_url ? ({ '--cover': `url("${store.cover_url}")` } as CSSProperties) : undefined}
      >
        <div className="sf-hero-in">
          <div className="sf-hero-text">
            {(store.cuisine || store.city) && (
              <p className="sf-eyebrow">{[store.cuisine, store.city].filter(Boolean).join(' · ')}</p>
            )}
            <h1>{store.name}</h1>
            {store.tagline && <p className="sf-tagline">{store.tagline}</p>}
            <div className="sf-hero-meta">
              <span className={`sf-pill ${store.is_open ? 'open' : 'closed'}`}>
                <i aria-hidden="true" />
                {store.is_open ? 'Abierto' : 'Cerrado'}
              </span>
              {etaText && store.delivery_enabled && <span className="sf-pill">{etaText}</span>}
              {store.delivery_enabled && store.zones.length > 0 && (
                <span className="sf-pill">Delivery desde {usd(minFee)}</span>
              )}
              {store.pickup_enabled && <span className="sf-pill sf-pill-minor">Pick-up</span>}
              <span className="sf-pill sf-pill-minor" title={`Tasa BCV del ${data.rate.day}`}>
                BCV {rate(data.rate.value)}
              </span>
            </div>
          </div>
          <div className="sf-hero-badge" aria-hidden="true">
            {store.logo_url ? <img src={store.logo_url} alt="" /> : <span>{store.name.charAt(0)}</span>}
          </div>
        </div>
      </section>

      <main className="sf-main">
        {!store.is_open && (
          <div className="notice notice-closed" role="status">
            <strong>Estamos cerrados.</strong> {store.closed_message}
            {store.scheduling_enabled && ' Puedes programar tu pedido.'}
          </div>
        )}

        <InstallCard slug={slug} name={store.name} />

        <div className="sf-tools">
          {store.delivery_enabled && store.pickup_enabled && (
            <div className="sf-mode">
              <div className="segmented" role="group" aria-label="Tipo de entrega">
                {(['delivery', 'pickup'] as const).map((m) => (
                  <button
                    key={m}
                    aria-pressed={mode === m}
                    className={mode === m ? 'active' : ''}
                    onClick={() => setPrefs((p) => ({ ...p, mode: m }))}
                  >
                    {m === 'delivery' ? 'Delivery' : 'Pick-up'}
                  </button>
                ))}
              </div>
            </div>
          )}
          <p className="sf-fulfillment">
            {mode === 'delivery'
              ? etaText
                ? `Delivery desde ${usd(minFee)} · ${etaText}`
                : 'Delivery a coordinar con el local'
              : `Retira en ${store.address ?? 'el local'} · listo en ${store.prep_minutes} min`}
            {mode === 'delivery' && store.free_delivery_from_usd_cents != null && (
              <> · gratis desde {usd(store.free_delivery_from_usd_cents)}</>
            )}
          </p>
          <label className="search sf-search">
            <SearchIcon className="search-icon" />
            <span className="visually-hidden">Buscar en el menú</span>
            <input
              ref={searchRef}
              type="search"
              placeholder={`Busca en el menú de ${store.name}`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </label>
        </div>

        {!query && <CategoryNav categories={categories} active={active} />}

        {!query && popular.length > 0 && (
          <section className="sf-section" aria-labelledby="popular-title">
            <div className="sf-section-head">
              <h2 id="popular-title">Lo más pedido</h2>
              <span className="sf-section-count">Los favoritos de la casa</span>
            </div>
            <ol className="sf-rail">
              {popular.map((p, i) => (
                <li key={p.id}>
                  <ProductTile product={p} rank={i + 1} onOpen={() => setOpenProduct(p.id)} />
                </li>
              ))}
            </ol>
          </section>
        )}

        {filtered.length === 0 && <p className="empty">No encontramos «{query}» en el menú.</p>}

        {filtered.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} className="sf-section sf-category" aria-labelledby={`h-${c.id}`}>
            <div className="sf-section-head">
              <h2 id={`h-${c.id}`}>{c.name}</h2>
              <span className="sf-section-count">
                {c.products.length} {c.products.length === 1 ? 'opción' : 'opciones'}
              </span>
            </div>
            <ul className="sf-grid">
              {c.products.map((p) => (
                <li key={p.id}>
                  <ProductTile product={p} onOpen={() => setOpenProduct(p.id)} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>

      <StoreFooter />

      {store.whatsapp && (
        <a
          className={`wa-fab ${cart.count > 0 ? 'raised' : ''}`}
          href={`https://wa.me/${store.whatsapp}?text=${encodeURIComponent(`Hola ${store.name}, tengo una pregunta.`)}`}
          target="_blank"
          rel="noreferrer"
          aria-label="Escribir por WhatsApp"
        >
          <WhatsAppIcon />
        </a>
      )}

      {cart.count > 0 && (
        <Link className="cart-bar" to={`${base}/carrito`}>
          <span>
            Ver carrito · {cart.count} {cart.count === 1 ? 'producto' : 'productos'}
          </span>
          <span className="cart-bar-total">
            {usd(cart.totalUsdCents)} <small>{bs(toBsCents(cart.totalUsdCents, data.rate.value))}</small>
          </span>
        </Link>
      )}

      {openProduct && (
        <ProductSheet
          slug={store.slug}
          productId={openProduct}
          rateValue={data.rate.value}
          onClose={() => setOpenProduct(null)}
          onAdd={(line) => {
            cart.add(line)
            setOpenProduct(null)
          }}
        />
      )}
    </div>
  )
}

/** Tarjeta de un plato: foto grande, nombre, precio en $ y Bs, y el botón «+». */
function ProductTile({ product: p, rank, onOpen }: { product: ProductCard; rank?: number; onOpen: () => void }) {
  const tag = p.tags.find((t) => TAG_LABELS[t])
  return (
    <button
      className="sf-card"
      onClick={onOpen}
      disabled={!p.is_available}
      aria-label={`${p.name}, ${usd(p.price_usd_cents)}${p.is_available ? '' : ', agotado'}`}
    >
      <span className="sf-card-media">
        <ProductThumb product={p} />
        {rank != null && <span className="sf-rank">{rank}</span>}
        {!p.is_available ? (
          <span className="sf-badge sf-badge-out">Agotado</span>
        ) : (
          tag && rank == null && <span className={`sf-badge tag-${tag}`}>{TAG_LABELS[tag]}</span>
        )}
      </span>
      <span className="sf-card-body">
        <span className="sf-card-name">{p.name}</span>
        {p.description && <span className="sf-card-desc">{p.description}</span>}
        <span className="sf-card-foot">
          <span className="sf-price">
            <b>{usd(p.price_usd_cents)}</b>
            <small>{bs(p.price_bs_cents)}</small>
          </span>
          {p.is_available && (
            <span className="sf-add" aria-hidden="true">
              <PlusIcon />
            </span>
          )}
        </span>
      </span>
    </button>
  )
}

/** Barra fina sobre la cabecera: si está abierto y la promesa de delivery gratis. */
function AnnounceBar({
  open,
  closedMessage,
  nextOpenAt,
  freeFrom,
}: {
  open: boolean
  closedMessage: string | null
  nextOpenAt: string | null
  freeFrom: number | null
}) {
  let text: string
  if (open) {
    text = freeFrom != null ? `Abierto ahora · Delivery gratis desde ${usd(freeFrom)}` : 'Abierto ahora · Pide en línea'
  } else {
    const when = nextOpenAt ? formatOpening(nextOpenAt) : null
    text = when ? `Cerrado · Abrimos ${when}` : (closedMessage ?? 'Cerrado por ahora')
  }
  return (
    <div className={`sf-announce ${open ? 'open' : 'closed'}`}>
      <ClockIcon />
      <span>{text}</span>
    </div>
  )
}

/** Categorías fijas bajo la cabecera; la que se está viendo queda marcada. */
function CategoryNav({ categories, active }: { categories: { id: string; name: string }[]; active: string | null }) {
  const navRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const nav = navRef.current
    const chip = active ? nav?.querySelector<HTMLElement>(`[data-id="${active}"]`) : null
    if (!nav || !chip) return
    const left = chip.offsetLeft - nav.clientWidth / 2 + chip.offsetWidth / 2
    nav.scrollTo({ left, behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
  }, [active])

  return (
    <nav className="sf-cats" aria-label="Categorías" ref={navRef}>
      {categories.map((c) => {
        const id = `cat-${c.id}`
        return (
          <a
            key={c.id}
            href={`#${id}`}
            data-id={id}
            className={`sf-cat ${active === id ? 'active' : ''}`}
            aria-current={active === id ? 'true' : undefined}
            onClick={(e) => {
              e.preventDefault()
              document.getElementById(id)?.scrollIntoView({ behavior: prefersReducedMotion() ? 'auto' : 'smooth' })
              history.replaceState(null, '', `#${id}`)
            }}
          >
            {c.name}
          </a>
        )
      })}
    </nav>
  )
}

function StoreFooter() {
  const { data } = useStore()
  const { store } = data
  const place = [store.address, store.city].filter(Boolean).join(', ')
  const services = [
    store.delivery_enabled && 'Delivery',
    store.pickup_enabled && 'Pick-up',
    store.scheduling_enabled && 'Pedidos programados',
  ].filter(Boolean)
  return (
    <footer className="sf-footer">
      <div className="sf-footer-in">
        <div className="sf-footer-brand">
          <span className="sf-header-logo" aria-hidden="true">
            {store.logo_url ? <img src={store.logo_url} alt="" /> : store.name.charAt(0)}
          </span>
          <div>
            <strong>{store.name}</strong>
            {store.tagline && <p>{store.tagline}</p>}
          </div>
        </div>

        <div className="sf-footer-col">
          <h2>El local</h2>
          {place && <p>{place}</p>}
          <p>
            <span className={`sf-dot ${store.is_open ? 'open' : ''}`} aria-hidden="true" />
            {store.is_open ? 'Abierto ahora' : 'Cerrado ahora'}
          </p>
          {services.length > 0 && <p>{services.join(' · ')}</p>}
        </div>

        {store.whatsapp && (
          <div className="sf-footer-col">
            <h2>Contacto</h2>
            <a href={`https://wa.me/${store.whatsapp}`} target="_blank" rel="noreferrer" className="sf-footer-link">
              <WhatsAppIcon size={18} /> Escríbenos por WhatsApp
            </a>
          </div>
        )}

        <div className="sf-footer-col">
          <h2>Pagos</h2>
          <div className="sf-pay-chips">
            {store.online_payment ? <span>Pago Móvil al instante</span> : <span>Pago al confirmar por WhatsApp</span>}
            <span>Precios en $ y Bs</span>
          </div>
          <p className="sf-footer-note">
            Tasa BCV del {data.rate.day}: Bs. {rate(data.rate.value)} por dólar.
          </p>
        </div>
      </div>
      <p className="sf-footer-made">
        Tienda hecha con <strong>CuadreFly</strong>
      </p>
    </footer>
  )
}

/** La sección que ocupa la parte alta de la pantalla, para marcar su categoría. */
function useScrollSpy(ids: string[]): string | null {
  const [active, setActive] = useState<string | null>(null)
  const key = ids.join(',')
  useEffect(() => {
    if (!key) return
    const list = key.split(',')
    const visible = new Map<string, boolean>()
    const io = new IntersectionObserver(
      (entries) => {
        for (const e of entries) visible.set(e.target.id, e.isIntersecting)
        const first = list.find((id) => visible.get(id))
        if (first) setActive(first)
      },
      { rootMargin: '-140px 0px -55% 0px' },
    )
    for (const id of list) {
      const el = document.getElementById(id)
      if (el) io.observe(el)
    }
    return () => io.disconnect()
  }, [key])
  return key ? active : null
}

function formatOpening(iso: string): string | null {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const tz = 'America/Caracas'
  const time = d.toLocaleTimeString('es-VE', { hour: 'numeric', minute: '2-digit', timeZone: tz })
  const today = new Date().toLocaleDateString('en-CA', { timeZone: tz })
  if (d.toLocaleDateString('en-CA', { timeZone: tz }) === today) return `hoy a las ${time}`
  return `el ${d.toLocaleDateString('es-VE', { weekday: 'long', timeZone: tz })} a las ${time}`
}

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

export function ProductThumb({ product }: { product: Pick<ProductCard, 'name' | 'image_url'> }) {
  if (product.image_url) return <img className="thumb" src={product.image_url} alt="" loading="lazy" />
  return (
    <span className="thumb thumb-placeholder" aria-hidden="true">
      <span>{product.name.charAt(0)}</span>
    </span>
  )
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="m20 20-4.2-4.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    </svg>
  )
}

function BagIcon() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="22"
      height="22"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinejoin="round"
    >
      <path d="M5 8h14l-1.2 11.1a2 2 0 0 1-2 1.9H8.2a2 2 0 0 1-2-1.9Z" />
      <path d="M9 8V6.5a3 3 0 0 1 6 0V8" strokeLinecap="round" />
    </svg>
  )
}

function PlusIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" />
    </svg>
  )
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" strokeLinecap="round" />
    </svg>
  )
}

export function WhatsAppIcon({ size = 26 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.6-.3Z" />
    </svg>
  )
}

/** Invita a instalar la tienda en la pantalla de inicio. Se oculta al instalarla o al cerrarla. */
function InstallCard({ slug, name }: { slug: string; name: string }) {
  const install = useInstall(slug)
  if (install.kind === 'hidden') return null
  return (
    <section className="install-card" aria-labelledby="install-title">
      <img src={`/api/public/stores/${encodeURIComponent(slug)}/icon-192.png`} alt="" width={48} height={48} />
      <div className="install-text">
        <h2 id="install-title">Ten {name} a un toque</h2>
        {install.kind === 'prompt' ? (
          <p>Instálala en tu teléfono: abre como una app y ves el menú aunque no tengas señal.</p>
        ) : (
          <p>
            En Safari toca <ShareIcon /> <strong>Compartir</strong> y luego <strong>Agregar a inicio</strong>.
          </p>
        )}
        <div className="install-actions">
          {install.kind === 'prompt' && (
            <button className="btn btn-brand" onClick={() => void install.install()}>
              Instalar
            </button>
          )}
          <button className="link-btn" onClick={install.dismiss}>
            {install.kind === 'prompt' ? 'Ahora no' : 'Entendido'}
          </button>
        </div>
      </div>
    </section>
  )
}

function ShareIcon() {
  return (
    <svg className="share-icon" viewBox="0 0 24 24" width="18" height="18" aria-label="Compartir" role="img">
      <path
        d="M12 3v12M7.5 7.5 12 3l4.5 4.5M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}
