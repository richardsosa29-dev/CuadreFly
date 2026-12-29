import { useEffect, useRef, useState, type ReactNode } from 'react'
import { bs, contrast, TAG_LABELS, usd } from '../lib/format'
import type { Category, ProductCard, Store } from '../lib/types'

/** Lo que StorePage le da a cada plantilla: datos ya filtrados y piezas compartidas. */
export type TemplateProps = {
  store: Store
  categories: Category[]
  /** Lo más pedido; si nadie marcó nada, los primeros platos con foto. Vacío mientras se busca. */
  featured: ProductCard[]
  status: ReactNode
  tools: ReactNode
  nav: ReactNode
  empty: ReactNode
  onOpen: (id: string) => void
}

const dollars = (cents: number) => usd(cents).replace(/,00$/, '')

/** Botón de un plato. Las pruebas lo encuentran por data-plato. */
function Dish({
  p,
  className,
  onOpen,
  children,
}: {
  p: ProductCard
  className: string
  onOpen: (id: string) => void
  children: ReactNode
}) {
  return (
    <button
      className={className}
      data-plato={p.name}
      disabled={!p.is_available}
      onClick={() => onOpen(p.id)}
      aria-label={`${p.name}, ${usd(p.price_usd_cents)}, ${bs(p.price_bs_cents)}${p.is_available ? '' : ', agotado'}`}
    >
      {children}
    </button>
  )
}

/** La foto o, si no hay (o no carga), el nombre en grande sobre el color de la marca. */
function Photo({ p, eager }: { p: ProductCard; eager?: boolean }) {
  const [broken, setBroken] = useState(false)
  return p.image_url && !broken ? (
    <img src={p.image_url} alt="" loading={eager ? 'eager' : 'lazy'} onError={() => setBroken(true)} />
  ) : (
    <span className="tp-nophoto" aria-hidden="true">
      <span>{p.name}</span>
    </span>
  )
}

function Mark({ p }: { p: ProductCard }) {
  const tag = p.tags.find((t) => TAG_LABELS[t])
  if (!p.is_available) return <em className="tp-mark out">Agotado</em>
  return tag ? <em className="tp-mark">{TAG_LABELS[tag]}</em> : null
}

function Brand({ store }: { store: Store }) {
  return (
    <div className="tp-brand">
      {store.logo_url && <img src={store.logo_url} alt="" width={56} height={56} />}
      <h1>{store.name}</h1>
    </div>
  )
}

/** Portada del local: se usa mientras los platos no tienen foto. */
const Cover = ({ store }: { store: Store }) =>
  store.cover_url ? <img className="tp-cover" src={store.cover_url} alt="" /> : null

/* --- Carta: el menú impreso ------------------------------------------------ */

export function Carta({ store, categories, featured, status, tools, nav, empty, onOpen }: TemplateProps) {
  const photos = featured.filter((p) => p.image_url).slice(0, 4)
  return (
    <>
      <header className="tp-wrap ca-head">
        <Brand store={store} />
        {store.tagline && <p className="ca-tagline">{store.tagline}</p>}
        {status}
      </header>
      {nav}
      {photos.length < 2 && !empty && <Cover store={store} />}
      {photos.length > 1 && (
        <div className="ca-photos">
          {photos.map((p) => (
            <Dish key={p.id} p={p} className="ca-photo" onOpen={onOpen}>
              <Photo p={p} eager />
              <span>{p.name}</span>
            </Dish>
          ))}
        </div>
      )}
      <main className="tp-wrap">
        {tools}
        {empty}
        {categories.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} className="tp-section">
            <h2>{c.name}</h2>
            <ul className="ca-list">
              {c.products.map((p) => (
                <li key={p.id}>
                  <Dish p={p} className="ca-dish" onOpen={onOpen}>
                    <span className="ca-row">
                      <strong>{p.name}</strong>
                      <i aria-hidden="true" />
                      <b>{usd(p.price_usd_cents)}</b>
                    </span>
                    <span className="ca-sub">
                      <span>
                        {p.description} <Mark p={p} />
                      </span>
                      <small>{bs(p.price_bs_cents)}</small>
                    </span>
                  </Dish>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </>
  )
}

/* --- Mostrador: la foto y el precio mandan --------------------------------- */

export function Mostrador({ store, categories, featured, status, tools, nav, empty, onOpen }: TemplateProps) {
  const star = featured.find((p) => p.image_url)
  // El cartel es amarillo, salvo que la marca ya sea de ese tono.
  const sign = contrast(store.brand_color, '#FFD21F') < 1.7 ? 'white' : ''
  return (
    <>
      <header className="mo-head">
        <div className="tp-wrap">
          <Brand store={store} />
          {status}
        </div>
      </header>
      {!star && featured.length > 0 && <Cover store={store} />}
      {star && (
        <Dish p={star} className={`mo-star ${sign}`} onOpen={onOpen}>
          <Photo p={star} eager />
          <span className="mo-sign">
            <strong>{star.name}</strong>
            {star.description && <span>{star.description}</span>}
          </span>
          <span className="mo-price">
            {dollars(star.price_usd_cents)}
            <small>{bs(star.price_bs_cents)}</small>
          </span>
        </Dish>
      )}
      {nav}
      <main>
        <div className="tp-wrap">
          {tools}
          {empty}
        </div>
        {categories.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} className="tp-section">
            <h2 className="tp-wrap">{c.name}</h2>
            <ul className="mo-grid">
              {c.products.map((p) => (
                <li key={p.id}>
                  <Dish p={p} className="mo-dish" onOpen={onOpen}>
                    <span className="mo-photo">
                      <Photo p={p} />
                      <Mark p={p} />
                    </span>
                    <span className="mo-name">
                      <strong>{p.name}</strong>
                      <b>{dollars(p.price_usd_cents)}</b>
                    </span>
                    <small>{bs(p.price_bs_cents)}</small>
                  </Dish>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </main>
    </>
  )
}

/* --- Brasa: un plato por pantalla y luego el menú -------------------------- */

export function Brasa({ store, categories, featured, status, tools, nav, empty, onOpen }: TemplateProps) {
  const track = useRef<HTMLDivElement>(null)
  const [at, setAt] = useState(0)
  const slides = featured.slice(0, 6)

  useEffect(() => {
    const el = track.current
    if (!el) return
    const onScroll = () => setAt(Math.round(el.scrollLeft / el.clientWidth))
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [slides.length])

  const go = (i: number) => {
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    track.current?.scrollTo({ left: i * track.current.clientWidth, behavior: smooth ? 'smooth' : 'auto' })
  }

  return (
    <>
      <header className="br-head">
        <div className="tp-wrap">
          <Brand store={store} />
          <a href="#menu">Ver menú</a>
        </div>
      </header>
      {slides.length > 0 && (
        <section className="br-hero" aria-label="Lo más pedido">
          <div className="br-track" ref={track} tabIndex={0} role="group" aria-label="Platos, desliza para ver más">
            {slides.map((p, i) => (
              <article key={p.id} className="br-slide" inert={i !== at}>
                <Photo p={p} eager={i === 0} />
                <div className="br-text">
                  <h2 className={p.name.length > 18 ? 'long' : ''}>{p.name}</h2>
                  {p.description && <p>{p.description}</p>}
                  <div className="br-buy">
                    <span>
                      {usd(p.price_usd_cents)} <small>{bs(p.price_bs_cents)}</small>
                    </span>
                    <button onClick={() => onOpen(p.id)} aria-label={`Agregar ${p.name}`}>
                      Agregar
                    </button>
                  </div>
                </div>
              </article>
            ))}
          </div>
          {slides.length > 1 && (
            <div className="br-thumbs">
              {slides.map((p, i) => (
                <button key={p.id} onClick={() => go(i)} aria-label={`Ver ${p.name}`} aria-current={i === at}>
                  <Photo p={p} eager />
                </button>
              ))}
            </div>
          )}
        </section>
      )}
      <div id="menu" className={slides.length ? '' : 'br-nohero'}>
        <div className="tp-wrap">
          {status}
          {tools}
        </div>
        {nav}
        <main className="tp-wrap">
          {empty}
          {categories.map((c) => (
            <section key={c.id} id={`cat-${c.id}`} className="tp-section">
              <h2>{c.name}</h2>
              <ul className="br-list">
                {c.products.map((p) => (
                  <li key={p.id}>
                    <Dish p={p} className="br-dish" onOpen={onOpen}>
                      <span>
                        <strong>{p.name}</strong>
                        {p.description && <span className="br-desc">{p.description}</span>}
                        <b>
                          {usd(p.price_usd_cents)} <small>{bs(p.price_bs_cents)}</small>
                        </b>
                        <Mark p={p} />
                      </span>
                      {p.image_url && <img src={p.image_url} alt="" loading="lazy" />}
                    </Dish>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </main>
      </div>
    </>
  )
}

/* --- Vitrina: fotos de distinto tamaño, de tres en tres -------------------- */

function threes<T>(list: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += 3) out.push(list.slice(i, i + 3))
  return out
}

export function Vitrina({ store, categories, featured, status, tools, nav, empty, onOpen }: TemplateProps) {
  return (
    <>
      <header className="vi-head">
        <div className="tp-wrap">
          <Brand store={store} />
          {store.tagline && <p>{store.tagline}</p>}
          {status}
        </div>
      </header>
      {nav}
      <main className="tp-wrap">
        {featured.length > 0 && !featured.some((p) => p.image_url) && <Cover store={store} />}
        {tools}
        {empty}
        {store.scheduling_enabled && !empty && (
          <p className="vi-order">
            <strong>También por encargo.</strong> Al pagar eliges el día y la hora.
          </p>
        )}
        {categories.map((c) => (
          <section key={c.id} id={`cat-${c.id}`} className="tp-section">
            <h2>{c.name}</h2>
            <div className="vi-shelves">
              {threes(c.products).map((group, g) => (
                <ul key={group[0].id} className={`vi-shelf n${group.length} ${g % 2 ? 'flip' : ''}`}>
                  {group.map((p) => (
                    <li key={p.id}>
                      <Dish p={p} className="vi-dish" onOpen={onOpen}>
                        <span className="vi-photo">
                          <Photo p={p} />
                          <Mark p={p} />
                        </span>
                        <span className="vi-name">
                          <strong>{p.name}</strong>
                          <b>{dollars(p.price_usd_cents)}</b>
                        </span>
                        <small>{bs(p.price_bs_cents)}</small>
                      </Dish>
                    </li>
                  ))}
                </ul>
              ))}
            </div>
          </section>
        ))}
      </main>
    </>
  )
}
