import { useEffect, useMemo, useState } from 'react'
import { api, ApiError, type Problem } from '../lib/api'
import type { CartLine } from '../lib/cart'

export type QuoteLine = {
  product_id: string
  name: string
  quantity: number
  unit_price_usd_cents: number
  options: { group: string; name: string; price_delta_usd_cents: number }[]
  note: string | null
  line_total_usd_cents: number
}

export type Quote = {
  lines: QuoteLine[]
  subtotal_usd_cents: number
  discount_usd_cents: number
  coupon_code: string | null
  delivery_fee_usd_cents: number
  free_delivery_from_usd_cents: number | null
  total_usd_cents: number
  total_bs_cents: number
  rate: string
  problems: Problem[]
}

export type Draft = {
  fulfillment: 'delivery' | 'pickup'
  zone_id: string | null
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

  const { fulfillment, zone_id, scheduled_for, coupon_code } = draft
  // La dirección no cambia el total, así que no dispara una nueva cotización.
  const body = useMemo(
    () =>
      lines.length
        ? JSON.stringify({ fulfillment, zone_id, scheduled_for, coupon_code, items: draftItems(lines) })
        : null,
    [lines, fulfillment, zone_id, scheduled_for, coupon_code],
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
    }, 250)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [slug, body])

  return { quote, error, loading }
}
