import type { CSSProperties } from 'react'
import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { bs, toBsCents, usd } from '../lib/format'
import ProductSheet from './ProductSheet'
import { ProductThumb } from './StorePage'
import { useStore } from './StoreContext'
import { useQuote } from './useQuote'

export default function CartPage() {
  const { slug, base, data, cart, prefs, setPrefs } = useStore()
  const navigate = useNavigate()
  const [couponInput, setCouponInput] = useState(prefs.coupon)
  const [openProduct, setOpenProduct] = useState<string | null>(null)

  // En el carrito el delivery se estima con la zona guardada; si no hay, se calcula en la entrega.
  const { quote, loading } = useQuote(slug, cart.lines, {
    fulfillment: prefs.mode,
    zone_id: prefs.mode === 'delivery' ? prefs.zoneId : null,
    dropoff: prefs.mode === 'delivery' ? prefs.pin : null,
    scheduled_for: null,
    coupon_code: prefs.coupon || null,
  })

  const couponProblem = quote?.problems.find((p) => p.code === 'coupon_invalid')
  const itemProblems = quote?.problems.filter((p) => p.product_id) ?? []
  const minimumProblem = quote?.problems.find((p) => p.code === 'below_minimum')

  // Sugerencia de complemento: algo de la categoría de bebidas que no esté en el carrito.
  const suggestions = useMemo(() => {
    const inCart = new Set(cart.lines.map((l) => l.product_id))
    const drinks = data.categories.find((c) => /bebida/i.test(c.name))
    return (drinks?.products ?? []).filter((p) => p.is_available && !inCart.has(p.id)).slice(0, 3)
  }, [cart.lines, data.categories])

  if (cart.count === 0) {
    return (
      <>
        <PageHeader title="Tu carrito" back={base || '/'} />
        <main className="state-screen">
          <h2>Tu carrito está vacío</h2>
          <p>Agrega algo rico del menú y vuelve aquí para pedir.</p>
          <Link className="btn btn-brand" to={base || '/'}>
            Ver el menú
          </Link>
        </main>
      </>
    )
  }

  const subtotal = quote?.subtotal_usd_cents ?? cart.totalUsdCents
  const freeFrom = data.store.free_delivery_from_usd_cents
  const remainingForFree =
    prefs.mode === 'delivery' && freeFrom != null
      ? Math.max(0, freeFrom - (subtotal - (quote?.discount_usd_cents ?? 0)))
      : null

  function removeUnavailable() {
    const bad = new Set(itemProblems.map((p) => p.product_id))
    cart.update((lines) => lines.filter((l) => !bad.has(l.product_id)))
  }

  return (
    <>
      <PageHeader title="Tu carrito" back={base || '/'} />
      <main className="store-body">
        {itemProblems.length > 0 && (
          <div className="notice notice-closed" role="alert">
            {itemProblems[0].message}{' '}
            <button className="link-btn" onClick={removeUnavailable}>
              Quitar del carrito
            </button>
          </div>
        )}

        <ul className="cart-lines">
          {cart.lines.map((l) => (
            <li key={l.key} className="cart-line">
              <div className="cart-line-text">
                <span className="product-name">{l.name}</span>
                {l.options.length > 0 && <span className="product-desc">{l.options.map((o) => o.name).join(', ')}</span>}
                {l.note && <span className="product-desc">Nota: {l.note}</span>}
                <span className="price-usd">{usd(l.unit_price_usd_cents * l.quantity)}</span>
              </div>
              <div className="stepper small" aria-label={`Cantidad de ${l.name}`}>
                <button
                  onClick={() =>
                    cart.update((lines) =>
                      l.quantity <= 1
                        ? lines.filter((x) => x.key !== l.key)
                        : lines.map((x) => (x.key === l.key ? { ...x, quantity: x.quantity - 1 } : x)),
                    )
                  }
                  aria-label={l.quantity <= 1 ? `Quitar ${l.name}` : 'Quitar uno'}
                >
                  {l.quantity <= 1 ? '×' : '−'}
                </button>
                <span>{l.quantity}</span>
                <button
                  onClick={() =>
                    cart.update((lines) =>
                      lines.map((x) => (x.key === l.key ? { ...x, quantity: Math.min(50, x.quantity + 1) } : x)),
                    )
                  }
                  aria-label="Agregar uno"
                >
                  +
                </button>
              </div>
            </li>
          ))}
        </ul>

        {suggestions.length > 0 && (
          <section aria-labelledby="suggest-title">
            <h2 id="suggest-title" className="small-title">
              ¿Le sumas algo de tomar?
            </h2>
            <div className="popular-row">
              {suggestions.map((p) => (
                <button key={p.id} className="popular-card compact" onClick={() => setOpenProduct(p.id)}>
                  <ProductThumb product={p} />
                  <span className="popular-name">{p.name}</span>
                  <span className="price-usd">+{usd(p.price_usd_cents)}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        <form
          className="coupon"
          onSubmit={(e) => {
            e.preventDefault()
            setPrefs((p) => ({ ...p, coupon: couponInput.trim().toUpperCase() }))
          }}
        >
          <label htmlFor="coupon">Cupón</label>
          <div className="coupon-row">
            <input
              id="coupon"
              value={couponInput}
              placeholder="Ej.: BIENVENIDO"
              autoCapitalize="characters"
              onChange={(e) => setCouponInput(e.target.value)}
            />
            {prefs.coupon && quote?.coupon_code ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setCouponInput('')
                  setPrefs((p) => ({ ...p, coupon: '' }))
                }}
              >
                Quitar
              </button>
            ) : (
              <button className="btn">Aplicar</button>
            )}
          </div>
          {couponProblem && <p className="form-error">{couponProblem.message}</p>}
          {quote?.coupon_code && <p className="form-ok">Cupón {quote.coupon_code} aplicado.</p>}
        </form>

        {remainingForFree != null && (
          <div className="free-progress" aria-live="polite">
            <p>
              {remainingForFree === 0
                ? '¡Tienes delivery gratis!'
                : `Te faltan ${usd(remainingForFree)} para el delivery gratis`}
            </p>
            <div className="bar">
              <span style={{ '--progress': Math.min(1, (freeFrom! - remainingForFree) / freeFrom!) } as CSSProperties} />
            </div>
          </div>
        )}

        <Totals quote={quote} fallbackUsd={cart.totalUsdCents} rateValue={data.rate.value} mode={prefs.mode} loading={loading} />

        {minimumProblem && <p className="form-error">{minimumProblem.message}</p>}
      </main>

      <div className="bottom-action">
        <button
          className="btn btn-brand big"
          disabled={Boolean(minimumProblem) || itemProblems.length > 0}
          onClick={() => navigate(`${base}/entrega`)}
        >
          Continuar · {usd(quote?.total_usd_cents ?? cart.totalUsdCents)}
        </button>
      </div>

      {openProduct && (
        <ProductSheet
          slug={slug}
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

export function PageHeader({ title, back }: { title: string; back: string }) {
  return (
    <header className="page-header">
      <Link to={back} className="back-btn" aria-label="Volver">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M15 18l-6-6 6-6" />
        </svg>
      </Link>
      <h1>{title}</h1>
    </header>
  )
}

export function Totals({
  quote,
  fallbackUsd,
  rateValue,
  mode,
  loading,
  zoneChosen = true,
}: {
  quote: import('./useQuote').Quote | null
  fallbackUsd: number
  rateValue: string
  mode: 'delivery' | 'pickup'
  loading: boolean
  zoneChosen?: boolean
}) {
  const { gps } = useStore().data.store
  const total = quote?.total_usd_cents ?? fallbackUsd
  const totalBs = quote?.total_bs_cents ?? toBsCents(fallbackUsd, rateValue)
  return (
    <dl className={`totals ${loading ? 'is-loading' : ''}`}>
      <div>
        <dt>Subtotal</dt>
        <dd>{usd(quote?.subtotal_usd_cents ?? fallbackUsd)}</dd>
      </div>
      {quote && quote.discount_usd_cents > 0 && (
        <div>
          <dt>Cupón {quote.coupon_code}</dt>
          <dd>−{usd(quote.discount_usd_cents)}</dd>
        </div>
      )}
      {mode === 'delivery' && (
        <div>
          <dt>Delivery</dt>
          <dd>
            {!zoneChosen || !quote || quote.problems.some((p) => p.code === 'zone_required')
              ? gps
                ? 'Según tu ubicación'
                : 'Según tu zona'
              : quote.problems.some((p) => p.code === 'out_of_coverage')
                ? 'Sin cobertura'
              : quote.delivery_fee_usd_cents === 0
                ? 'Gratis'
                : usd(quote.delivery_fee_usd_cents)}
          </dd>
        </div>
      )}
      <div className="total-row">
        <dt>Total</dt>
        <dd>
          {usd(total)}
          <small>{bs(totalBs)}</small>
        </dd>
      </div>
    </dl>
  )
}
