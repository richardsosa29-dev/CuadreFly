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
