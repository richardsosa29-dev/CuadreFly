import { useEffect, useState, type CSSProperties } from 'react'
import { Route, Routes } from 'react-router-dom'
import { useCart } from '../lib/cart'
import { brandInk, onColor } from '../lib/format'
import { usePersistentState } from '../lib/persist'
import { prefetchProducts, registerStoreWorker, useOnline, useStoreHead } from '../lib/pwa'
import CartPage from './CartPage'
import CheckoutPage from './CheckoutPage'
import PaymentPage from './PaymentPage'
import { StoreContext, type CheckoutPrefs } from './StoreContext'
import StorePage from './StorePage'
import TrackingPage from './TrackingPage'
import './store-theme.css'
import './templates.css'
import { isTemplate, loadTemplateFonts, type TemplateId } from './templates'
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

  const online = useOnline()

  // Vista previa del panel: ?plantilla=brasa&color=RRGGBB cambia solo cómo se ve en esta ventana.
  const [preview] = useState(() => {
    const q = new URLSearchParams(window.location.search)
    const template = q.get('plantilla')
    const color = q.get('color')
    return {
      template: isTemplate(template) ? template : null,
      color: color && /^[0-9A-Fa-f]{6}$/.test(color) ? `#${color}` : null,
    }
  })
  const saved = data?.store.template
  const template: TemplateId = preview.template ?? (isTemplate(saved) ? saved : 'carta')
  useEffect(() => {
    if (data) loadTemplateFonts(template)
  }, [data, template])

  useEffect(() => {
    if (data) document.title = data.store.name
  }, [data])

  useEffect(registerStoreWorker, [])
  useStoreHead(slug, base, data?.store.name)

  // Con el service worker activo, se guardan los platos para poder elegirlos sin señal.
  const productIds = data?.categories.flatMap((c) => c.products.filter((p) => p.is_available).map((p) => p.id))
  const idsKey = productIds?.join(',') ?? ''
  useEffect(() => {
    if (!idsKey) return
    const ids = idsKey.split(',')
    prefetchProducts(slug, ids)
    const sw = navigator.serviceWorker
    const onControl = () => prefetchProducts(slug, ids)
    sw?.addEventListener('controllerchange', onControl)
    return () => sw?.removeEventListener('controllerchange', onControl)
  }, [slug, idsKey])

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
  const byZone = !data.store.gps || (Boolean(prefs.byZone) && data.store.zones.length > 0)
  const effectivePrefs: CheckoutPrefs = {
    ...prefs,
    mode:
      prefs.mode === 'delivery' && !data.store.delivery_enabled
        ? 'pickup'
        : prefs.mode === 'pickup' && !data.store.pickup_enabled
          ? 'delivery'
          : prefs.mode,
    // Con GPS se usa el pin o la zona, nunca los dos.
    byZone,
    pin: byZone ? null : (prefs.pin ?? null),
    zoneId: byZone && data.store.zones.some((z) => z.id === prefs.zoneId) ? prefs.zoneId : null,
  }

  const color = preview.color ?? data.store.brand_color
  const style = {
    '--brand': color,
    '--on-brand': onColor(color),
    '--brand-ink': brandInk(color),
  } as CSSProperties

  return (
    <StoreContext.Provider value={{ slug, base, data, reload, cart, prefs: effectivePrefs, setPrefs }}>
      <div className="store" data-template={template} style={style}>
        {!online && (
          <div className="offline-bar" role="status">
            <strong>Sin conexión.</strong> Puedes ver el menú y armar tu carrito; para pedir necesitas internet.
          </div>
        )}
        <Routes>
          <Route index element={<StorePage template={template} preview={preview.template !== null} />} />
          <Route path="carrito" element={<CartPage />} />
          <Route path="entrega" element={<CheckoutPage />} />
          <Route path="pedido/:orderId" element={<TrackingPage />} />
          <Route path="pago/:orderId" element={<PaymentPage />} />
          <Route path="*" element={<StorePage template={template} preview={preview.template !== null} />} />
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
