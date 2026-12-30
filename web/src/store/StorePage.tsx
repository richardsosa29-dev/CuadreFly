import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { bs, rate, toBsCents, usd } from '../lib/format'
import { useInstall } from '../lib/pwa'
import type { ProductCard } from '../lib/types'
import ProductSheet from './ProductSheet'
import { useStore } from './StoreContext'
import { Brasa, Carta, Mostrador, Vitrina } from './StoreTemplates'
import type { TemplateId } from './templates'

const VIEWS = { carta: Carta, mostrador: Mostrador, brasa: Brasa, vitrina: Vitrina }

/** Página principal de la tienda: la lógica es una sola y la plantilla decide cómo se ve. */
export default function StorePage({ template, preview }: { template: TemplateId; preview: boolean }) {
  const { data, cart, prefs, setPrefs, base, slug } = useStore()
  const { store, categories } = data
  const [query, setQuery] = useState('')
  const [openProduct, setOpenProduct] = useState<string | null>(null)
  const View = VIEWS[template]

  const featured = useMemo(() => {
    const all = categories.flatMap((c) => c.products).filter((p) => p.is_available)
    const popular = all.filter((p) => p.tags.includes('mas_pedido'))
    return popular.length ? popular : all.filter((p) => p.image_url).slice(0, 4)
  }, [categories])

  const searching = query.trim() !== ''
  const shown = useMemo(() => {
    const q = normalize(query.trim())
    return categories
      .map((c) => ({
        ...c,
        products: q ? c.products.filter((p) => normalize(`${p.name} ${p.description ?? ''}`).includes(q)) : c.products,
      }))
      .filter((c) => c.products.length > 0)
  }, [categories, query])

  const active = useScrollSpy(shown.map((c) => `cat-${c.id}`))

  return (
    <>
      <View
        store={store}
        categories={shown}
        featured={searching ? [] : featured}
        status={<Status />}
        nav={shown.length > 1 && !searching ? <CategoryNav categories={shown} active={active} /> : null}
        tools={
          <>
            {!preview && <InstallCard slug={slug} name={store.name} />}
            <div className="tp-tools">
              {store.delivery_enabled && store.pickup_enabled && (
                <div className="tp-mode" role="group" aria-label="Tipo de entrega">
                  {(['delivery', 'pickup'] as const).map((m) => (
                    <button key={m} aria-pressed={prefs.mode === m} onClick={() => setPrefs((p) => ({ ...p, mode: m }))}>
                      {m === 'delivery' ? 'Delivery' : 'Pick-up'}
                    </button>
                  ))}
                </div>
              )}
              <label className="tp-search">
                <SearchIcon />
                <span className="visually-hidden">Buscar en el menú</span>
                <input type="search" placeholder="Buscar un plato" value={query} onChange={(e) => setQuery(e.target.value)} />
              </label>
            </div>
          </>
        }
        empty={
          shown.length === 0 ? (
            <p className="empty">
              {searching ? `No encontramos «${query.trim()}» en el menú.` : 'El menú se está preparando. Vuelve pronto.'}
            </p>
          ) : null
        }
        onOpen={setOpenProduct}
      />

      <Footer />

      {cart.count > 0 && (
        <Link className="cart-bar" to={`${base}/carrito`}>
          <span>
            Ver pedido · {cart.count} {cart.count === 1 ? 'producto' : 'productos'}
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

/** Si está abierto, cuánto tarda y cuánto cuesta recibirlo, según delivery o pick-up. */
function Status() {
  const { data, prefs } = useStore()
  const { store } = data
  if (!store.is_open) {
    const when = store.next_open_at ? formatOpening(store.next_open_at) : null
    return (
      <p className="tp-status closed" role="status">
        <strong>{when ? `Cerrado. Abrimos ${when.replace(/\.$/, '')}.` : 'Cerrado por ahora.'}</strong>{' '}
        {!when && store.closed_message} {store.scheduling_enabled && 'Puedes programar tu pedido.'}
      </p>
    )
  }
  const etas = store.zones.map((z) => z.eta_minutes)
  const fees = store.zones.map((z) => z.fee_usd_cents)
  const free = store.free_delivery_from_usd_cents
  const parts =
    prefs.mode === 'pickup'
      ? [`Listo en ${store.prep_minutes} min`]
      : store.gps
        ? ['Marca tu ubicación y ves el precio del delivery', free != null && `gratis desde ${usd(free)}`]
      : etas.length
        ? [
            `Llega en ${Math.min(...etas)} a ${Math.max(...etas)} min`,
            `delivery desde ${usd(Math.min(...fees))}`,
            free != null && `gratis desde ${usd(free)}`,
          ]
        : ['Delivery a coordinar con el local']
  return (
    <p className="tp-status">
      <strong>Abierto.</strong> {parts.filter(Boolean).join(', ')}.
    </p>
  )
}

/** Categorías fijas arriba; la que se está viendo queda marcada. */
function CategoryNav({ categories, active }: { categories: { id: string; name: string }[]; active: string | null }) {
  const row = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = row.current
    const link = active ? el?.querySelector<HTMLElement>(`[data-id="${active}"]`) : null
    if (el && link) el.scrollTo({ left: link.offsetLeft - el.clientWidth / 2 + link.offsetWidth / 2 })
  }, [active])
  return (
    <nav className="tp-nav" aria-label="Categorías">
      <div className="tp-wrap" ref={row}>
        {categories.map((c) => (
          <a key={c.id} href={`#cat-${c.id}`} data-id={`cat-${c.id}`} aria-current={active === `cat-${c.id}` || undefined}>
            {c.name}
          </a>
        ))}
      </div>
    </nav>
  )
}

function Footer() {
  const { data } = useStore()
  const { store } = data
  const place = [store.address, store.city].filter(Boolean).join(', ')
  return (
    <footer className="tp-footer">
      <div className="tp-wrap">
        <div>
          <h2>{store.name}</h2>
          {place && <p>{place}</p>}
          {store.whatsapp && (
            <a
              href={`https://wa.me/${store.whatsapp}?text=${encodeURIComponent(`Hola ${store.name}, tengo una pregunta.`)}`}
              target="_blank"
              rel="noreferrer"
            >
              <WhatsAppIcon size={20} /> Escribir por WhatsApp
            </a>
          )}
        </div>
        {store.delivery_enabled && store.gps && (
          <div>
            <h3>Delivery</h3>
            <p>Hasta {store.gps.radius_km.toLocaleString('es-VE')} km del local. Marcas tu ubicación y ves el precio.</p>
          </div>
        )}
        {store.delivery_enabled && !store.gps && store.zones.length > 0 && (
          <div>
            <h3>Delivery</h3>
            <ul>
              {store.zones.map((z) => (
                <li key={z.id}>
                  {z.name} <span>{usd(z.fee_usd_cents)}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        <div>
          <h3>Pagos</h3>
          <p>
            {store.online_payment ? 'Pago Móvil confirmado al momento, efectivo y más.' : 'Coordinas el pago por WhatsApp.'}
          </p>
          <p>
            Tasa BCV: Bs. {rate(data.rate.value)} por dólar.
          </p>
        </div>
      </div>
      <p className="tp-made">
        Tienda hecha con <strong>CuadreFly</strong>
      </p>
    </footer>
  )
}

const normalize = (s: string) =>
  s
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')

function formatOpening(iso: string): string | null {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return null
  const tz = 'America/Caracas'
  const time = d.toLocaleTimeString('es-VE', { hour: 'numeric', minute: '2-digit', timeZone: tz })
  const today = new Date().toLocaleDateString('en-CA', { timeZone: tz })
  if (d.toLocaleDateString('en-CA', { timeZone: tz }) === today) return `hoy a las ${time}`
  return `el ${d.toLocaleDateString('es-VE', { weekday: 'long', timeZone: tz })} a las ${time}`
}

function SearchIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" strokeWidth="2" />
      <path d="m20 20-4.2-4.2" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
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

export function ProductThumb({ product }: { product: Pick<ProductCard, 'name' | 'image_url'> }) {
  if (product.image_url) return <img className="thumb" src={product.image_url} alt="" loading="lazy" />
  return (
    <span className="thumb thumb-placeholder" aria-hidden="true">
      <span>{product.name.charAt(0)}</span>
    </span>
  )
}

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
