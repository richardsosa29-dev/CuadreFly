export type LatLng = { lat: number; lng: number }
export type Line = { type: 'LineString'; coordinates: [number, number][] }
export type DriverPosition = LatLng & { heading: number | null; updated_at: string }
export type OrderMap = {
  store: LatLng
  dropoff: LatLng
  route: Line
  distance_km: number
  duration_min: number
  driver: DriverPosition | null
}

/** 5 decimales ≈ 1 m, igual que la API: el mismo pin siempre es el mismo punto. */
export const point = (lat: number, lng: number): LatLng => ({ lat: Number(lat.toFixed(5)), lng: Number(lng.toFixed(5)) })

export const km = (n: number) => `${n.toLocaleString('es-VE', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`

/** Ubicación del teléfono, con el motivo en palabras simples si no se puede. */
export function locate(): Promise<LatLng> {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation || !window.isSecureContext) {
      reject(new Error('Este navegador no comparte la ubicación aquí. Mueve el pin en el mapa.'))
      return
    }
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(point(p.coords.latitude, p.coords.longitude)),
      (e) =>
        reject(
          new Error(
            e.code === e.PERMISSION_DENIED
              ? 'No diste permiso de ubicación. Mueve el pin en el mapa.'
              : 'No encontramos tu ubicación. Mueve el pin en el mapa.',
          ),
        ),
      { enableHighAccuracy: true, timeout: 10_000, maximumAge: 30_000 },
    )
  })
}

/** Distancia en línea recta. */
export function distanceKm(a: LatLng, b: LatLng): number {
  const rad = Math.PI / 180
  const x = (b.lng - a.lng) * rad * Math.cos(((a.lat + b.lat) / 2) * rad)
  const y = (b.lat - a.lat) * rad
  return 6371 * Math.hypot(x, y)
}

/**
 * Lo que falta de una ruta desde donde va la moto: se busca el tramo más cercano y se suma de ahí en adelante.
 * El tiempo guarda la proporción que dio el proveedor de rutas para el recorrido completo.
 */
export function remaining(route: Line, at: LatLng, totalKm: number, totalMin: number): { km: number; min: number; line: Line } {
  const pts = route.coordinates.map(([lng, lat]) => ({ lat, lng }))
  if (pts.length < 2) return { km: totalKm, min: totalMin, line: route }
  const kx = Math.cos((at.lat * Math.PI) / 180)
  let best = { off: Infinity, i: 0, p: pts[0] }
  for (let i = 0; i < pts.length - 1; i++) {
    const [a, b] = [pts[i], pts[i + 1]]
    const [dx, dy] = [(b.lng - a.lng) * kx, b.lat - a.lat]
    const size = dx * dx + dy * dy
    const t = size ? Math.min(1, Math.max(0, ((at.lng - a.lng) * kx * dx + (at.lat - a.lat) * dy) / size)) : 0
    const p = { lat: a.lat + (b.lat - a.lat) * t, lng: a.lng + (b.lng - a.lng) * t }
    const off = distanceKm(at, p)
    if (off < best.off) best = { off, i, p }
  }
  const length = (ps: LatLng[]) => ps.slice(1).reduce((sum, p, i) => sum + distanceKm(ps[i], p), 0)
  const rest = [best.p, ...pts.slice(best.i + 1)]
  const full = length(pts)
  const left = (full ? (length(rest) * totalKm) / full : 0) + best.off
  return {
    km: left,
    min: totalKm ? Math.max(1, Math.round((left / totalKm) * totalMin)) : totalMin,
    line: { type: 'LineString', coordinates: [at, ...rest].map((p): [number, number] => [p.lng, p.lat]) },
  }
}
