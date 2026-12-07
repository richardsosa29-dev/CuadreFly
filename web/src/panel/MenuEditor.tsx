import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { usd } from '../lib/format'
import MenuImport from './MenuImport'
import { isManager, type Role } from './roles'

type PanelProduct = {
  id: string
  category_id: string
  name: string
  price_usd_cents: number
  is_available: boolean
  tags: string[]
}
type PanelCategory = { id: string; name: string; products: PanelProduct[] }

/** Menú del panel: cambiar precio en $ y disponibilidad. La tienda recalcula los Bs con la tasa del día. */
export default function MenuEditor({ slug, role }: { slug: string; role: Role }) {
  const manager = isManager(role)
  const [menu, setMenu] = useState<PanelCategory[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)

  const load = useCallback(() => {
    api<PanelCategory[]>(`/api/panel/${encodeURIComponent(slug)}/menu`, { auth: true })
      .then((m) => {
        setMenu(m)
        setError(null)
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar el menú.'))
  }, [slug])

  useEffect(() => {
    load()
  }, [load])

  function replace(updated: PanelProduct) {
    setMenu((prev) =>
      prev?.map((c) => ({ ...c, products: c.products.map((p) => (p.id === updated.id ? updated : p)) })) ?? null,
    )
  }

  if (error) return <p className="notice notice-closed">{error}</p>
  if (!menu) return <div className="skeleton-row tall" aria-busy="true" />

  return (
    <section className="menu-editor">
      <div className="menu-editor-head">
        <h2>Menú y productos</h2>
        <div className="menu-editor-actions">
          {manager && !importing && (
            <button type="button" className="btn btn-ghost" onClick={() => setImporting(true)}>
              Importar desde Excel
            </button>
          )}
          <a className="btn btn-ghost" href={`/t/${slug}`} target="_blank" rel="noreferrer">
            Ver tienda
          </a>
        </div>
      </div>
      {importing && <MenuImport slug={slug} onApplied={load} onClose={() => setImporting(false)} />}
      {menu.length === 0 && !importing && (
        <p className="empty">Todavía no hay platos. Usa «Importar desde Excel» para cargar el menú completo.</p>
      )}
      {menu.map((c) => (
        <div key={c.id} className="editor-category">
          <h3>{c.name}</h3>
          <ul>
            {c.products.map((p) => (
              <ProductRow key={p.id} slug={slug} product={p} canEditPrice={manager} onSaved={replace} />
            ))}
          </ul>
        </div>
      ))}
    </section>
  )
}

function ProductRow({
  slug,
  product,
  canEditPrice,
  onSaved,
}: {
  slug: string
  product: PanelProduct
  canEditPrice: boolean
  onSaved: (p: PanelProduct) => void
}) {
  const [price, setPrice] = useState(centsToInput(product.price_usd_cents))
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle')
  const [message, setMessage] = useState('')

  useEffect(() => setPrice(centsToInput(product.price_usd_cents)), [product.price_usd_cents])

  async function save(patch: Partial<Pick<PanelProduct, 'price_usd_cents' | 'is_available'>>) {
    setStatus('saving')
    try {
      const updated = await api<PanelProduct>(`/api/panel/${encodeURIComponent(slug)}/products/${product.id}`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify(patch),
      })
      onSaved(updated)
      setStatus('saved')
      window.setTimeout(() => setStatus((s) => (s === 'saved' ? 'idle' : s)), 1500)
    } catch (e) {
      setStatus('error')
      setMessage(e instanceof ApiError ? e.message : 'No se guardó.')
    }
  }

  function commitPrice() {
    const cents = inputToCents(price)
    if (cents === null) {
      setStatus('error')
      setMessage('Escribe un precio válido, por ejemplo 4,50')
      return
    }
    if (cents !== product.price_usd_cents) save({ price_usd_cents: cents })
    else setPrice(centsToInput(cents))
  }

  return (
    <li className={`editor-row ${product.is_available ? '' : 'unavailable'}`}>
      <span className="editor-name">{product.name}</span>
      {canEditPrice ? (
        <label className="price-input">
          <span aria-hidden="true">$</span>
          <input
            inputMode="decimal"
            aria-label={`Precio de ${product.name} en dólares`}
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            onBlur={commitPrice}
            onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
          />
        </label>
      ) : (
        <span className="price-readonly">{usd(product.price_usd_cents)}</span>
      )}
      <label className="switch">
        <input
          type="checkbox"
          checked={product.is_available}
          onChange={(e) => save({ is_available: e.target.checked })}
        />
        <span>{product.is_available ? 'Disponible' : 'Agotado'}</span>
      </label>
      <span className={`save-status ${status}`} role="status">
        {status === 'saving' && 'Guardando…'}
        {status === 'saved' && `Guardado · ${usd(product.price_usd_cents)}`}
        {status === 'error' && message}
      </span>
    </li>
  )
}

const centsToInput = (c: number) => (c / 100).toFixed(2).replace('.', ',')

function inputToCents(value: string): number | null {
  const clean = value.trim().replace(/\s|\$/g, '').replace(',', '.')
  if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null
  return Math.round(Number(clean) * 100)
}
