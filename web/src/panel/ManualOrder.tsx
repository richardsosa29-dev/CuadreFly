import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import type { CartLine } from '../lib/cart'
import CashTendered, { isCash, tendered } from '../lib/CashTendered'
import DropoffPicker from '../lib/DropoffPicker'
import { bs, usd } from '../lib/format'
import type { LatLng } from '../lib/geo'
import type { ProductCard, ProductDetail, Storefront } from '../lib/types'
import { draftItems, useQuote } from '../store/useQuote'
import { IconClose, IconMinus, IconPlus, IconSearch } from './icons'

/* Pedido que llega por teléfono o al mostrador: la caja lo carga y entra directo a «Nuevos».
   El total lo calcula el servidor con las mismas reglas de la tienda (precios, opciones, zonas). */

const METHODS = [
  ['efectivo_usd', 'Efectivo $'],
  ['efectivo_bs', 'Efectivo Bs'],
  ['pago_movil', 'Pago Móvil'],
  ['punto', 'Punto'],
  ['zelle', 'Zelle'],
] as const

type Method = (typeof METHODS)[number][0]

// En el mostrador no aplican el horario ni el pedido mínimo de la tienda en línea.
const IGNORED = new Set(['closed', 'below_minimum'])

export default function ManualOrder({
  slug,
  onClose,
  onCreated,
}: {
  slug: string
  onClose: () => void
  onCreated: (number: number) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [sf, setSf] = useState<Storefront | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [lines, setLines] = useState<CartLine[]>([])
  const [picking, setPicking] = useState<ProductDetail | null>(null)
  const [picks, setPicks] = useState<Record<string, string[]>>({})
  const [fulfillment, setFulfillment] = useState<'pickup' | 'delivery'>('pickup')
  const [zoneId, setZoneId] = useState('')
  const [address, setAddress] = useState('')
  const [pin, setPin] = useState<LatLng | null>(null)
  const [byZone, setByZone] = useState(false)
  const byMap = Boolean(sf?.store.gps) && !byZone
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [method, setMethod] = useState<Method>('efectivo_usd')
  const [cash, setCash] = useState('')
  const [notes, setNotes] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  useEffect(() => {
    api<Storefront>(`/api/public/stores/${encodeURIComponent(slug)}`)
      .then((s) => {
        setSf(s)
        if (!s.store.pickup_enabled && s.store.delivery_enabled) setFulfillment('delivery')
      })
      .catch((e) => setLoadError(e instanceof ApiError ? e.message : 'No pudimos cargar el menú.'))
  }, [slug])

  const { quote, error: quoteError, loading, refresh } = useQuote(slug, lines, {
    fulfillment,
    zone_id: fulfillment === 'delivery' && !byMap ? zoneId || null : null,
    dropoff: fulfillment === 'delivery' && byMap ? pin : null,
    scheduled_for: null,
    coupon_code: null,
  })
  const problems = (quote?.problems ?? []).filter((p) => !IGNORED.has(p.code))

  const categories = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (sf?.categories ?? [])
      .map((c) => ({ ...c, products: c.products.filter((p) => !q || p.name.toLowerCase().includes(q)) }))
      .filter((c) => c.products.length)
  }, [sf, search])

  const count = lines.reduce((n, l) => n + l.quantity, 0)

  function addLine(p: { id: string; name: string; price_usd_cents: number }, options: CartLine['options']) {
    const key = [p.id, ...options.map((o) => o.id).sort()].join('|')
    const unit = p.price_usd_cents + options.reduce((n, o) => n + o.price_delta_usd_cents, 0)
    setLines((ls) =>
      ls.some((l) => l.key === key)
        ? ls.map((l) => (l.key === key ? { ...l, quantity: Math.min(50, l.quantity + 1) } : l))
        : [...ls, { key, product_id: p.id, name: p.name, unit_price_usd_cents: unit, quantity: 1, options, note: '' }],
    )
  }

  function changeQty(key: string, delta: number) {
    setLines((ls) =>
      ls.flatMap((l) => {
        if (l.key !== key) return [l]
        const quantity = l.quantity + delta
        return quantity <= 0 ? [] : [{ ...l, quantity: Math.min(50, quantity) }]
      }),
    )
  }

  async function choose(p: ProductCard) {
    if (!p.is_available) return
    if (!p.has_options) {
      addLine(p, [])
      return
    }
    try {
      const d = await api<ProductDetail>(`/api/public/stores/${encodeURIComponent(slug)}/products/${p.id}`)
      const initial: Record<string, string[]> = {}
      for (const g of d.option_groups) {
        const first = g.options.find((o) => o.is_available)
        initial[g.id] = g.min_select >= 1 && g.max_select === 1 && first ? [first.id] : []
      }
      setPicks(initial)
      setPicking(d)
    } catch (e) {
      setProblem(e instanceof ApiError ? e.message : 'No pudimos abrir ese plato.')
    }
  }

  function toggle(groupId: string, optionId: string, max: number) {
    setPicks((all) => {
      const cur = all[groupId] ?? []
      if (cur.includes(optionId)) return { ...all, [groupId]: cur.filter((x) => x !== optionId) }
      if (max === 1) return { ...all, [groupId]: [optionId] }
      return cur.length >= max ? all : { ...all, [groupId]: [...cur, optionId] }
    })
  }

  const pickOk = picking?.option_groups.every((g) => {
    const n = (picks[g.id] ?? []).length
    return n >= g.min_select && n <= g.max_select
  })
  const pickExtra =
    picking?.option_groups.reduce(
      (n, g) => n + g.options.filter((o) => picks[g.id]?.includes(o.id)).reduce((m, o) => m + o.price_delta_usd_cents, 0),
      0,
    ) ?? 0

  function confirmPick() {
    if (!picking || !pickOk) return
    const options = picking.option_groups.flatMap((g) =>
      g.options
        .filter((o) => picks[g.id]?.includes(o.id))
        .map((o) => ({ group: g.name, id: o.id, name: o.name, price_delta_usd_cents: o.price_delta_usd_cents })),
    )
    addLine(picking, options)
    setPicking(null)
  }

  function validate(): string | null {
    if (!lines.length) return 'Agrega al menos un plato.'
    if (name.trim().length < 2) return 'Escribe el nombre del cliente.'
    if (!phone.trim()) return 'Escribe el teléfono del cliente.'
    if (fulfillment === 'delivery' && byMap && !pin) return 'Marca en el mapa la entrega.'
    if (fulfillment === 'delivery' && byMap && (loading || !quote)) return 'Estamos calculando el delivery. Intenta en un momento.'
    if (fulfillment === 'delivery' && !byMap && !zoneId) return 'Elige la zona del delivery.'
    if (fulfillment === 'delivery' && !address.trim()) return 'Escribe la dirección de entrega.'
    if (Number.isNaN(tendered(method, fulfillment === 'delivery', cash))) return 'Revisa con cuánto paga: escribe un monto como 20,00.'
    if (problems.length) return problems[0].message
    return null
  }

  async function submit(e: FormEvent) {
    e.preventDefault()
    const err = validate()
    setProblem(err)
    if (err) return
    setBusy(true)
    try {
      const order = await api<{ number: number }>(`/api/panel/${encodeURIComponent(slug)}/orders`, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({
          fulfillment,
          zone_id: fulfillment === 'delivery' && !byMap ? zoneId : null,
          dropoff: fulfillment === 'delivery' && byMap ? pin : null,
          delivery_token: quote?.delivery?.token ?? null,
          address: fulfillment === 'delivery' ? address : null,
          scheduled_for: null,
          coupon_code: null,
          items: draftItems(lines),
          customer: { name, phone },
          payment_method: method,
          cash_tendered_cents: tendered(method, fulfillment === 'delivery', cash) || null,
          notes: notes.trim() || null,
        }),
      })
      onCreated(order.number)
    } catch (err) {
      if (err instanceof ApiError && err.problems.some((p) => p.code === 'delivery_quote_expired')) refresh()
      setProblem(err instanceof ApiError ? err.message : 'No se pudo crear el pedido.')
      setBusy(false)
    }
  }

  const store = sf?.store

  return (
    <dialog
      ref={ref}
      className="drawer drawer-wide"
      aria-labelledby="manual-title"
      onCancel={(e) => {
        e.preventDefault()
        if (picking) setPicking(null)
        else onClose()
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <form className="drawer-panel" onSubmit={submit} noValidate>
        <header className="drawer-head">
          <h2 id="manual-title">Nuevo pedido</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            <IconClose />
          </button>
        </header>

        <div className="drawer-body manual">
          <section className="manual-menu" aria-label="Menú">
            {picking ? (
              <div className="manual-pick">
                <button type="button" className="btn btn-outline small" onClick={() => setPicking(null)}>
                  ‹ Volver al menú
                </button>
                <h3>{picking.name}</h3>
                {picking.option_groups.map((g) => (
                  <fieldset key={g.id} className="manual-group">
                    <legend>
                      {g.name}
                      <small>
                        {g.min_select >= 1 ? 'Obligatorio' : 'Opcional'}
                        {g.max_select > 1 ? ` · hasta ${g.max_select}` : ''}
                      </small>
                    </legend>
                    <div className="chip-set">
                      {g.options.map((o) => (
                        <button
                          key={o.id}
                          type="button"
                          className="chip-toggle"
                          aria-pressed={picks[g.id]?.includes(o.id) ?? false}
                          disabled={!o.is_available}
                          onClick={() => toggle(g.id, o.id, g.max_select)}
                        >
                          {o.name}
                          {o.price_delta_usd_cents > 0 && <small> +{usd(o.price_delta_usd_cents)}</small>}
                        </button>
                      ))}
                    </div>
                  </fieldset>
                ))}
                <button type="button" className="btn btn-primary" disabled={!pickOk} onClick={confirmPick}>
                  <IconPlus size={18} /> Agregar · {usd(picking.price_usd_cents + pickExtra)}
                </button>
              </div>
            ) : (
              <>
                <label className="studio-search">
                  <IconSearch size={18} />
                  <input
                    type="search"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Buscar plato"
                    aria-label="Buscar plato"
                  />
                </label>
                {loadError && <p className="form-error">{loadError}</p>}
                {!sf && !loadError && <div className="skeleton-row tall" aria-busy="true" />}
                {categories.map((c) => (
                  <div key={c.id} className="manual-cat">
                    <h3>{c.name}</h3>
                    <ul>
                      {c.products.map((p) => (
                        <li key={p.id}>
                          <button type="button" className="manual-product" onClick={() => choose(p)} disabled={!p.is_available}>
                            <span>
                              <b>{p.name}</b>
                              <small>{p.is_available ? (p.has_options ? 'Con opciones' : usd(p.price_usd_cents)) : 'Agotado'}</small>
                            </span>
                            {p.has_options && <small className="manual-price">{usd(p.price_usd_cents)}</small>}
                            <span className="manual-add" aria-hidden="true">
                              <IconPlus size={16} />
                            </span>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
                {sf && !categories.length && <p className="hint">Ningún plato coincide con «{search}».</p>}
              </>
            )}
          </section>

          <section className="manual-ticket" aria-label="Pedido">
            <div className="manual-card">
              <h3>
                Pedido <span className="count">{count}</span>
              </h3>
              {lines.length === 0 ? (
                <p className="hint">Toca los platos del menú para agregarlos.</p>
              ) : (
                <ul className="manual-lines">
                  {lines.map((l) => (
                    <li key={l.key}>
                      <span>
                        <b>{l.name}</b>
                        {l.options.length > 0 && <small>{l.options.map((o) => o.name).join(', ')}</small>}
                      </span>
                      <span className="manual-stepper">
                        <button type="button" onClick={() => changeQty(l.key, -1)} aria-label={`Quitar uno de ${l.name}`}>
                          <IconMinus size={16} />
                        </button>
                        <output aria-live="polite">{l.quantity}</output>
                        <button type="button" onClick={() => changeQty(l.key, 1)} aria-label={`Agregar uno de ${l.name}`}>
                          <IconPlus size={16} />
                        </button>
                      </span>
                      <span className="manual-line-total">{usd(l.unit_price_usd_cents * l.quantity)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="manual-card">
              <h3>Entrega</h3>
              {store?.delivery_enabled && store.pickup_enabled && (
                <div className="seg" role="group" aria-label="Tipo de entrega">
                  {(['pickup', 'delivery'] as const).map((m) => (
                    <button key={m} type="button" aria-pressed={fulfillment === m} onClick={() => setFulfillment(m)}>
                      {m === 'pickup' ? 'Pick-up' : 'Delivery'}
                    </button>
                  ))}
                </div>
              )}
              {fulfillment === 'delivery' && (
                <>
                  {store?.gps && byMap && (
                    <DropoffPicker
                      gps={store.gps}
                      store={{ name: store.name, color: store.brand_color, logo: store.logo_url }}
                      pin={pin}
                      onPin={setPin}
                      quote={quote}
                      loading={loading}
                      error={quoteError}
                      prepMinutes={store.prep_minutes}
                      forStaff
                      onMapError={() => store.zones.length > 0 && setByZone(true)}
                    />
                  )}
                  {store?.gps && store.zones.length > 0 && (
                    <button type="button" className="link-btn" onClick={() => setByZone(byMap)}>
                      {byMap ? 'Elegir la zona de una lista' : 'Marcar la entrega en el mapa'}
                    </button>
                  )}
                  {!byMap && (
                  <label className="field">
                    <span>Zona</span>
                    <select value={zoneId} onChange={(e) => setZoneId(e.target.value)}>
                      <option value="">Elige la zona</option>
                      {store?.zones.map((z) => (
                        <option key={z.id} value={z.id}>
                          {z.name} · {usd(z.fee_usd_cents)}
                        </option>
                      ))}
                    </select>
                  </label>
                  )}
                  <label className="field">
                    <span>Dirección</span>
                    <textarea rows={2} maxLength={300} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="Calle, edificio o casa y un punto de referencia" />
                  </label>
                </>
              )}
            </div>

            <div className="manual-card">
              <h3>Cliente y pago</h3>
              <div className="field-row">
                <label className="field">
                  <span>Nombre</span>
                  <input value={name} maxLength={120} autoComplete="off" onChange={(e) => setName(e.target.value)} />
                </label>
                <label className="field">
                  <span>Teléfono</span>
                  <input type="tel" inputMode="tel" value={phone} autoComplete="off" onChange={(e) => setPhone(e.target.value)} placeholder="0412-555-1234" />
                </label>
              </div>
              <div className="seg seg-wrap" role="group" aria-label="Forma de pago">
                {METHODS.map(([k, label]) => (
                  <button key={k} type="button" aria-pressed={method === k} onClick={() => { setMethod(k); setCash('') }}>
                    {label}
                  </button>
                ))}
              </div>
              {fulfillment === 'delivery' && isCash(method) && (
                <CashTendered method={method} label="¿Con cuánto paga?" value={cash} onChange={setCash} />
              )}
              <label className="field">
                <span>Nota para la cocina (opcional)</span>
                <input value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)} placeholder="Ej.: sin cebolla, retira a las 8" />
              </label>
            </div>
          </section>
        </div>

        <footer className="drawer-foot">
          {(problem || problems[0]) && (
            <p className="form-error" role="alert">
              {problem ?? problems[0].message}
            </p>
          )}
          <div className="drawer-buttons manual-foot">
            <span className={`manual-total ${loading ? 'is-loading' : ''}`}>
              <small>
                {count ? `${count} ${count === 1 ? 'plato' : 'platos'}` : 'Total'}
                {quote && quote.delivery_fee_usd_cents > 0 ? ` · delivery ${usd(quote.delivery_fee_usd_cents)}` : ''}
              </small>
              <b>{usd(quote?.total_usd_cents ?? 0)}</b>
              <small>{bs(quote?.total_bs_cents ?? 0)}</small>
            </span>
            <span className="spacer" />
            <button type="button" className="btn btn-outline" onClick={onClose}>
              Cancelar
            </button>
            <button className="btn btn-primary" disabled={busy || !lines.length}>
              {busy ? 'Creando…' : 'Crear pedido'}
            </button>
          </div>
        </footer>
      </form>
    </dialog>
  )
}
