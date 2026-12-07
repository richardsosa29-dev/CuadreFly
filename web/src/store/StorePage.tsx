import { useEffect, useMemo, useState, type CSSProperties } from 'react'
import { useCart } from '../lib/cart'
import { bs, onColor, rate, TAG_LABELS, toBsCents, usd } from '../lib/format'
import type { ProductCard, Storefront } from '../lib/types'
import ProductSheet from './ProductSheet'
import { useStorefront } from './useStorefront'

type Fulfillment = 'delivery' | 'pickup'

export default function StorePage({ slug }: { slug: string }) {
  const { data, error, reload } = useStorefront(slug)

  useEffect(() => {
    if (data) document.title = data.store.name
  }, [data])

  if (error && !data) {
    return (
      <main className="state-screen">
        <h1>{error.status === 404 ? 'No encontramos esta tienda' : 'No pudimos cargar la tienda'}</h1>
        <p>{error.message}</p>
        {error.status !== 404 && (
          <button className="btn" onClick={reload}>
            Reintentar
          </button>
        )}
      </main>
    )
  }
  if (!data) return <StoreSkeleton />
  return <Store data={data} />
}

function Store({ data }: { data: Storefront }) {
  const { store, categories } = data
  const cart = useCart(store.slug)
  const [query, setQuery] = useState('')
  const [openProduct, setOpenProduct] = useState<string | null>(null)
  const [mode, setMode] = useFulfillment(store.slug, store)

  const brandStyle = {
    '--brand': store.brand_color,
    '--on-brand': onColor(store.brand_color),
  } as CSSProperties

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

  return (
    <div className="store" style={brandStyle}>
      <header className="store-hero">
        <div className="store-logo" aria-hidden="true">
          {store.logo_url ? <img src={store.logo_url} alt="" /> : store.name.charAt(0)}
        </div>
        <div className="store-id">
          <h1>{store.name}</h1>
          {store.tagline && <p>{store.tagline}</p>}
        </div>
        <span className="rate-chip" title={`Tasa BCV del ${data.rate.day}`}>
          BCV {rate(data.rate.value)}
        </span>
      </header>

      <main className="store-body">
        {!store.is_open && (
          <div className="notice notice-closed" role="status">
            <strong>Estamos cerrados.</strong> {store.closed_message}
          </div>
        )}

        {store.delivery_enabled && store.pickup_enabled && (
          <div className="segmented" role="tablist" aria-label="Tipo de entrega">
            {(['delivery', 'pickup'] as const).map((m) => (
              <button
                key={m}
                role="tab"
                aria-selected={mode === m}
                className={mode === m ? 'active' : ''}
                onClick={() => setMode(m)}
              >
                {m === 'delivery' ? 'Delivery' : 'Pick-up'}
              </button>
            ))}
          </div>
        )}
        <p className="fulfillment-info">
          {mode === 'delivery'
            ? etas.length
              ? `Delivery desde ${usd(minFee)} · ${Math.min(...etas)}–${Math.max(...etas)} min`
              : 'Delivery a coordinar con el local'
            : `Retira en ${store.address ?? 'el local'} · listo en ${store.prep_minutes} min`}
          {mode === 'delivery' && store.free_delivery_from_usd_cents != null && (
            <> · gratis desde {usd(store.free_delivery_from_usd_cents)}</>
          )}
        </p>

        <label className="search">
          <span className="visually-hidden">Buscar en el menú</span>
          <input
            type="search"
            placeholder={`Busca en el menú de ${store.name}`}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>

        {!query && (
          <nav className="chips" aria-label="Categorías">
            {categories.map((c) => (
              <a key={c.id} href={`#cat-${c.id}`} className="chip">
                {c.name}
              </a>
            ))}
          </nav>
        )}

        {!query && popular.length > 0 && (
          <section aria-labelledby="popular-title">
            <h2 id="popular-title">Lo más pedido</h2>
            <div className="popular-row">
              {popular.map((p) => (
                <button key={p.id} className="popular-card" onClick={() => setOpenProduct(p.id)}>
                  <ProductThumb product={p} />
                  <span className="popular-name">{p.name}</span>
                  <span className="price-usd">{usd(p.price_usd_cents)}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {filtered.length === 0 && (
          <p className="empty">No encontramos «{query}» en el menú.</p>
        )}

        {filtered.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} className="menu-section">
            <h2>{c.name}</h2>
            <ul className="product-list">
              {c.products.map((p) => (
                <li key={p.id}>
                  <button
                    className="product-row"
                    onClick={() => setOpenProduct(p.id)}
                    disabled={!p.is_available}
                    aria-label={`${p.name}, ${usd(p.price_usd_cents)}${p.is_available ? '' : ', agotado'}`}
                  >
                    <div className="product-text">
                      <span className="product-name">{p.name}</span>
                      {p.description && <span className="product-desc">{p.description}</span>}
                      <span className="product-prices">
                        <span className="price-usd">{usd(p.price_usd_cents)}</span>
                        <span className="price-bs">{bs(p.price_bs_cents)}</span>
                      </span>
                      <span className="tags">
                        {!p.is_available && <span className="tag tag-out">Agotado</span>}
                        {p.tags.map((t) => (
                          <span key={t} className={`tag tag-${t}`}>
                            {TAG_LABELS[t] ?? t}
                          </span>
                        ))}
                      </span>
                    </div>
                    <ProductThumb product={p} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>

      <footer className="store-footer">
        Tienda hecha con <strong>CuadreFly</strong>
      </footer>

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
        <div className="cart-bar" role="status">
          <span>
            {cart.count} {cart.count === 1 ? 'producto' : 'productos'}
          </span>
          <span className="cart-bar-total">
            {usd(cart.totalUsdCents)} <small>{bs(toBsCents(cart.totalUsdCents, data.rate.value))}</small>
          </span>
        </div>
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

function ProductThumb({ product }: { product: ProductCard }) {
  if (product.image_url) return <img className="thumb" src={product.image_url} alt="" loading="lazy" />
  return (
    <span className="thumb thumb-placeholder" aria-hidden="true">
      {product.name.charAt(0)}
    </span>
  )
}

function useFulfillment(slug: string, store: Storefront['store']) {
  const key = `cf.mode.${slug}`
  const fallback: Fulfillment = store.delivery_enabled ? 'delivery' : 'pickup'
  const [mode, setMode] = useState<Fulfillment>(() => {
    try {
      const saved = localStorage.getItem(key)
      if (saved === 'delivery' || saved === 'pickup') return saved
    } catch {
      /* sin almacenamiento */
    }
    return fallback
  })
  const set = (m: Fulfillment) => {
    setMode(m)
    try {
      localStorage.setItem(key, m)
    } catch {
      /* sin almacenamiento */
    }
  }
  return [mode, set] as const
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

function StoreSkeleton() {
  return (
    <div className="store skeleton" aria-busy="true" aria-label="Cargando la tienda">
      <div className="store-hero" />
      <div className="store-body">
        {Array.from({ length: 5 }).map((_, i) => (
          <div key={i} className="skeleton-row" />
        ))}
      </div>
    </div>
  )
}

function WhatsAppIcon() {
  return (
    <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.2-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.3.8 3.2.6a2.7 2.7 0 0 0 1.8-1.3 2.2 2.2 0 0 0 .2-1.3c-.1-.1-.3-.2-.6-.3Z" />
    </svg>
  )
}
