import { api, ApiError } from '../lib/api'
import type { Line, OrderMap } from '../lib/geo'

export type Stage = 'at_store' | 'picked_up' | 'on_the_way' | 'arriving' | 'delivered'

export type Charge = {
  kind: 'paid' | 'collect' | 'ask'
  label: string
  total_usd_cents: number
  total_bs_cents: number
  tendered_cents: number | null
  currency: 'usd' | 'bs' | null
  change_usd_cents: number | null
  change_bs_cents: number | null
}

export type RiderOrder = {
  id: string
  number: number
  status: string
  stage: Stage | null
  ready: boolean
  when_label: string
  store_name: string
  store_phone: string | null
  store_address: string | null
  customer_name: string
  customer_phone: string
  customer_whatsapp: string
  zone_name: string | null
  address: string | null
  notes: string | null
  items: string[]
  map_url: string | null
  map: OrderMap | null
  to_store: { geometry: Line; distance_km: number; duration_min: number } | null
  charge: Charge
  needs_pin: boolean
}

export type Active = { rider_name: string | null; orders: RiderOrder[] }

/** Con enlace manda su token en una cabecera; sin enlace, vale la sesión del equipo. */
export function riderApi<T>(token: string, path: string, body?: unknown): Promise<T> {
  return api<T>(`/api/rider/${path}`, {
    auth: !token,
    headers: token ? { 'X-Driver-Token': token } : undefined,
    ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
  })
}

/** Falla de la señal o del servidor: vale la pena reintentar lo mismo. */
export const isTransient = (e: unknown) => !(e instanceof ApiError) || e.status === 0 || e.status === 429 || e.status >= 500

/** El enlace venció, lo anularon o el pedido se cerró. */
export const isOver = (e: unknown) => e instanceof ApiError && [401, 404, 410].includes(e.status)

/** Lo que debe sobrevivir a una recarga sin señal. Se borra al cerrar la pestaña. */
export const keep = {
  get<T>(key: string, initial: T): T {
    try {
      const raw = sessionStorage.getItem(`cf.rider.${key}`)
      return raw === null ? initial : (JSON.parse(raw) as T)
    } catch {
      return initial
    }
  },
  set(key: string, value: unknown) {
    try {
      if (value == null) sessionStorage.removeItem(`cf.rider.${key}`)
      else sessionStorage.setItem(`cf.rider.${key}`, JSON.stringify(value))
    } catch {
      /* almacenamiento bloqueado: queda en memoria */
    }
  },
}
