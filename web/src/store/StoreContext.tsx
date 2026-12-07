import { createContext, useContext } from 'react'
import type { useCart } from '../lib/cart'
import type { Storefront } from '../lib/types'

export type Fulfillment = 'delivery' | 'pickup'

export type CheckoutPrefs = {
  mode: Fulfillment
  zoneId: string | null
  address: string
  coupon: string
}

export type SavedCustomer = { name: string; phone: string; cedula: string }

export type StoreCtx = {
  slug: string
  /** Prefijo de las rutas: '' con subdominio, '/t/slug' por ruta. */
  base: string
  data: Storefront
  reload: () => void
  cart: ReturnType<typeof useCart>
  prefs: CheckoutPrefs
  setPrefs: (fn: (p: CheckoutPrefs) => CheckoutPrefs) => void
}

export const StoreContext = createContext<StoreCtx | null>(null)

export function useStore(): StoreCtx {
  const ctx = useContext(StoreContext)
  if (!ctx) throw new Error('useStore fuera de StoreContext')
  return ctx
}
