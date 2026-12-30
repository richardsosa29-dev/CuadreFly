import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { api, ApiError } from '../lib/api'
import { BreakdownList, type Breakdown } from '../lib/Breakdown'
import DeliveryMap from '../lib/DeliveryMap'
import { bs, usd } from '../lib/format'
import { km, type LatLng, type Line } from '../lib/geo'
import type { MapFeature, Ring } from '../lib/MapCanvas'
import { cents, money, Toggle } from './fields'

type Kind = 'blocked' | 'surcharge' | 'dead_zone'
type Rule = { name: string; kind: Kind; surcharge_usd_cents: number; return_pct: number }
type Feature = { type: 'Feature'; properties: Rule; geometry: { type: 'Polygon'; coordinates: Ring[] } }
type Config = {
  mode: 'zones' | 'route'
  store: LatLng | null
  base_fee_usd_cents: number
  min_fee_usd_cents: number
  included_km: number
  cost_per_km_usd_cents: number
  cost_per_min_usd_cents: number
  max_delivery_radius_km: number
  commercial_subsidy_usd_cents: number
  rain_active: boolean
  rain_surcharge_pct: number
  night_surcharge_pct: number
  night_from: string
  night_to: string
  surge_enabled: boolean
  surge_from_orders: number
  surge_max_pct: number
  zones: { type: 'FeatureCollection'; features: Feature[] }
}
type Preview = {
  covered: boolean
  problem: string | null
  distance_km: number | null
  duration_min: number | null
  estimated: boolean
  route: Line | null
  fee_usd_cents: number | null
  fee_bs_cents: number | null
  breakdown: Breakdown | null
  hexagon: MapFeature
}
type Demand = { type: 'FeatureCollection'; features: MapFeature[] }

const MONEY = [
  ['base_fee_usd_cents', 'Tarifa base'],
  ['cost_per_km_usd_cents', 'Por km adicional'],
  ['cost_per_min_usd_cents', 'Por minuto'],
  ['min_fee_usd_cents', 'Tarifa mínima'],
  ['commercial_subsidy_usd_cents', 'Lo que pones tú'],
] as const
const NUMBERS = [
  ['included_km', 'Km incluidos en la base'],
  ['max_delivery_radius_km', 'Radio máximo'],
] as const
const KINDS: Record<Kind, string> = {
  surcharge: 'Cobra un recargo',
  dead_zone: 'Compensa el regreso',
  blocked: 'No se entrega',
}

// Los montos y km se escriben con coma; el resto se edita tal cual.
type Texts = Record<(typeof MONEY)[number][0] | (typeof NUMBERS)[number][0], string>
type ZoneDraft = { id: number; name: string; kind: Kind; amount: string; returnPct: number; rings: Ring[] }
type Draft = Omit<Config, keyof Texts | 'zones'> & { texts: Texts; zones: ZoneDraft[] }

// Sin local marcado, el mapa abre en Caracas.
const CARACAS: LatLng = { lat: 10.4906, lng: -66.8636 }
let seq = 0
const orders = (n: number) => `${n} ${n === 1 ? 'pedido' : 'pedidos'}`

function toDraft(c: Config): Draft {
  const { zones, ...rest } = c
  const texts = {} as Texts
  for (const [k] of MONEY) texts[k] = money(c[k])
  for (const [k] of NUMBERS) texts[k] = String(c[k]).replace('.', ',')
  return {
    ...rest,
    night_from: c.night_from.slice(0, 5),
    night_to: c.night_to.slice(0, 5),
    texts,
    zones: zones.features.map((f) => ({
      id: ++seq,
      name: f.properties.name,
      kind: f.properties.kind,
      amount: money(f.properties.surcharge_usd_cents),
      returnPct: f.properties.return_pct,
      rings: f.geometry.coordinates,
    })),
  }
}

function toConfig(d: Draft): { config?: Config; problem?: string } {
  const { texts, zones, ...rest } = d
  const values = {} as Record<keyof Texts, number>
  for (const [k, label] of [...MONEY, ...NUMBERS]) {
    const isMoney = k.endsWith('cents')
    const n = isMoney ? cents(texts[k]) ?? 0 : Number(texts[k].trim().replace(',', '.') || NaN)
    if (!Number.isFinite(n) || n < 0) return { problem: `Revisa «${label}»: escribe un número como 1,50.` }
    values[k] = n
  }
  const features: Feature[] = []
  for (const z of zones) {
    const amount = cents(z.amount) ?? 0
    if (!z.name.trim()) return { problem: 'Hay una zona del mapa sin nombre.' }
    if (Number.isNaN(amount)) return { problem: `Revisa el recargo de «${z.name}».` }
    features.push({
      type: 'Feature',
      properties: { name: z.name.trim(), kind: z.kind, surcharge_usd_cents: z.kind === 'blocked' ? 0 : amount, return_pct: z.returnPct },
      geometry: { type: 'Polygon', coordinates: z.rings },
    })
  }
  return { config: { ...rest, ...values, zones: { type: 'FeatureCollection', features } } }
}

/** «Delivery por GPS»: pin del local, tarifa por distancia, polígonos con reglas y demanda por hexágonos. */
export default function DeliveryMapSettings({
  slug,
  storeName,
  visible,
  onMode,
}: {
  slug: string
  storeName: string
  visible: boolean
  onMode: (byRoute: boolean) => void
}) {
  const url = `/api/panel/${encodeURIComponent(slug)}/settings/delivery`
  const [draft, setDraft] = useState<Draft | null>(null)
  const [savedJson, setSavedJson] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  // El mapa se descarga la primera vez que se abre esta pestaña.
  const [opened, setOpened] = useState(visible)
  const [tool, setTool] = useState<'test' | 'store' | 'zone'>('test')
  const [test, setTest] = useState<LatLng | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [previewError, setPreviewError] = useState<string | null>(null)
  const [drawing, setDrawing] = useState<Ring>([])
  const [editing, setEditing] = useState<number | null>(null)
  const [showDemand, setShowDemand] = useState(false)
  const [demand, setDemand] = useState<Demand | null>(null)

  function load(c: Config) {
    const next = toDraft(c)
    setDraft(next)
    setSavedJson(JSON.stringify(toConfig(next).config))
    onMode(c.mode === 'route')
  }

  useEffect(() => {
    if (visible) setOpened(true)
  }, [visible])

  useEffect(() => {
    api<Config>(`${url}/pricing`, { auth: true })
      .then(load)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar los ajustes.'))
  }, [url])

  const built = useMemo(() => (draft ? toConfig(draft) : null), [draft])
  const json = built?.config ? JSON.stringify(built.config) : null
  const dirty = Boolean(built?.problem) || (json !== null && json !== savedJson)

  // Cuánto costaría hasta el punto de prueba, con lo que hay en pantalla.
  useEffect(() => {
    if (!test || !json || !JSON.parse(json).store) return
    let alive = true
    const timer = window.setTimeout(() => {
      api<Preview>(`${url}/preview`, { method: 'POST', auth: true, body: `{"config":${json},"dropoff":${JSON.stringify(test)}}` })
        .then((p) => {
          if (!alive) return
          setPreview(p)
          setPreviewError(null)
        })
        .catch((e) => alive && setPreviewError(e instanceof ApiError ? e.message : 'No pudimos calcular.'))
    }, 400)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [url, json, test])

  const store = draft?.store ?? null
  const radius = built?.config?.max_delivery_radius_km ?? null
  useEffect(() => {
    if (!showDemand || !store || !radius || radius < 0.5 || radius > 30) return
    let alive = true
    const timer = window.setTimeout(() => {
      api<Demand>(`${url}/demand?lat=${store.lat}&lng=${store.lng}&radius_km=${radius}`, { auth: true })
        .then((d) => alive && setDemand(d))
        .catch((e) => alive && setError(e instanceof ApiError ? e.message : 'No pudimos cargar la demanda.'))
    }, 300)
    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [url, showDemand, store?.lat, store?.lng, radius])

  const polygons = useMemo<MapFeature[]>(
    () =>
      (draft?.zones ?? []).map((z) => ({
        type: 'Feature',
        properties: { name: z.name, kind: z.kind },
        geometry: { type: 'Polygon', coordinates: z.rings },
      })),
    [draft?.zones],
  )
  const hexagons = useMemo<Demand | null>(() => {
    if (!showDemand || !demand) return null
    const here = preview?.hexagon
    return here
      ? { ...demand, features: [...demand.features, { ...here, properties: { ...here.properties, here: 1 } }] }
      : demand
  }, [showDemand, demand, preview])
  const edited = draft?.zones.find((z) => z.id === editing) ?? null
  const vertices = useMemo<Ring | null>(
    () => (tool === 'zone' ? drawing : edited ? edited.rings[0].slice(0, -1) : null),
    [tool, drawing, edited],
  )

  if (!draft) return error ? <p className="notice notice-closed">{error}</p> : <div className="skeleton-row tall" aria-busy="true" />

  const patch = (p: Partial<Draft>) => {
    setStatus(null)
    setDraft((d) => (d ? { ...d, ...p } : d))
  }
  const setZone = (id: number, p: Partial<ZoneDraft>) => patch({ zones: draft.zones.map((z) => (z.id === id ? { ...z, ...p } : z)) })

  function onMapClick(p: LatLng) {
    if (tool === 'store') {
      patch({ store: p })
      setTool('test')
    } else if (tool === 'zone') setDrawing((r) => (r.length < 100 ? [...r, [p.lng, p.lat]] : r))
    else if (draft?.store) setTest(p)
  }

  function onVertices(ring: Ring) {
    if (tool === 'zone') setDrawing(ring)
    else if (edited && ring.length >= 3) setZone(edited.id, { rings: [[...ring, ring[0]], ...edited.rings.slice(1)] })
  }

  function finishZone() {
    if (drawing.length < 3 || !draft) return
    const id = ++seq
    patch({
      zones: [...draft.zones, { id, name: `Zona ${draft.zones.length + 1}`, kind: 'surcharge', amount: '1,00', returnPct: 50, rings: [[...drawing, drawing[0]]] }],
    })
    setDrawing([])
    setTool('test')
    setEditing(id)
  }

  async function save(e: FormEvent) {
    e.preventDefault()
    setError(null)
    setStatus(null)
    if (!built?.config) {
      setError(built?.problem ?? null)
      return
    }
    setSaving(true)
    try {
      load(await api<Config>(`${url}/pricing`, { method: 'PUT', auth: true, body: JSON.stringify(built.config) }))
      setEditing(null)
      setStatus(built.config.mode === 'route' ? 'Guardado. La tienda ya cobra por distancia.' : 'Guardado. La tienda sigue cobrando por zonas.')
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No se pudo guardar.')
    } finally {
      setSaving(false)
    }
  }

  const cell = demand?.features.find((f) => f.properties.h3 === preview?.hexagon.properties.h3)
  const totalOrders = demand?.features.reduce((n, f) => n + Number(f.properties.total), 0) ?? 0
  const pct = (field: 'rain_surcharge_pct' | 'night_surcharge_pct' | 'surge_max_pct', label: string) => (
    <label className="field">
      <span>{label}</span>
      <span className="input-suffix">
        <input type="number" inputMode="numeric" min={0} max={100} value={draft[field]} onChange={(e) => patch({ [field]: Number(e.target.value) })} />
        %
      </span>
    </label>
  )

  return (
    <form className="geo" onSubmit={save} noValidate>
      <div className="geo-map">
        <div className="seg" role="group" aria-label="Qué haces al tocar el mapa">
          <button type="button" aria-pressed={tool === 'test'} onClick={() => setTool('test')}>
            Probar tarifa
          </button>
          <button type="button" aria-pressed={tool === 'store'} onClick={() => setTool('store')}>
            Ubicar local
          </button>
          <button
            type="button"
            aria-pressed={tool === 'zone'}
            onClick={() => {
              setEditing(null)
              setTool('zone')
            }}
          >
            Dibujar zona
          </button>
        </div>
        {opened && (
          <DeliveryMap
            className="tall"
            label="Mapa de tu área de delivery"
            center={store ?? CARACAS}
            store={store && { at: store, name: storeName, color: '#d1310f' }}
            onStoreMove={(p) => patch({ store: p })}
            pin={test}
            onClick={onMapClick}
            route={preview?.covered ? preview.route : null}
            estimated={preview?.estimated}
            polygons={polygons}
            vertices={vertices}
            onVertices={onVertices}
            hexagons={hexagons}
            radiusKm={radius}
            fitKey={store ? 'local' : undefined}
          />
        )}
        {tool === 'zone' ? (
          <div className="geo-result">
            <p>Toca el mapa para marcar las esquinas de la zona. Llevas {drawing.length}.</p>
            <div className="geo-buttons">
              <button type="button" className="btn btn-primary small" disabled={drawing.length < 3} onClick={finishZone}>
                Terminar zona
              </button>
              <button type="button" className="btn btn-outline small" disabled={!drawing.length} onClick={() => setDrawing((r) => r.slice(0, -1))}>
                Quitar la última
              </button>
              <button
                type="button"
                className="btn btn-ghost small"
                onClick={() => {
                  setDrawing([])
                  setTool('test')
                }}
              >
                Cancelar
              </button>
            </div>
          </div>
        ) : (
          <div className="geo-result" role="status">
            {!store || tool === 'store' ? (
              <p>Toca el mapa donde queda tu local, o arrastra su pin.</p>
            ) : previewError ? (
              <p className="form-error">{previewError}</p>
            ) : !test || !preview ? (
              <p>Toca cualquier punto del mapa para ver cuánto costaría el delivery hasta ahí.</p>
            ) : !preview.covered ? (
              <p>
                <strong>Sin cobertura.</strong> Un cliente en este punto solo puede pedir pick-up.
              </p>
            ) : (
              <>
                <p className="dropoff-fee">
                  <strong>{usd(preview.fee_usd_cents ?? 0)}</strong>
                  <span>{bs(preview.fee_bs_cents ?? 0)}</span>
                </p>
                <p className="hint">
                  {km(preview.distance_km ?? 0)} y {preview.duration_min} min{preview.estimated ? ', distancia estimada' : ' por calles'}
                </p>
                {preview.breakdown && <BreakdownList b={preview.breakdown} />}
              </>
            )}
            {showDemand && cell && test && (
              <p className="hint">
                En este hexágono: {orders(Number(cell.properties.total))} en 30 días, {String(cell.properties.active)} abiertos ahora.
              </p>
            )}
          </div>
        )}
        <Toggle
          checked={showDemand}
          onChange={setShowDemand}
          label="Vista Hexágonos H3 / Demanda"
          hint={
            showDemand && demand
              ? totalOrders
                ? `${orders(totalOrders)} con GPS en 30 días. Más rojo, más pedidos.`
                : 'Todavía no hay pedidos con GPS. Los hexágonos se pintan a medida que lleguen.'
              : 'De dónde te piden, en celdas de unos 0,7 km².'
          }
        />
      </div>

      <div className="geo-panel">
        <section className="card-section">
          <Toggle
            checked={draft.mode === 'route'}
            onChange={(v) => patch({ mode: v ? 'route' : 'zones' })}
            label="Cobrar por distancia"
            hint={draft.mode === 'route' ? 'El cliente marca su ubicación y ve el precio de su ruta.' : 'Apagado: la tienda cobra por zonas.'}
          />
        </section>

        <section className="card-section">
          <h3>Tarifa</h3>
          <div className="geo-fields">
            {MONEY.map(([k, label]) => (
              <label className="field" key={k}>
                <span>{label}</span>
                <span className="input-prefix">
                  $
                  <input inputMode="decimal" value={draft.texts[k]} placeholder="0,00" onChange={(e) => patch({ texts: { ...draft.texts, [k]: e.target.value } })} />
                </span>
              </label>
            ))}
            {NUMBERS.map(([k, label]) => (
              <label className="field" key={k}>
                <span>{label}</span>
                <span className="input-suffix">
                  <input inputMode="decimal" value={draft.texts[k]} onChange={(e) => patch({ texts: { ...draft.texts, [k]: e.target.value } })} />
                  km
                </span>
              </label>
            ))}
          </div>
        </section>

        <section className="card-section">
          <h3>Recargos</h3>
          <Toggle checked={draft.rain_active} onChange={(v) => patch({ rain_active: v })} label="Está lloviendo" hint="Enciéndelo tú y apágalo cuando escampe." />
          {draft.rain_active && pct('rain_surcharge_pct', 'Recargo por lluvia')}
          <Toggle
            checked={draft.surge_enabled}
            onChange={(v) => patch({ surge_enabled: v })}
            label="Alta demanda"
            hint="Sube poco a poco si se juntan pedidos hacia la misma área."
          />
          {draft.surge_enabled && (
            <div className="geo-fields">
              <label className="field">
                <span>Desde pedidos abiertos</span>
                <input type="number" inputMode="numeric" min={1} max={200} value={draft.surge_from_orders} onChange={(e) => patch({ surge_from_orders: Number(e.target.value) })} />
              </label>
              {pct('surge_max_pct', 'Recargo máximo')}
            </div>
          )}
          <div className="geo-fields">
            {pct('night_surcharge_pct', 'Recargo nocturno')}
            <div className="geo-hours">
              <label className="field">
                <span>Desde</span>
                <input type="time" value={draft.night_from} onChange={(e) => patch({ night_from: e.target.value })} />
              </label>
              <label className="field">
                <span>Hasta</span>
                <input type="time" value={draft.night_to} onChange={(e) => patch({ night_to: e.target.value })} />
              </label>
            </div>
          </div>
        </section>

        <section className="card-section">
          <h3>Zonas del mapa</h3>
          {draft.zones.length === 0 && <p className="hint">Dibuja un área para cobrar un recargo o dejar de entregar ahí.</p>}
          <ul className="geo-zones">
            {draft.zones.map((z) => (
              <li key={z.id} data-kind={z.kind}>
                <label className="field">
                  <span>Nombre</span>
                  <input value={z.name} maxLength={80} onChange={(e) => setZone(z.id, { name: e.target.value })} />
                </label>
                <div className="geo-fields">
                  <label className="field">
                    <span>Regla</span>
                    <select value={z.kind} onChange={(e) => setZone(z.id, { kind: e.target.value as Kind })}>
                      {Object.entries(KINDS).map(([k, label]) => (
                        <option key={k} value={k}>
                          {label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {z.kind !== 'blocked' && (
                    <label className="field">
                      <span>Recargo</span>
                      <span className="input-prefix">
                        $
                        <input inputMode="decimal" value={z.amount} placeholder="0,00" onChange={(e) => setZone(z.id, { amount: e.target.value })} />
                      </span>
                    </label>
                  )}
                  {z.kind === 'dead_zone' && (
                    <label className="field">
                      <span>Del km de regreso</span>
                      <span className="input-suffix">
                        <input type="number" inputMode="numeric" min={0} max={100} value={z.returnPct} onChange={(e) => setZone(z.id, { returnPct: Number(e.target.value) })} />
                        %
                      </span>
                    </label>
                  )}
                </div>
                <div className="geo-buttons">
                  <button
                    type="button"
                    className="btn btn-outline small"
                    aria-pressed={editing === z.id}
                    onClick={() => {
                      setTool('test')
                      setEditing(editing === z.id ? null : z.id)
                    }}
                  >
                    {editing === z.id ? 'Listo' : 'Mover esquinas'}
                  </button>
                  <button type="button" className="btn btn-ghost small" aria-label={`Borrar ${z.name}`} onClick={() => patch({ zones: draft.zones.filter((x) => x.id !== z.id) })}>
                    Borrar
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>

        <div className="settings-actions sticky">
          <div className="settings-status" aria-live="polite">
            {error && <span className="form-error">{error}</span>}
            {status && !dirty && <span className="ok-text">{status}</span>}
            {dirty && !error && <span className="hint">Tienes cambios sin guardar.</span>}
          </div>
          <button className="btn btn-primary" disabled={!dirty || saving}>
            {saving ? 'Guardando…' : 'Guardar'}
          </button>
        </div>
      </div>
    </form>
  )
}
