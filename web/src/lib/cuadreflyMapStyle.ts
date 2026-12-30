import type { LayerSpecification, StyleSpecification } from 'maplibre-gl'

/* Mapa con los colores de CuadreFly: los mismos valores que body.theme-panel (panel/panel.css).
   Sin comercios ajenos: solo se leen calles, urbanizaciones y lo que dibuja la app. */
export const MAP_COLORS = {
  land: '#f1f1ee', // --bg
  block: '#f6f6f3', // --surface-2
  street: '#ffffff', // --surface
  line: '#e0dfda', // --line
  ink: '#16130f', // --ink
  soft: '#5b554d', // --muted
  red: '#d1310f', // --accent
  redDark: '#a92508', // --accent-ink
  amber: '#f08a00', // pedidos en preparación
  green: '#138a4f', // --ok
  park: '#e3f6ec', // --ok-bg
  water: '#dce3e4',
  highway: '#f3d3ca',
}

const C = MAP_COLORS
const TILES = import.meta.env.VITE_MAP_TILES_URL || 'https://tiles.openfreemap.org/planet'
const GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf'
const REGULAR = ['Noto Sans Regular']
const BOLD = ['Noto Sans Bold']
// Nombre en español si el mapa lo tiene; si no, el local.
const NAME = ['coalesce', ['get', 'name:es'], ['get', 'name']] as unknown as string

type Stops = [number, number][]
const byZoom = (stops: Stops) => ['interpolate', ['exponential', 1.5], ['zoom'], ...stops.flat()] as unknown as number

function road(id: string, classes: string[], widths: Stops, color: string): LayerSpecification[] {
  const base = {
    type: 'line' as const,
    source: 'mapa',
    'source-layer': 'transportation',
    filter: ['match', ['get', 'class'], classes, true, false] as never,
    layout: { 'line-cap': 'round' as const, 'line-join': 'round' as const },
  }
  return [
    { ...base, id: `${id}-borde`, paint: { 'line-color': C.line, 'line-width': byZoom(widths.map(([z, w]) => [z, w + 1.6])) } },
    { ...base, id, paint: { 'line-color': color, 'line-width': byZoom(widths) } },
  ]
}

const [minorEdge, minor] = road('calles', ['minor', 'service', 'track'], [[12, 0.4], [15, 3.5], [18, 14]], C.street)
const [mainEdge, main] = road('avenidas', ['primary', 'secondary', 'tertiary', 'trunk'], [[9, 0.6], [14, 4], [18, 20]], C.street)
const [fastEdge, fast] = road('autopistas', ['motorway'], [[7, 0.8], [14, 5], [18, 22]], C.highway)

function streetNames(id: string, classes: string[], minzoom: number): LayerSpecification {
  return {
    id,
    type: 'symbol',
    source: 'mapa',
    'source-layer': 'transportation_name',
    minzoom,
    filter: ['match', ['get', 'class'], classes, true, false] as never,
    layout: { 'symbol-placement': 'line', 'text-field': NAME, 'text-font': REGULAR, 'text-size': 11 },
    paint: { 'text-color': C.soft, 'text-halo-color': C.street, 'text-halo-width': 1.4 },
  }
}

function places(id: string, classes: string[], size: Stops, font: string[], maxzoom: number): LayerSpecification {
  return {
    id,
    type: 'symbol',
    source: 'mapa',
    'source-layer': 'place',
    maxzoom,
    filter: ['match', ['get', 'class'], classes, true, false] as never,
    layout: { 'text-field': NAME, 'text-font': font, 'text-size': byZoom(size), 'text-max-width': 8 },
    paint: { 'text-color': C.ink, 'text-halo-color': C.land, 'text-halo-width': 1.6 },
  }
}

export const cuadreflyMapStyle: StyleSpecification = {
  version: 8,
  name: 'CuadreFly',
  glyphs: GLYPHS,
  // La atribución de OpenStreetMap llega con el TileJSON y se muestra en la esquina.
  sources: { mapa: { type: 'vector', url: TILES } },
  layers: [
    { id: 'suelo', type: 'background', paint: { 'background-color': C.land } },
    {
      id: 'manzanas',
      type: 'fill',
      source: 'mapa',
      'source-layer': 'landuse',
      filter: ['match', ['get', 'class'], ['residential', 'commercial', 'retail'], true, false] as never,
      paint: { 'fill-color': C.block },
    },
    {
      id: 'verde',
      type: 'fill',
      source: 'mapa',
      'source-layer': 'landcover',
      filter: ['match', ['get', 'class'], ['wood', 'grass'], true, false] as never,
      paint: { 'fill-color': C.park, 'fill-opacity': 0.7 },
    },
    { id: 'parques', type: 'fill', source: 'mapa', 'source-layer': 'park', paint: { 'fill-color': C.park } },
    { id: 'agua', type: 'fill', source: 'mapa', 'source-layer': 'water', paint: { 'fill-color': C.water } },
    { id: 'quebradas', type: 'line', source: 'mapa', 'source-layer': 'waterway', paint: { 'line-color': C.water, 'line-width': 1.5 } },
    {
      id: 'edificios',
      type: 'fill',
      source: 'mapa',
      'source-layer': 'building',
      minzoom: 14,
      paint: { 'fill-color': C.line, 'fill-opacity': 0.55 },
    },
    minorEdge,
    mainEdge,
    fastEdge,
    minor,
    main,
    fast,
    streetNames('nombres-calles', ['minor', 'service'], 15.5),
    streetNames('nombres-avenidas', ['primary', 'secondary', 'tertiary', 'trunk', 'motorway'], 12.5),
    places('urbanizaciones', ['suburb', 'neighbourhood', 'quarter', 'village', 'town'], [[11, 10], [15, 14]], REGULAR, 16),
    places('ciudades', ['city'], [[5, 12], [11, 18]], BOLD, 12),
  ],
}
