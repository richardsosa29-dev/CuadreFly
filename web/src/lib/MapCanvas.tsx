import { useEffect, useRef } from 'react'
import {
  AttributionControl,
  LngLatBounds,
  Map as MapLibre,
  Marker,
  NavigationControl,
  setWorkerUrl,
  type GeoJSONSource,
} from 'maplibre-gl'
// Con «?url» va tal cual viene en la librería: si Vite lo vuelve a empacar, deja de funcionar.
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?url'
import 'maplibre-gl/dist/maplibre-gl.css'
import './map.css'
import { cuadreflyMapStyle, MAP_COLORS as C } from './cuadreflyMapStyle'
import { point, type DriverPosition, type LatLng, type Line } from './geo'

setWorkerUrl(workerUrl)

export type Ring = [number, number][]
export type MapFeature = { type: 'Feature'; properties: Record<string, unknown>; geometry: { type: 'Polygon'; coordinates: Ring[] } }

export type MapCanvasProps = {
  /** Qué muestra el mapa, para quien usa lector de pantalla. */
  label: string
  center: LatLng
  store?: { at: LatLng; name: string; color: string; logo?: string | null } | null
  onStoreMove?: (p: LatLng) => void
  pin?: LatLng | null
  onPin?: (p: LatLng) => void
  onClick?: (p: LatLng) => void
  route?: Line | null
  /** Ruta aproximada (línea recta): se dibuja punteada. */
  estimated?: boolean
  driver?: DriverPosition | null
  polygons?: MapFeature[]
  /** Vértices que se están dibujando o moviendo. */
  vertices?: Ring | null
  onVertices?: (ring: Ring) => void
  hexagons?: { type: 'FeatureCollection'; features: MapFeature[] } | null
  radiusKm?: number | null
  /** Al cambiar, la cámara encuadra el local, el pin, la ruta y la moto. */
  fitKey?: string
  /** El mapa ocupa la pantalla y no hay página que bajar: se mueve con un dedo. */
  oneFinger?: boolean
  onError?: () => void
}

const EMPTY = { type: 'FeatureCollection' as const, features: [] }
const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

const SPANISH = {
  'AttributionControl.ToggleAttribution': 'Ver créditos del mapa',
  'NavigationControl.ZoomIn': 'Acercar',
  'NavigationControl.ZoomOut': 'Alejar',
  'CooperativeGesturesHandler.WindowsHelpText': 'Usa Ctrl y la rueda para acercar el mapa',
  'CooperativeGesturesHandler.MacHelpText': 'Usa ⌘ y la rueda para acercar el mapa',
  'CooperativeGesturesHandler.MobileHelpText': 'Mueve el mapa con dos dedos',
}

/** Mapa de CuadreFly. Pesa: se carga solo cuando hace falta, a través de DeliveryMap. */
export default function MapCanvas(props: MapCanvasProps) {
  const box = useRef<HTMLDivElement>(null)
  const map = useRef<MapLibre | null>(null)
  const ready = useRef(false)
  const latest = useRef(props)
  latest.current = props
  const markers = useRef<{ store?: Marker; pin?: Marker; driver?: Marker; vertices: Marker[] }>({ vertices: [] })
  const lastFit = useRef<string | undefined>(undefined)

  useEffect(() => {
    let m: MapLibre
    try {
      m = new MapLibre({
        container: box.current!,
        style: cuadreflyMapStyle,
        center: [latest.current.center.lng, latest.current.center.lat],
        zoom: 13,
        maxZoom: 18,
        attributionControl: false,
        // En el teléfono, un dedo sigue bajando la página; el mapa se mueve con dos.
        cooperativeGestures: !latest.current.oneFinger,
        dragRotate: false,
        pitchWithRotate: false,
        locale: SPANISH,
      })
    } catch {
      // Sin WebGL2: quien usa el mapa ofrece otra forma de elegir.
      latest.current.onError?.()
      return
    }
    map.current = m
    m.touchZoomRotate.disableRotation()
    m.addControl(new AttributionControl({ compact: true }), 'bottom-right')
    m.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    m.on('click', (e) => {
      const p = point(e.lngLat.lat, e.lngLat.lng)
      latest.current.onClick?.(p)
      latest.current.onPin?.(p)
    })
    // Al tener el estilo, no los mosaicos: la ruta se ve aunque el fondo tarde o falle.
    m.on('style.load', () => {
      addLayers(m)
      ready.current = true
      paint()
    })
    // Los créditos de OpenStreetMap salen abiertos y a los 5 s se recogen en la «i»: en un mapa pequeño tapan los pines.
    const credits = window.setTimeout(() => {
      const el = box.current?.querySelector('.maplibregl-ctrl-attrib')
      el?.classList.remove('maplibregl-compact-show')
      el?.removeAttribute('open')
    }, 5000)
    const resize = new ResizeObserver(() => m.resize())
    resize.observe(box.current!)
    return () => {
      ready.current = false
      window.clearTimeout(credits)
      resize.disconnect()
      markers.current = { vertices: [] }
      map.current = null
      lastFit.current = undefined
      m.remove()
    }
  }, [])

  function paint() {
    const m = map.current
    if (!m || !ready.current) return
    const p = latest.current
    const set = (id: string, data: unknown) => (m.getSource(id) as GeoJSONSource).setData(data as never)
    set('hexagonos', p.hexagons ?? EMPTY)
    set('zonas', { type: 'FeatureCollection', features: p.polygons ?? [] })
    set('radio', p.radiusKm && p.store ? circle(p.store.at, p.radiusKm) : EMPTY)
    set('trazo', p.vertices && p.vertices.length > 1 ? feature('LineString', closed(p.vertices)) : EMPTY)
    set('ruta', p.route?.coordinates?.length ? feature('LineString', p.route.coordinates) : EMPTY)
    m.setPaintProperty('ruta', 'line-dasharray', p.estimated ? [1.2, 1.4] : undefined)
  }

  // --- Capas ---
  useEffect(paint, [props.hexagons, props.polygons, props.radiusKm, props.store?.at.lat, props.store?.at.lng, props.vertices, props.route, props.estimated])

  // --- Local ---
  const { store } = props
  useEffect(() => {
    const m = map.current
    if (!m) return
    markers.current.store?.remove()
    markers.current.store = undefined
    if (!store) return
    const el = document.createElement('div')
    el.className = 'map-store'
    el.style.setProperty('--pin', store.color)
    if (store.logo) {
      const img = document.createElement('img')
      img.src = store.logo
      img.alt = ''
      el.append(img)
    } else {
      el.textContent = store.name.charAt(0)
    }
    label(el, store.name)
    const draggable = Boolean(latest.current.onStoreMove)
    const marker = new Marker({ element: el, anchor: 'bottom', draggable }).setLngLat([store.at.lng, store.at.lat]).addTo(m)
    if (draggable) movable(marker, (p) => latest.current.onStoreMove?.(p))
    markers.current.store = marker
  }, [Boolean(store), store?.name, store?.color, store?.logo, Boolean(props.onStoreMove)])
  useEffect(() => {
    if (store) markers.current.store?.setLngLat([store.at.lng, store.at.lat])
  }, [store?.at.lat, store?.at.lng])

  // --- Pin del cliente ---
  const { pin } = props
  useEffect(() => {
    const m = map.current
    if (!m) return
    if (!pin) {
      markers.current.pin?.remove()
      markers.current.pin = undefined
      return
    }
    if (markers.current.pin) {
      markers.current.pin.setLngLat([pin.lng, pin.lat])
      return
    }
    const el = document.createElement('div')
    el.className = 'map-pin'
    el.innerHTML = PIN
    const draggable = Boolean(latest.current.onPin)
    label(el, draggable ? 'Pin de entrega. Muévelo con las flechas del teclado' : 'Punto de entrega')
    const marker = new Marker({ element: el, anchor: 'bottom', draggable }).setLngLat([pin.lng, pin.lat]).addTo(m)
    if (draggable) movable(marker, (p) => latest.current.onPin?.(p))
    markers.current.pin = marker
  }, [pin?.lat, pin?.lng])

  // --- Motorizado: se desliza de un punto al siguiente y gira por el lado corto ---
  const { driver } = props
  const shown = useRef<{ lat: number; lng: number; heading: number; at: number } | null>(null)
  useEffect(() => {
    const m = map.current
    if (!m) return
    if (!driver) {
      markers.current.driver?.remove()
      markers.current.driver = undefined
      shown.current = null
      return
    }
    let marker = markers.current.driver
    if (!marker) {
      const el = document.createElement('div')
      el.className = 'map-driver'
      el.innerHTML = MOTO
      label(el, 'Motorizado')
      marker = new Marker({ element: el }).setLngLat([driver.lng, driver.lat]).addTo(m)
      markers.current.driver = marker
    }
    const arrow = marker.getElement().querySelector<HTMLElement>('.map-driver-arrow')!
    const from = shown.current
    const place = (lat: number, lng: number, heading: number) => {
      marker.setLngLat([lng, lat])
      arrow.style.transform = `rotate(${heading}deg)`
      shown.current = { lat, lng, heading, at: from?.at ?? performance.now() }
    }
    const now = performance.now()
    if (driver.heading != null) arrow.hidden = false
    else if (!from) arrow.hidden = true
    if (!from || reduced()) {
      place(driver.lat, driver.lng, driver.heading ?? 0)
      shown.current!.at = now
      return
    }
    const turn = driver.heading == null ? 0 : ((driver.heading - from.heading + 540) % 360) - 180
    // Tarda lo mismo que tardó en llegar la posición: así no se detiene entre un aviso y otro.
    const span = Math.min(6000, Math.max(600, now - from.at))
    let frame = 0
    const step = (t: number) => {
      const k = Math.min(1, (t - now) / span)
      place(from.lat + (driver.lat - from.lat) * k, from.lng + (driver.lng - from.lng) * k, from.heading + turn * Math.min(1, k * 3))
      shown.current!.at = now
      if (k < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [driver?.lat, driver?.lng, driver?.heading, driver?.updated_at])

  // --- Vértices del polígono que se edita ---
  const { vertices } = props
  useEffect(() => {
    const m = map.current
    if (!m) return
    const shownVertices = markers.current.vertices
    if (vertices && vertices.length === shownVertices.length) {
      shownVertices.forEach((v, i) => v.setLngLat(vertices[i]))
      return
    }
    shownVertices.forEach((v) => v.remove())
    markers.current.vertices = (vertices ?? []).map(([lng, lat], i) => {
      const el = document.createElement('div')
      el.className = 'map-vertex'
      label(el, `Punto ${i + 1} de la zona`)
      const marker = new Marker({ element: el, draggable: true }).setLngLat([lng, lat]).addTo(m)
      const change = (next: (ring: Ring) => Ring) => latest.current.onVertices?.(next([...(latest.current.vertices ?? [])]))
      movable(marker, (p) => change((ring) => ring.map((v, j) => (j === i ? [p.lng, p.lat] : v))))
      el.addEventListener('keydown', (e) => {
        if (e.key === 'Delete' || e.key === 'Backspace') change((ring) => ring.filter((_, j) => j !== i))
      })
      return marker
    })
  }, [vertices])

  // --- Cámara ---
  useEffect(() => {
    const m = map.current
    if (!m || !props.fitKey || props.fitKey === lastFit.current) return
    const first = lastFit.current === undefined
    lastFit.current = props.fitKey
    const all: [number, number][] = [
      ...(props.route?.coordinates ?? []),
      ...(store ? [[store.at.lng, store.at.lat] as [number, number]] : []),
      ...(pin ? [[pin.lng, pin.lat] as [number, number]] : []),
      ...(driver ? [[driver.lng, driver.lat] as [number, number]] : []),
      ...(props.radiusKm && store ? circle(store.at, props.radiusKm).geometry.coordinates[0] : []),
    ]
    if (!all.length) return
    const bounds = all.reduce((b, c) => b.extend(c), new LngLatBounds(all[0], all[0]))
    m.fitBounds(bounds, { padding: { top: props.oneFinger ? 140 : 64, bottom: 36, left: 40, right: 48 }, maxZoom: 15.5, duration: first || reduced() ? 0 : 600 })
  }, [props.fitKey, props.route])

  return <div ref={box} className="map-canvas" role="region" aria-label={props.label} />
}

// --- Piezas ---

function label(el: HTMLElement, text: string) {
  el.setAttribute('role', 'img')
  el.setAttribute('aria-label', text)
}

/** Se arrastra con el dedo o el ratón, o se mueve con las flechas (unos 20 m por toque). */
function movable(marker: Marker, onMove: (p: LatLng) => void) {
  const el = marker.getElement()
  el.setAttribute('role', 'button')
  el.tabIndex = 0
  const commit = () => {
    const { lat, lng } = marker.getLngLat()
    onMove(point(lat, lng))
  }
  marker.on('dragend', commit)
  el.addEventListener('click', (e) => e.stopPropagation())
  el.addEventListener('keydown', (e) => {
    const step = { ArrowUp: [0, 1], ArrowDown: [0, -1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[e.key]
    if (!step) return
    e.preventDefault()
    e.stopPropagation()
    const at = marker.getLngLat()
    marker.setLngLat([at.lng + step[0] * 0.0002, at.lat + step[1] * 0.0002])
    commit()
  })
}

const feature = (type: string, coordinates: unknown) => ({ type: 'Feature', properties: {}, geometry: { type, coordinates } })
const closed = (ring: Ring): Ring => (ring.length > 2 ? [...ring, ring[0]] : ring)

function circle(at: LatLng, radiusKm: number): MapFeature {
  const dy = radiusKm / 111.2
  const dx = dy / Math.cos((at.lat * Math.PI) / 180)
  const ring = Array.from({ length: 65 }, (_, i): [number, number] => {
    const a = (i / 64) * 2 * Math.PI
    return [at.lng + dx * Math.cos(a), at.lat + dy * Math.sin(a)]
  })
  return { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } }
}

const KIND = ['match', ['get', 'kind'], 'blocked', C.redDark, 'surcharge', C.amber, C.soft] as unknown as string

function addLayers(m: MapLibre) {
  // Bajo los nombres de calles y urbanizaciones, para que se sigan leyendo.
  const under = 'nombres-calles'
  for (const id of ['hexagonos', 'zonas', 'radio', 'trazo', 'ruta']) m.addSource(id, { type: 'geojson', data: EMPTY })
  m.addLayer(
    {
      id: 'hexagonos-relleno',
      type: 'fill',
      source: 'hexagonos',
      paint: {
        'fill-color': C.red,
        // Más pedidos, más rojo; el hexágono que se está probando va marcado con «here».
        'fill-opacity': ['case', ['==', ['get', 'here'], 1], 0.16, ['interpolate', ['linear'], ['coalesce', ['get', 'total'], 0], 0, 0, 1, 0.14, 10, 0.4, 40, 0.65]],
      },
    },
    under,
  )
  m.addLayer({ id: 'hexagonos-borde', type: 'line', source: 'hexagonos', paint: { 'line-color': C.red, 'line-opacity': 0.35, 'line-width': 1 } }, under)
  m.addLayer({ id: 'zonas-relleno', type: 'fill', source: 'zonas', paint: { 'fill-color': KIND, 'fill-opacity': 0.2 } }, under)
  m.addLayer({ id: 'zonas-borde', type: 'line', source: 'zonas', paint: { 'line-color': KIND, 'line-width': 2 } }, under)
  m.addLayer({ id: 'radio', type: 'line', source: 'radio', paint: { 'line-color': C.soft, 'line-width': 1.5, 'line-dasharray': [3, 3] } }, under)
  m.addLayer({ id: 'trazo', type: 'line', source: 'trazo', paint: { 'line-color': C.ink, 'line-width': 2, 'line-dasharray': [2, 1.5] } })
  const round = { 'line-cap': 'round' as const, 'line-join': 'round' as const }
  m.addLayer({ id: 'ruta-borde', type: 'line', source: 'ruta', layout: round, paint: { 'line-color': C.street, 'line-width': 10 } }, under)
  m.addLayer({ id: 'ruta', type: 'line', source: 'ruta', layout: { 'line-join': 'round' }, paint: { 'line-color': C.red, 'line-width': 5 } }, under)
  m.addLayer({
    id: 'zonas-nombre',
    type: 'symbol',
    source: 'zonas',
    layout: { 'text-field': ['get', 'name'] as never, 'text-font': ['Noto Sans Bold'], 'text-size': 11 },
    paint: { 'text-color': C.ink, 'text-halo-color': C.street, 'text-halo-width': 1.6 },
  })
}

const PIN = `<svg width="36" height="44" viewBox="0 0 36 44" aria-hidden="true"><path d="M18 43C8 30 3 24 3 17a15 15 0 0 1 30 0c0 7-5 13-15 26z" fill="${C.ink}" stroke="#fff" stroke-width="2.5"/><path d="M18 9.5 10.5 16v8h5v-4.5h5V24h5v-8z" fill="#fff"/></svg>`
const MOTO = `<span class="map-driver-arrow"><svg width="60" height="60" viewBox="0 0 60 60" aria-hidden="true"><path d="M30 1l8 11H22z" fill="${C.red}" stroke="#fff" stroke-width="2"/></svg></span><span class="map-driver-body"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5.5" cy="17" r="3"/><circle cx="18.5" cy="17" r="3"/><path d="M8.5 17h6l3-7h-3.5M4 11h6l3 4M16 6h2.5l1 4"/></svg></span>`
