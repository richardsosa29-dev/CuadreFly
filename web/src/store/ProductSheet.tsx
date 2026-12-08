import { useEffect, useMemo, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { CartLine } from '../lib/cart'
import { bs, toBsCents, usd } from '../lib/format'
import type { OptionGroup, ProductDetail } from '../lib/types'

type Props = {
  slug: string
  productId: string
  rateValue: string
  onClose: () => void
  onAdd: (line: Omit<CartLine, 'key'>) => void
}

/** Detalle del plato: grupos de opciones con límites, nota para cocina y total en vivo. */
export default function ProductSheet({ slug, productId, rateValue, onClose, onAdd }: Props) {
  const [product, setProduct] = useState<ProductDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [picked, setPicked] = useState<Record<string, string[]>>({})
  const [qty, setQty] = useState(1)
  const [note, setNote] = useState('')
  const dialogRef = useRef<HTMLDivElement>(null)
  // Al cerrar, la ficha baja (sale por donde entró) y luego se avisa al padre.
  const [closing, setClosing] = useState(false)
  const afterClose = useRef<() => void>(() => {})

  useEffect(() => {
    let alive = true
    api<ProductDetail>(`/api/public/stores/${encodeURIComponent(slug)}/products/${productId}`)
      .then((p) => {
        if (!alive) return
        setProduct(p)
        // Grupos de una sola opción obligatoria: se preselecciona la primera disponible.
        const initial: Record<string, string[]> = {}
        for (const g of p.option_groups) {
          const first = g.options.find((o) => o.is_available)
          initial[g.id] = g.min_select === 1 && g.max_select === 1 && first ? [first.id] : []
        }
        setPicked(initial)
      })
      .catch((e) => alive && setError(e instanceof ApiError ? e.message : 'No pudimos cargar el plato.'))
    return () => {
      alive = false
    }
  }, [slug, productId])

  // onClose llega nuevo en cada render; con la ref el efecto corre una sola vez y no roba el foco.
  const closeRef = useRef(onClose)
  closeRef.current = onClose

  function dismiss(then: () => void = () => closeRef.current()) {
    if (closing) return
    let done = false
    // Una sola vez, aunque lleguen el fin de la animación y el respaldo.
    afterClose.current = () => {
      if (done) return
      done = true
      then()
    }
    setClosing(true)
    // Respaldo por si el navegador no dispara el fin de la animación.
    window.setTimeout(() => afterClose.current(), 320)
  }
  const dismissRef = useRef(dismiss)
  dismissRef.current = dismiss

  useEffect(() => {
    // Al cerrar, el foco vuelve al plato que se abrió (teclado y lector de pantalla no se pierden).
    const opener = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        dismissRef.current()
        return
      }
      if (e.key !== 'Tab' || !dialogRef.current) return
      // Mientras la ficha está abierta, Tab da la vuelta dentro de ella.
      const focusable = [
        ...dialogRef.current.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      ]
      if (focusable.length === 0) return
      const first = focusable[0]
      const last = focusable[focusable.length - 1]
      const active = document.activeElement
      const inside = dialogRef.current.contains(active)
      if (e.shiftKey && (active === first || !inside || active === dialogRef.current)) {
        e.preventDefault()
        last.focus()
      } else if (!e.shiftKey && (active === last || !inside)) {
        e.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    document.body.style.overflow = 'hidden'
    dialogRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = ''
      if (opener && document.contains(opener)) opener.focus()
    }
  }, [])

  const unitCents = useMemo(() => {
    if (!product) return 0
    let total = product.price_usd_cents
    for (const g of product.option_groups) {
      for (const o of g.options) if (picked[g.id]?.includes(o.id)) total += o.price_delta_usd_cents
    }
    return total
  }, [product, picked])

  const missing = product?.option_groups.filter((g) => (picked[g.id]?.length ?? 0) < g.min_select) ?? []
  const totalCents = unitCents * qty

  function toggle(group: OptionGroup, optionId: string) {
    setPicked((prev) => {
      const current = prev[group.id] ?? []
      if (group.max_select === 1) return { ...prev, [group.id]: current[0] === optionId && group.min_select === 0 ? [] : [optionId] }
      if (current.includes(optionId)) return { ...prev, [group.id]: current.filter((id) => id !== optionId) }
      if (current.length >= group.max_select) return prev
      return { ...prev, [group.id]: [...current, optionId] }
    })
  }

  function add() {
    if (!product || missing.length) return
    const line = {
      product_id: product.id,
      name: product.name,
      unit_price_usd_cents: unitCents,
      quantity: qty,
      note: note.trim(),
      options: product.option_groups.flatMap((g) =>
        g.options
          .filter((o) => picked[g.id]?.includes(o.id))
          .map((o) => ({ group: g.name, id: o.id, name: o.name, price_delta_usd_cents: o.price_delta_usd_cents })),
      ),
    }
    dismiss(() => onAdd(line))
  }

  return (
    <div className={`sheet-backdrop ${closing ? 'closing' : ''}`} onClick={() => dismiss()}>
      <div
        className={`sheet ${closing ? 'closing' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={product?.name ?? 'Detalle del plato'}
        tabIndex={-1}
        ref={dialogRef}
        onClick={(e) => e.stopPropagation()}
        onAnimationEnd={(e) => {
          if (closing && e.target === e.currentTarget) afterClose.current()
        }}
      >
        <button className="sheet-close" onClick={() => dismiss()} aria-label="Cerrar">
          ×
        </button>

        {error && <p className="notice notice-closed">{error}</p>}
        {!product && !error && <div className="skeleton-row tall" aria-busy="true" />}

        {product && (
          <>
            <h2 className="sheet-title">{product.name}</h2>
            {product.description && <p className="sheet-desc">{product.description}</p>}
            <p className="product-prices">
              <span className="price-usd">{usd(product.price_usd_cents)}</span>
              <span className="price-bs">{bs(product.price_bs_cents)}</span>
            </p>

            {product.option_groups.map((g) => {
              const count = picked[g.id]?.length ?? 0
              const single = g.max_select === 1
              return (
                <fieldset key={g.id} className="option-group">
                  <legend>
                    <span>{g.name}</span>
                    <span className={`group-rule ${count < g.min_select ? 'pending' : ''}`}>
                      {g.required ? 'Obligatorio' : 'Opcional'}
                      {!single && ` · hasta ${g.max_select}`}
                    </span>
                  </legend>
                  {g.options.map((o) => {
                    const checked = picked[g.id]?.includes(o.id) ?? false
                    const full = !single && !checked && count >= g.max_select
                    return (
                      <label key={o.id} className={`option ${!o.is_available || full ? 'disabled' : ''}`}>
                        <input
                          type={single ? 'radio' : 'checkbox'}
                          name={g.id}
                          checked={checked}
                          disabled={!o.is_available || full}
                          onChange={() => toggle(g, o.id)}
                          onClick={() => single && checked && g.min_select === 0 && toggle(g, o.id)}
                        />
                        <span className="option-name">{o.name}</span>
                        {!o.is_available ? (
                          <span className="option-price">Agotado</span>
                        ) : (
                          o.price_delta_usd_cents > 0 && (
                            <span className="option-price">+{usd(o.price_delta_usd_cents)}</span>
                          )
                        )}
                      </label>
                    )
                  })}
                </fieldset>
              )
            })}

            <label className="note-field">
              Nota para la cocina
              <textarea
                maxLength={300}
                rows={2}
                placeholder="Ej.: bien tostada, sin cebolla"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>

            <div className="sheet-actions">
              <div className="stepper" aria-label="Cantidad">
                <button onClick={() => setQty((q) => Math.max(1, q - 1))} aria-label="Quitar uno" disabled={qty <= 1}>
                  −
                </button>
                <span aria-live="polite">{qty}</span>
                <button onClick={() => setQty((q) => Math.min(50, q + 1))} aria-label="Agregar uno">
                  +
                </button>
              </div>
              <button className="btn btn-brand add-btn" onClick={add} disabled={!product.is_available || missing.length > 0}>
                <span>{product.is_available ? (missing.length ? `Elige ${missing[0].name.toLowerCase()}` : 'Agregar') : 'Agotado'}</span>
                <span className="add-total">
                  {usd(totalCents)}
                  <small>{bs(toBsCents(totalCents, rateValue))}</small>
                </span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
