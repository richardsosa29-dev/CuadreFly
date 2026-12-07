import { useEffect, type CSSProperties } from 'react'
import { Route, Routes } from 'react-router-dom'
import { useCart } from '../lib/cart'
import { brandInk, onColor } from '../lib/format'
import { usePersistentState } from '../lib/persist'
import CartPage from './CartPage'
import CheckoutPage from './CheckoutPage'
import PaymentPage from './PaymentPage'
import { StoreContext, type CheckoutPrefs } from './StoreContext'
import StorePage from './StorePage'
import TrackingPage from './TrackingPage'
import { useStorefront } from './useStorefront'

export default function StoreApp({ slug, base }: { slug: string; base: string }) {
  const { data, error, reload } = useStorefront(slug)
  const cart = useCart(slug)
  const [prefs, setPrefs] = usePersistentState<CheckoutPrefs>(`cf.checkout.${slug}`, {
    mode: 'delivery',
    zoneId: null,
    address: '',
    coupon: '',
  })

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

  // Si la tienda no ofrece el modo guardado, se usa el que sí ofrece; una zona que ya no existe se olvida.
  const effectivePrefs: CheckoutPrefs = {
    ...prefs,
    mode:
      prefs.mode === 'delivery' && !data.store.delivery_enabled
        ? 'pickup'
        : prefs.mode === 'pickup' && !data.store.pickup_enabled
          ? 'delivery'
          : prefs.mode,
    zoneId: data.store.zones.some((z) => z.id === prefs.zoneId) ? prefs.zoneId : null,
  }

  const style = {
    '--brand': data.store.brand_color,
    '--on-brand': onColor(data.store.brand_color),
    '--brand-ink': brandInk(data.store.brand_color),
  } as CSSProperties

  return (
    <StoreContext.Provider value={{ slug, base, data, reload, cart, prefs: effectivePrefs, setPrefs }}>
      <div className="store" style={style}>
        <Routes>
          <Route index element={<StorePage />} />
          <Route path="carrito" element={<CartPage />} />
          <Route path="entrega" element={<CheckoutPage />} />
          <Route path="pedido/:orderId" element={<TrackingPage />} />
          <Route path="pago/:orderId" element={<PaymentPage />} />
          <Route path="*" element={<StorePage />} />
        </Routes>
      </div>
    </StoreContext.Provider>
  )
}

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
