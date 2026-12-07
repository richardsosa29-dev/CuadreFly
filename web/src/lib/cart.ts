import { useCallback, useEffect, useState } from 'react'

/** Carrito por tienda, guardado en el teléfono para que sobreviva a recargas y a la falta de señal. */

export type CartOption = { group: string; id: string; name: string; price_delta_usd_cents: number }

export type CartLine = {
  key: string
  product_id: string
  name: string
  unit_price_usd_cents: number // precio base + opciones
  quantity: number
  options: CartOption[]
  note: string
}

const keyFor = (slug: string) => `cf.cart.${slug}`

function read(slug: string): CartLine[] {
  try {
    const raw = localStorage.getItem(keyFor(slug))
    return raw ? (JSON.parse(raw) as CartLine[]) : []
  } catch {
    return []
  }
}

function write(slug: string, lines: CartLine[]) {
  try {
    localStorage.setItem(keyFor(slug), JSON.stringify(lines))
  } catch {
    /* sin almacenamiento: el carrito vive solo en memoria */
  }
}

export function useCart(slug: string) {
  const [lines, setLines] = useState<CartLine[]>(() => read(slug))

  useEffect(() => setLines(read(slug)), [slug])

  const update = useCallback(
    (fn: (prev: CartLine[]) => CartLine[]) =>
      setLines((prev) => {
        const next = fn(prev)
        write(slug, next)
        return next
      }),
    [slug],
  )

  const add = useCallback(
    (line: Omit<CartLine, 'key'>) =>
      update((prev) => {
        const key = [line.product_id, ...line.options.map((o) => o.id).sort(), line.note.trim()].join('|')
        const existing = prev.find((l) => l.key === key)
        if (existing) return prev.map((l) => (l.key === key ? { ...l, quantity: l.quantity + line.quantity } : l))
        return [...prev, { ...line, key }]
      }),
    [update],
  )

  const count = lines.reduce((n, l) => n + l.quantity, 0)
  const totalUsdCents = lines.reduce((n, l) => n + l.unit_price_usd_cents * l.quantity, 0)

  return { lines, add, update, count, totalUsdCents }
}
