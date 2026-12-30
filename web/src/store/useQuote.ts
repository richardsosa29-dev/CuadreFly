import { useCallback, useEffect, useMemo, useState } from 'react'
import { api, ApiError, type Problem } from '../lib/api'
import type { Breakdown } from '../lib/Breakdown'
import type { CartLine } from '../lib/cart'
import type { LatLng, Line } from '../lib/geo'

export type QuoteLine = {
  product_id: string
  name: string
  quantity: number
  unit_price_usd_cents: number
  options: { group: string; name: string; price_delta_usd_cents: number }[]
  note: string | null
  line_total_usd_cents: number
}

/** Delivery por GPS: la ruta, el precio por partes y la firma que se manda al crear el pedido. */
export type DeliveryQuote = {
  distance_km: number
  duration_min: number
  estimated: boolean
  route: Line
  h3_dest: string
  fee_usd_cents: number
  fee_bs_cents: number
  breakdown: Breakdown
  token: string
  expires_at: string
}

export type Quote = {
  lines: QuoteLine[]
  subtotal_usd_cents: number
  discount_usd_cents: number
  coupon_code: string | null
  delivery_fee_usd_cents: number
  delivery: DeliveryQuote | null
  free_delivery_from_usd_cents: number | null
  total_usd_cents: number
  total_bs_cents: number
  rate: string
  problems: Problem[]
}

export type Draft = {
  fulfillment: 'delivery' | 'pickup'
  zone_id: string | null
  /** Pin del cliente, en las tiendas que cobran por distancia. */
  dropoff?: LatLng | null
  address?: string | null
  scheduled_for: string | null
  coupon_code: string | null
}

export const draftItems = (lines: CartLine[]) =>
  lines.map((l) => ({
    product_id: l.product_id,
    quantity: l.quantity,
    option_ids: l.options.map((o) => o.id),
    note: l.note || null,
  }))

/** Pide al servidor el total real (precios, cupón, delivery) cada vez que cambia el carrito o la entrega. */
export function useQuote(slug: string, lines: CartLine[], draft: Draft) {
  const [quote, setQuote] = useState<Quote | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  // Vuelve a pedir la cotización aunque nada haya cambiado (la firma del delivery vence).
  const [round, setRound] = useState(0)
  const refresh = useCallback(() => setRound((n) => n + 1), [])

  const { fulfillment, zone_id, scheduled_for, coupon_code } = draft
  const dropoff = draft.dropoff ? JSON.stringify(draft.dropoff) : null
  // La dirección no cambia el total, así que no dispara una nueva cotización.
  const body = useMemo(
    () =>
      lines.length
        ? JSON.stringify({
            fulfillment,
            zone_id,
            dropoff: dropoff && JSON.parse(dropoff),
            scheduled_for,
            coupon_code,
            items: draftItems(lines),
          })
        : null,
    [lines, fulfillment, zone_id, dropoff, scheduled_for, coupon_code],
  )

  useEffect(() => {
    if (!body) {
      setQuote(null)
      return
    }
    let alive = true
    setLoading(true)
    const timer = window.setTimeout(() => {
      api<Quote>(`/api/public/stores/${encodeURIComponent(slug)}/quote`, { method: 'POST', body })
        .then((q) => {
          if (!alive) return
          setQuote(q)
          setError(null)
        })
        .catch((e) => alive && setError(e instanceof ApiError ? e.message : 'No pudimos calcular el total.'))
        .finally(() => alive && setLoading(false))
    }, dropoff ? 400 : 250)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [slug, body, dropoff, round])

  // La firma dura 5 minutos: se renueva uno antes, mientras el cliente llena sus datos.
  const expires = quote?.delivery?.expires_at
  useEffect(() => {
    if (!expires) return
    const timer = window.setTimeout(refresh, Math.max(10_000, new Date(expires).getTime() - Date.now() - 60_000))
    return () => window.clearTimeout(timer)
  }, [expires, refresh])

  return { quote, error, loading, refresh }
}
