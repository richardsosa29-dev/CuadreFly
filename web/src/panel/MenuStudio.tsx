import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { bs, TAG_LABELS, toBsCents, usd } from '../lib/format'
import type { Storefront } from '../lib/types'
import {
  IconClose,
  IconDown,
  IconImage,
  IconPlus,
  IconSearch,
  IconSparkle,
  IconTrash,
  IconUp,
} from './icons'
import MenuImport from './MenuImport'
import './settings.css'

type Opt = { id?: string | null; name: string; price_delta_usd_cents: number; is_available: boolean }
type Group = { id?: string | null; name: string; min_select: number; max_select: number; options: Opt[] }
type Prod = {
  id: string
  category_id: string
  name: string
  description: string | null
  price_usd_cents: number
  cost_usd_cents: number | null
  image_url: string | null
  is_available: boolean
  tags: string[]
  position: number
  option_groups: Group[]
}
type Cat = { id: string; name: string; is_active: boolean; products: Prod[] }

// Borrador del formulario: los montos se editan como texto («4,50»).
type DOpt = { key: string; id?: string | null; name: string; extra: string; is_available: boolean }
type DGroup = { key: string; id?: string | null; name: string; min: number; max: number; options: DOpt[] }
type Draft = {
  id: string | null
  category_id: string
  name: string
  description: string
  price: string
  cost: string
  is_available: boolean
  tags: string[]
  groups: DGroup[]
  image_url: string | null
}

const uid = () => Math.random().toString(36).slice(2, 10)
const money = (c: number | null | undefined) => (c == null ? '' : (c / 100).toFixed(2).replace('.', ','))
function cents(text: string): number | null {
  const t = text.trim().replace(/\s/g, '')
  if (!t) return null
  // «1.234,50» o «1234.50»: la última coma o punto con 1–2 decimales es el separador decimal.
  const m = t.match(/^(\d{1,3}(?:[.,]\d{3})*|\d+)(?:[.,](\d{1,2}))?$/)
  if (!m) return NaN
  const whole = m[1].replace(/[.,]/g, '')
  return Number(whole) * 100 + Number((m[2] ?? '0').padEnd(2, '0'))
}

function toDraft(p: Prod | null, categoryId: string): Draft {
  return {
    id: p?.id ?? null,
    category_id: p?.category_id ?? categoryId,
    name: p?.name ?? '',
    description: p?.description ?? '',
    price: money(p?.price_usd_cents),
    cost: money(p?.cost_usd_cents),
    is_available: p?.is_available ?? true,
    tags: p?.tags ?? [],
    image_url: p?.image_url ?? null,
    groups: (p?.option_groups ?? []).map((g) => ({
      key: uid(),
      id: g.id,
      name: g.name,
      min: g.min_select,
      max: g.max_select,
      options: g.options.map((o) => ({
        key: uid(),
        id: o.id,
        name: o.name,
        extra: o.price_delta_usd_cents ? money(o.price_delta_usd_cents) : '',
        is_available: o.is_available,
      })),
    })),
  }
}

/** Editor del menú: categorías, platos con foto, precio, etiquetas y opciones. */
export default function MenuStudio({ slug }: { slug: string }) {
  const base = `/api/panel/${encodeURIComponent(slug)}`
  const [cats, setCats] = useState<Cat[] | null>(null)
  const [rate, setRate] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [editing, setEditing] = useState<Draft | null>(null)
  const [importing, setImporting] = useState(false)
  const [toast, setToast] = useState<string | null>(null)

  const load = useCallback(() => {
    api<Cat[]>(`${base}/catalog`, { auth: true })
      .then((c) => {
        setCats(c)
        setError(null)
        setSelected((s) => (s && c.some((x) => x.id === s) ? s : (c[0]?.id ?? null)))
      })
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar el menú.'))
  }, [base])

  useEffect(() => {
    load()
    api<Storefront>(`/api/public/stores/${encodeURIComponent(slug)}`)
      .then((s) => setRate(s.rate.value))
      .catch(() => {})
  }, [load, slug])

  useEffect(() => {
    if (!toast) return
    const t = window.setTimeout(() => setToast(null), 2600)
    return () => window.clearTimeout(t)
  }, [toast])

  const flash = (msg: string) => setToast(msg)
  const fail = (e: unknown) => flash(e instanceof ApiError ? e.message : 'No se pudo guardar. Intenta de nuevo.')

  const current = cats?.find((c) => c.id === selected) ?? null
  const q = query.trim().toLowerCase()
  const visible = useMemo(() => {
    if (!cats) return []
    if (q) return cats.flatMap((c) => c.products.filter((p) => p.name.toLowerCase().includes(q)))
    return current?.products ?? []
  }, [cats, current, q])

  const totals = useMemo(() => {
    const all = cats?.flatMap((c) => c.products) ?? []
    return { all: all.length, photos: all.filter((p) => p.image_url).length, off: all.filter((p) => !p.is_available).length }
  }, [cats])

  // --- Categorías ---------------------------------------------------------------

  async function addCategory(name: string) {
    try {
      const cat = await api<Cat>(`${base}/catalog/categories`, { method: 'POST', auth: true, body: JSON.stringify({ name }) })
      setCats((c) => [...(c ?? []), cat])
      setSelected(cat.id)
      flash(`Categoría «${cat.name}» creada.`)
    } catch (e) {
      fail(e)
    }
  }

  async function patchCategory(cat: Cat, patch: Partial<Pick<Cat, 'name' | 'is_active'>>) {
    try {
      const upd = await api<Cat>(`${base}/catalog/categories/${cat.id}`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify(patch),
      })
      setCats((c) => c?.map((x) => (x.id === upd.id ? upd : x)) ?? null)
    } catch (e) {
      fail(e)
    }
  }

  async function deleteCategory(cat: Cat) {
    if (cat.products.length) {
      flash('Mueve o borra sus platos antes de borrar la categoría.')
      return
    }
    if (!window.confirm(`¿Borrar la categoría «${cat.name}»?`)) return
    try {
      await api(`${base}/catalog/categories/${cat.id}`, { method: 'DELETE', auth: true })
      setCats((c) => c?.filter((x) => x.id !== cat.id) ?? null)
      setSelected(null)
      load()
    } catch (e) {
      fail(e)
    }
  }

  async function moveCategory(index: number, delta: number) {
    if (!cats) return
    const next = [...cats]
    const [item] = next.splice(index, 1)
    next.splice(index + delta, 0, item)
    setCats(next)
    try {
      await api(`${base}/catalog/categories/order`, { method: 'PUT', auth: true, body: JSON.stringify({ ids: next.map((c) => c.id) }) })
    } catch (e) {
      fail(e)
      load()
    }
  }

  // --- Platos -------------------------------------------------------------------

  async function moveProduct(cat: Cat, index: number, delta: number) {
    const list = [...cat.products]
    const [item] = list.splice(index, 1)
    list.splice(index + delta, 0, item)
    setCats((c) => c?.map((x) => (x.id === cat.id ? { ...x, products: list } : x)) ?? null)
    try {
      await api(`${base}/catalog/categories/${cat.id}/order`, {
        method: 'PUT',
        auth: true,
        body: JSON.stringify({ ids: list.map((p) => p.id) }),
      })
    } catch (e) {
      fail(e)
      load()
    }
  }

  async function toggleAvailable(p: Prod) {
    const value = !p.is_available
    replaceProduct({ ...p, is_available: value })
    try {
      await api(`${base}/products/${p.id}`, { method: 'PATCH', auth: true, body: JSON.stringify({ is_available: value }) })
    } catch (e) {
      replaceProduct(p)
      fail(e)
    }
  }

  function replaceProduct(p: Prod) {
    setCats(
      (c) =>
        c?.map((x) => {
          const without = x.products.filter((y) => y.id !== p.id)
          if (x.id !== p.category_id) return without.length === x.products.length ? x : { ...x, products: without }
          const exists = x.products.some((y) => y.id === p.id)
          return { ...x, products: exists ? x.products.map((y) => (y.id === p.id ? p : y)) : [...x.products, p] }
        }) ?? null,
    )
  }

  function removeProduct(id: string) {
    setCats((c) => c?.map((x) => ({ ...x, products: x.products.filter((p) => p.id !== id) })) ?? null)
  }

  if (error) return <p className="notice notice-closed">{error}</p>
  if (!cats) return <div className="skeleton-row tall" aria-busy="true" />

  return (
    <div className="studio">
      <section className="studio-hero">
        <div>
          <p className="eyebrow">
            <IconSparkle size={16} /> Tu carta
          </p>
          <h2>Menú y platos</h2>
          <p className="studio-stats">
            <span>
              <b>{totals.all}</b> platos
            </span>
            <span>
              <b>{totals.photos}</b> con foto
            </span>
            <span>
              <b>{totals.off}</b> agotados
            </span>
          </p>
        </div>
        <div className="studio-actions">
          <button type="button" className="btn btn-glass" onClick={() => setImporting((v) => !v)}>
            Importar desde Excel
          </button>
          <button
            type="button"
            className="btn btn-light"
            disabled={!cats.length}
            onClick={() => setEditing(toDraft(null, current?.id ?? cats[0].id))}
          >
            <IconPlus size={18} /> Nuevo plato
          </button>
        </div>
      </section>

      {importing && (
        <MenuImport
          slug={slug}
          onApplied={() => {
            load()
            flash('Menú importado.')
          }}
          onClose={() => setImporting(false)}
        />
      )}

      <div className="studio-grid">
        <aside className="card cat-list" aria-label="Categorías">
          <h3>Categorías</h3>
          <ul>
            {cats.map((c, i) => (
              <li key={c.id} className={c.id === selected && !q ? 'active' : ''}>
                <button
                  type="button"
                  className="cat-pick"
                  aria-pressed={c.id === selected && !q}
                  onClick={() => {
                    setSelected(c.id)
                    setQuery('')
                  }}
                >
                  <span className="cat-name">{c.name}</span>
                  {!c.is_active && <span className="pill muted">Oculta</span>}
                  <span className="cat-count">{c.products.length}</span>
                </button>
                <span className="cat-move">
                  <button type="button" className="icon-btn sm" disabled={i === 0} onClick={() => moveCategory(i, -1)} aria-label={`Subir ${c.name}`}>
                    <IconUp size={16} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn sm"
                    disabled={i === cats.length - 1}
                    onClick={() => moveCategory(i, 1)}
                    aria-label={`Bajar ${c.name}`}
                  >
                    <IconDown size={16} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
          <NewCategory onAdd={addCategory} />
        </aside>

        <section className="card products-pane">
          <div className="pane-head">
            {current && !q ? (
              <CategoryHeader cat={current} onPatch={(p) => patchCategory(current, p)} onDelete={() => deleteCategory(current)} />
            ) : (
              <h3>{q ? `Resultados para «${query.trim()}»` : 'Platos'}</h3>
            )}
            <label className="studio-search">
              <IconSearch size={18} />
              <span className="sr-only">Buscar plato</span>
              <input type="search" placeholder="Buscar plato" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
          </div>

          {visible.length === 0 ? (
            <div className="empty-soft">
              <IconImage size={28} />
              <p>{q ? 'Ningún plato coincide.' : cats.length ? 'Esta categoría no tiene platos todavía.' : 'Crea tu primera categoría, por ejemplo «Arepas».'}</p>
              {current && !q && (
                <button type="button" className="btn btn-primary" onClick={() => setEditing(toDraft(null, current.id))}>
                  <IconPlus size={18} /> Agregar plato
                </button>
              )}
            </div>
          ) : (
            <ul className="prod-list">
              {visible.map((p, i) => (
                <li key={p.id} className={p.is_available ? '' : 'off'}>
                  <button type="button" className="prod-main" onClick={() => setEditing(toDraft(p, p.category_id))}>
                    <Thumb name={p.name} url={p.image_url} />
                    <span className="prod-text">
                      <strong>{p.name}</strong>
                      {p.description && <small>{p.description}</small>}
                      <span className="prod-meta">
                        {p.tags.map((t) => (
                          <span key={t} className={`pill tag-${t}`}>
                            {TAG_LABELS[t] ?? t}
                          </span>
                        ))}
                        {p.option_groups.length > 0 && (
                          <span className="pill muted">
                            {p.option_groups.length} {p.option_groups.length === 1 ? 'grupo' : 'grupos'} de opciones
                          </span>
                        )}
                      </span>
                    </span>
                    <span className="prod-price">
                      <b>{usd(p.price_usd_cents)}</b>
                      {rate && <small>{bs(toBsCents(p.price_usd_cents, rate))}</small>}
                    </span>
                  </button>
                  <span className="prod-side">
                    <label className="avail">
                      <input type="checkbox" role="switch" className="toggle" checked={p.is_available} onChange={() => toggleAvailable(p)} />
                      <span>{p.is_available ? 'Disponible' : 'Agotado'}</span>
                    </label>
                    {!q && current && (
                      <span className="cat-move">
                        <button type="button" className="icon-btn sm" disabled={i === 0} onClick={() => moveProduct(current, i, -1)} aria-label={`Subir ${p.name}`}>
                          <IconUp size={16} />
                        </button>
                        <button
                          type="button"
                          className="icon-btn sm"
                          disabled={i === visible.length - 1}
                          onClick={() => moveProduct(current, i, 1)}
                          aria-label={`Bajar ${p.name}`}
                        >
                          <IconDown size={16} />
                        </button>
                      </span>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {editing && (
        <ProductDrawer
          key={editing.id ?? 'new'}
          base={base}
          draft={editing}
          cats={cats}
          rate={rate}
          onClose={() => setEditing(null)}
          onSaved={(p, msg) => {
            replaceProduct(p)
            flash(msg)
          }}
          onDeleted={(id) => {
            removeProduct(id)
            setEditing(null)
            flash('Plato borrado.')
          }}
        />
      )}

      <div className={`toast${toast ? ' show' : ''}`} role="status" aria-live="polite">
        {toast}
      </div>
    </div>
  )
}

function Thumb({ name, url, big }: { name: string; url: string | null; big?: boolean }) {
  return (
    <span className={`studio-thumb${big ? ' big' : ''}`} style={url ? { backgroundImage: `url(${url})` } : undefined} aria-hidden="true">
      {url ? '' : name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  )
}

function NewCategory({ onAdd }: { onAdd: (name: string) => Promise<void> }) {
  const [name, setName] = useState('')
  return (
    <form
      className="new-cat"
      onSubmit={async (e) => {
        e.preventDefault()
        if (!name.trim()) return
        await onAdd(name.trim())
        setName('')
      }}
    >
      <label className="sr-only" htmlFor="new-cat">
        Nueva categoría
      </label>
      <input id="new-cat" placeholder="Nueva categoría" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
      <button className="icon-btn" aria-label="Crear categoría" disabled={!name.trim()}>
        <IconPlus size={18} />
      </button>
    </form>
  )
}

function CategoryHeader({
  cat,
  onPatch,
  onDelete,
}: {
  cat: Cat
  onPatch: (p: Partial<Pick<Cat, 'name' | 'is_active'>>) => void
  onDelete: () => void
}) {
  const [name, setName] = useState(cat.name)
  useEffect(() => setName(cat.name), [cat.name])
  const save = () => {
    const n = name.trim()
    if (n && n !== cat.name) onPatch({ name: n })
    else setName(cat.name)
  }
  return (
    <div className="cat-head">
      <label className="sr-only" htmlFor="cat-name">
        Nombre de la categoría
      </label>
      <input
        id="cat-name"
        className="cat-title-input"
        value={name}
        maxLength={80}
        onChange={(e) => setName(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
      />
      <label className="avail">
        <input type="checkbox" role="switch" className="toggle" checked={cat.is_active} onChange={(e) => onPatch({ is_active: e.target.checked })} />
        <span>{cat.is_active ? 'Visible en la tienda' : 'Oculta'}</span>
      </label>
      <button type="button" className="icon-btn danger" onClick={onDelete} aria-label={`Borrar la categoría ${cat.name}`} title="Borrar categoría">
        <IconTrash size={18} />
      </button>
    </div>
  )
}

function ProductDrawer({
  base,
  draft: initial,
  cats,
  rate,
  onClose,
  onSaved,
  onDeleted,
}: {
  base: string
  draft: Draft
  cats: Cat[]
  rate: string | null
  onClose: () => void
  onSaved: (p: Prod, msg: string) => void
  onDeleted: (id: string) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const [d, setD] = useState<Draft>(initial)
  const [pendingFile, setPendingFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const isNew = d.id === null

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  useEffect(() => {
    if (!pendingFile) return
    const url = URL.createObjectURL(pendingFile)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [pendingFile])

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((x) => ({ ...x, [k]: v }))
  const setGroup = (key: string, fn: (g: DGroup) => DGroup) => setD((x) => ({ ...x, groups: x.groups.map((g) => (g.key === key ? fn(g) : g)) }))

  const price = cents(d.price)
  const cost = cents(d.cost)

  function validate(): string | null {
    if (!d.name.trim()) return 'Escribe el nombre del plato.'
    if (price === null || Number.isNaN(price)) return 'Escribe un precio válido, por ejemplo 4,50.'
    if (Number.isNaN(cost)) return 'El costo no es un monto válido.'
    for (const g of d.groups) {
      if (!g.name.trim()) return 'Cada grupo de opciones necesita un nombre, por ejemplo «Tipo de masa».'
      if (!g.options.length) return `«${g.name}» necesita al menos una opción.`
      for (const o of g.options) {
        if (!o.name.trim()) return `Hay una opción sin nombre en «${g.name}».`
        if (Number.isNaN(cents(o.extra))) return `El precio extra de «${o.name}» no es válido.`
      }
    }
    return null
  }

  async function uploadPhoto(productId: string, file: File): Promise<Prod> {
    const form = new FormData()
    form.append('file', file)
    return api<Prod>(`${base}/catalog/products/${productId}/image`, { method: 'POST', auth: true, body: form })
  }

  async function onPickPhoto(file: File | undefined) {
    if (!file) return
    if (isNew) {
      setPendingFile(file)
      return
    }
    setUploading(true)
    setProblem(null)
    try {
      const p = await uploadPhoto(d.id!, file)
      set('image_url', p.image_url)
      onSaved(p, 'Foto actualizada.')
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'No pudimos subir la foto.')
    } finally {
      setUploading(false)
    }
  }

  async function removePhoto() {
    if (isNew) {
      setPendingFile(null)
      setPreview(null)
      return
    }
    try {
      const p = await api<Prod>(`${base}/catalog/products/${d.id}/image`, { method: 'DELETE', auth: true })
      set('image_url', null)
      onSaved(p, 'Foto quitada.')
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'No pudimos quitar la foto.')
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const msg = validate()
    if (msg) {
      setProblem(msg)
      return
    }
    setBusy(true)
    setProblem(null)
    const body = {
      category_id: d.category_id,
      name: d.name.trim(),
      description: d.description.trim() || null,
      price_usd_cents: price,
      cost_usd_cents: cost,
      is_available: d.is_available,
      tags: d.tags,
      option_groups: d.groups.map((g) => ({
        id: g.id ?? null,
        name: g.name.trim(),
        min_select: Math.min(g.min, g.options.length),
        max_select: Math.max(1, Math.min(g.max, g.options.length)),
        options: g.options.map((o) => ({
          id: o.id ?? null,
          name: o.name.trim(),
          price_delta_usd_cents: cents(o.extra) ?? 0,
          is_available: o.is_available,
        })),
      })),
    }
    try {
      let p = await api<Prod>(isNew ? `${base}/catalog/products` : `${base}/catalog/products/${d.id}`, {
        method: isNew ? 'POST' : 'PUT',
        auth: true,
        body: JSON.stringify(body),
      })
      if (isNew && pendingFile) p = await uploadPhoto(p.id, pendingFile).catch(() => p)
      onSaved(p, isNew ? `«${p.name}» ya está en tu menú.` : 'Cambios guardados.')
      onClose()
    } catch (err) {
      setProblem(err instanceof ApiError ? err.message : 'No pudimos guardar el plato.')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!d.id || !window.confirm(`¿Borrar «${d.name}»? Los pedidos anteriores no cambian.`)) return
    setBusy(true)
    try {
      await api(`${base}/catalog/products/${d.id}`, { method: 'DELETE', auth: true })
      onDeleted(d.id)
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'No pudimos borrar el plato.')
      setBusy(false)
    }
  }

  const photo = preview ?? d.image_url

  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-labelledby="drawer-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <form className="drawer-panel" onSubmit={submit} noValidate>
        <header className="drawer-head">
          <h2 id="drawer-title">{isNew ? 'Nuevo plato' : d.name || 'Editar plato'}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            <IconClose />
          </button>
        </header>

        <div className="drawer-body">
          <div className="photo-field">
            <div className={`photo-drop${photo ? ' has-photo' : ''}`} style={photo ? { backgroundImage: `url(${photo})` } : undefined}>
              {!photo && (
                <span>
                  <IconImage size={28} />
                  Foto del plato
                </span>
              )}
              {uploading && <span className="photo-busy">Subiendo…</span>}
            </div>
            <div className="photo-actions">
              <button type="button" className="btn btn-outline small" onClick={() => fileRef.current?.click()} disabled={uploading}>
                {photo ? 'Cambiar foto' : 'Subir foto'}
              </button>
              {photo && (
                <button type="button" className="link-btn" onClick={removePhoto}>
                  Quitar
                </button>
              )}
              <small className="hint">JPG, PNG o WebP, hasta 5 MB. Se recorta cuadrada.</small>
              <input
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                hidden
                onChange={(e) => {
                  onPickPhoto(e.target.files?.[0])
                  e.target.value = ''
                }}
              />
            </div>
          </div>

          <label className="field">
            <span>Nombre</span>
            <input value={d.name} maxLength={120} onChange={(e) => set('name', e.target.value)} placeholder="Ej.: Reina pepiada" />
          </label>
          <label className="field">
            <span>Descripción</span>
            <textarea
              rows={2}
              maxLength={500}
              value={d.description}
              onChange={(e) => set('description', e.target.value)}
              placeholder="Lo que lleva, en pocas palabras"
            />
          </label>

          <div className="field-row">
            <label className="field">
              <span>Precio en $</span>
              <input inputMode="decimal" value={d.price} onChange={(e) => set('price', e.target.value)} placeholder="0,00" />
              <small className="hint">
                {rate && price !== null && !Number.isNaN(price) ? `≈ ${bs(toBsCents(price, rate))} a la tasa de hoy` : 'Los Bs se calculan solos'}
              </small>
            </label>
            <label className="field">
              <span>Costo (opcional)</span>
              <input inputMode="decimal" value={d.cost} onChange={(e) => set('cost', e.target.value)} placeholder="0,00" />
              <small className="hint">
                {price && cost !== null && !Number.isNaN(cost) && price > 0
                  ? `Margen ${Math.round(((price - cost) / price) * 100)} %`
                  : 'Solo lo ves tú'}
              </small>
            </label>
          </div>

          <div className="field-row">
            <label className="field">
              <span>Categoría</span>
              <select value={d.category_id} onChange={(e) => set('category_id', e.target.value)}>
                {cats.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field avail-field">
              <span>Disponibilidad</span>
              <span className="avail">
                <input type="checkbox" role="switch" className="toggle" checked={d.is_available} onChange={(e) => set('is_available', e.target.checked)} />
                <span>{d.is_available ? 'Disponible' : 'Agotado'}</span>
              </span>
            </label>
          </div>

          <fieldset className="field">
            <legend>Etiquetas</legend>
            <div className="chip-set">
              {Object.entries(TAG_LABELS).map(([k, label]) => (
                <button
                  type="button"
                  key={k}
                  className={`chip-toggle tag-${k}`}
                  aria-pressed={d.tags.includes(k)}
                  onClick={() => set('tags', d.tags.includes(k) ? d.tags.filter((t) => t !== k) : [...d.tags, k])}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>

          <section className="groups">
            <div className="groups-head">
              <h3>Opciones</h3>
              <small className="hint">Tipo de masa, extras, tamaño… El cliente las elige al pedir.</small>
            </div>
            {d.groups.map((g) => (
              <div key={g.key} className="group-card">
                <div className="group-top">
                  <input
                    className="group-name"
                    aria-label="Nombre del grupo"
                    placeholder="Ej.: Tipo de masa"
                    value={g.name}
                    maxLength={80}
                    onChange={(e) => setGroup(g.key, (x) => ({ ...x, name: e.target.value }))}
                  />
                  <button
                    type="button"
                    className="icon-btn danger"
                    aria-label={`Quitar el grupo ${g.name}`}
                    onClick={() => setD((x) => ({ ...x, groups: x.groups.filter((y) => y.key !== g.key) }))}
                  >
                    <IconTrash size={18} />
                  </button>
                </div>
                <div className="group-rules">
                  <label className="avail">
                    <input
                      type="checkbox"
                      role="switch"
                      className="toggle"
                      checked={g.min > 0}
                      onChange={(e) => setGroup(g.key, (x) => ({ ...x, min: e.target.checked ? 1 : 0 }))}
                    />
                    <span>Obligatorio</span>
                  </label>
                  <label className="max-pick">
                    Puede elegir hasta
                    <select
                      value={Math.min(g.max, Math.max(1, g.options.length))}
                      onChange={(e) => setGroup(g.key, (x) => ({ ...x, max: Number(e.target.value) }))}
                    >
                      {Array.from({ length: Math.max(1, g.options.length) }, (_, i) => i + 1).map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
                <ul className="opt-list">
                  {g.options.map((o) => (
                    <li key={o.key} className={o.is_available ? '' : 'off'}>
                      <input
                        aria-label="Opción"
                        placeholder="Ej.: Maíz blanco"
                        value={o.name}
                        maxLength={80}
                        onChange={(e) =>
                          setGroup(g.key, (x) => ({ ...x, options: x.options.map((y) => (y.key === o.key ? { ...y, name: e.target.value } : y)) }))
                        }
                      />
                      <span className="extra">
                        +$
                        <input
                          aria-label={`Precio extra de ${o.name || 'la opción'}`}
                          inputMode="decimal"
                          placeholder="0,00"
                          value={o.extra}
                          onChange={(e) =>
                            setGroup(g.key, (x) => ({
                              ...x,
                              options: x.options.map((y) => (y.key === o.key ? { ...y, extra: e.target.value } : y)),
                            }))
                          }
                        />
                      </span>
                      <input
                        type="checkbox"
                        role="switch"
                        className="toggle"
                        aria-label={`${o.name || 'Opción'} disponible`}
                        checked={o.is_available}
                        onChange={(e) =>
                          setGroup(g.key, (x) => ({
                            ...x,
                            options: x.options.map((y) => (y.key === o.key ? { ...y, is_available: e.target.checked } : y)),
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="icon-btn sm"
                        aria-label={`Quitar ${o.name || 'opción'}`}
                        onClick={() => setGroup(g.key, (x) => ({ ...x, options: x.options.filter((y) => y.key !== o.key) }))}
                      >
                        <IconClose size={16} />
                      </button>
                    </li>
                  ))}
                </ul>
                <button
                  type="button"
                  className="link-btn add-opt"
                  onClick={() =>
                    setGroup(g.key, (x) => ({ ...x, options: [...x.options, { key: uid(), name: '', extra: '', is_available: true }] }))
                  }
                >
                  <IconPlus size={16} /> Agregar opción
                </button>
              </div>
            ))}
            <button
              type="button"
              className="btn btn-outline add-group"
              onClick={() =>
                setD((x) => ({
                  ...x,
                  groups: [...x.groups, { key: uid(), name: '', min: 0, max: 1, options: [{ key: uid(), name: '', extra: '', is_available: true }] }],
                }))
              }
            >
              <IconPlus size={18} /> Agregar grupo de opciones
            </button>
          </section>
        </div>

        <footer className="drawer-foot">
          {problem && (
            <p className="form-error" role="alert">
              {problem}
            </p>
          )}
          <div className="drawer-buttons">
            {!isNew && (
              <button type="button" className="btn btn-danger-ghost" onClick={remove} disabled={busy}>
                <IconTrash size={18} /> Borrar
              </button>
            )}
            <span className="spacer" />
            <button type="button" className="btn btn-outline" onClick={onClose}>
              Cancelar
            </button>
            <button className="btn btn-primary" disabled={busy}>
              {busy ? 'Guardando…' : isNew ? 'Crear plato' : 'Guardar'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
