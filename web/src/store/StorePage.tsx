import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { bs, rate, TAG_LABELS, toBsCents, usd } from '../lib/format'
import { useInstall } from '../lib/pwa'
import type { ProductCard } from '../lib/types'
import ProductSheet from './ProductSheet'
import StoreHero from './StoreHero'
import { useStore } from './StoreContext'

export default function StorePage() {
  const { data, cart, prefs, setPrefs, base, slug } = useStore()
  const { store, categories } = data
  const [query, setQuery] = useState('')
  const [openProduct, setOpenProduct] = useState<string | null>(null)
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

  return (
    <>
      <StoreHero
        name={store.name}
        tagline={store.tagline}
        logoUrl={store.logo_url}
        coverUrl={store.cover_url}
        aside={
          <span className="rate-chip" title={`Tasa BCV del ${data.rate.day}`}>
            BCV {rate(data.rate.value)}
          </span>
        }
        meta={
          <>
            <span className={`hero-pill ${store.is_open ? 'open' : 'closed'}`}>
              <i aria-hidden="true" />
              {store.is_open ? 'Abierto' : 'Cerrado'}
            </span>
            {etas.length > 0 && store.delivery_enabled && (
              <span className="hero-pill">
                {Math.min(...etas)}–{Math.max(...etas)} min
              </span>
            )}
            {store.delivery_enabled && store.zones.length > 0 && (
              <span className="hero-pill">Delivery desde {usd(minFee)}</span>
            )}
          </>
        }
      />

      <main className="store-body">
        {!store.is_open && (
          <div className="notice notice-closed" role="status">
            <strong>Estamos cerrados.</strong> {store.closed_message}
            {store.scheduling_enabled && ' Puedes programar tu pedido.'}
          </div>
        )}

        <InstallCard slug={slug} name={store.name} />

        {store.delivery_enabled && store.pickup_enabled && (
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
          <svg className="search-icon" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="m20 20-4.2-4.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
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

        {filtered.length === 0 && <p className="empty">No encontramos «{query}» en el menú.</p>}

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
                    <span className="thumb-wrap">
                      <ProductThumb product={p} />
                      {p.is_available && (
                        <span className="add-badge" aria-hidden="true">
                          +
                        </span>
                      )}
                    </span>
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
    </>
  )
}

export function ProductThumb({ product }: { product: Pick<ProductCard, 'name' | 'image_url'> }) {
  if (product.image_url) return <img className="thumb" src={product.image_url} alt="" loading="lazy" />
  return (
    <span className="thumb thumb-placeholder" aria-hidden="true">
      {product.name.charAt(0)}
    </span>
  )
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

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
