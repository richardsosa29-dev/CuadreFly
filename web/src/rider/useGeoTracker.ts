import { useEffect, useRef, useState } from 'react'
import { distanceKm, type DriverPosition } from '../lib/geo'
import { isOver, isTransient, keep, riderApi } from './api'

type Pulse = {
  lat: number
  lng: number
  heading: number | null
  speed: number | null
  accuracy: number
  battery_level: number | null
  recorded_at: string
}

/** off: sin compartir · searching: esperando al GPS · live: en línea · offline: guardando hasta que vuelva la señal */
export type GpsState = 'off' | 'searching' | 'live' | 'offline'

const EVERY_MS = 4500 // en movimiento
const STEP_M = 15 // o antes, si avanzó esto
const FLOOR_MS = 2000 // pero nunca más seguido
const STILL_MS = 20_000 // detenido: solo para avisar que sigue ahí
const STILL_M = 5
const MAX_QUEUE = 60 // lo mismo que acepta la API por envío

/**
 * GPS del teléfono hacia la API. Cuida datos y batería cuando la moto está quieta, guarda las posiciones
 * si no hay señal y las manda juntas al volver, y pide que la pantalla no se apague: el navegador solo
 * entrega la ubicación con la página a la vista.
 */
export function useGeoTracker(
  token: string,
  orderId: string | null,
  enabled: boolean,
  on: { blocked: (why: string) => void; over: () => void },
) {
  const [state, setState] = useState<GpsState>('off')
  const [mine, setMine] = useState<DriverPosition | null>(null)
  const handlers = useRef(on)
  handlers.current = on

  useEffect(() => {
    if (!enabled || !orderId) {
      setState('off')
      return
    }
    if (!navigator.geolocation || !window.isSecureContext) {
      handlers.current.blocked('Este navegador no comparte la ubicación aquí. Abre el enlace en Chrome o Safari.')
      return
    }

    const box = `gps.${orderId}`
    let queue = keep.get<Pulse[]>(box, [])
    let last: Pulse | null = null
    let lastAt = 0
    let hasFix = false
    let reachable = true
    let sending = false
    let stopped = false
    let battery: number | null = null
    let watch: number | undefined
    let lock: WakeLockSentinel | null = null

    const show = () => {
      if (!stopped) setState(!reachable || !navigator.onLine ? 'offline' : hasFix ? 'live' : 'searching')
    }

    async function flush() {
      if (sending || !queue.length || !navigator.onLine) return show()
      sending = true
      const batch = queue.slice(0, MAX_QUEUE)
      try {
        await riderApi(token, `orders/${orderId}/telemetry`, { points: batch, sent_at: new Date().toISOString() })
        queue = queue.slice(batch.length)
        reachable = true
      } catch (e) {
        if (isTransient(e)) reachable = false
        else queue = []
        if (isOver(e) && !stopped) handlers.current.over()
      } finally {
        sending = false
        keep.set(box, queue.length ? queue : null)
        show()
      }
    }

    function add(p: Pulse) {
      last = p
      lastAt = Date.now()
      queue.push(p)
      // Mucho rato sin señal: se conserva el recorrido con la mitad de los puntos y siempre el último.
      if (queue.length > MAX_QUEUE) queue = queue.filter((_, i) => (queue.length - 1 - i) % 2 === 0)
      keep.set(box, queue)
      void flush()
    }

    function found({ coords }: GeolocationPosition) {
      hasFix = true
      const number = (n: number | null) => (n != null && Number.isFinite(n) ? n : null)
      const p: Pulse = {
        lat: coords.latitude,
        lng: coords.longitude,
        heading: number(coords.heading),
        speed: number(coords.speed),
        accuracy: coords.accuracy,
        battery_level: battery,
        recorded_at: new Date().toISOString(),
      }
      setMine({ lat: p.lat, lng: p.lng, heading: p.heading, updated_at: p.recorded_at })
      const waited = Date.now() - lastAt
      const moved = last ? distanceKm(last, p) * 1000 : Infinity
      const due =
        (moved >= STEP_M && waited >= FLOOR_MS) || (moved >= STILL_M && waited >= EVERY_MS) || waited >= STILL_MS
      if (due) add(p)
      else show()
    }

    function failed(e: GeolocationPositionError) {
      hasFix = false
      if (e.code === e.PERMISSION_DENIED)
        handlers.current.blocked('Falta el permiso de ubicación. Actívalo en los ajustes del navegador y vuelve a intentar.')
      else show()
    }

    function start() {
      if (watch !== undefined) navigator.geolocation.clearWatch(watch)
      watch = navigator.geolocation.watchPosition(found, failed, { enableHighAccuracy: true, maximumAge: 2000 })
      navigator.wakeLock
        ?.request('screen')
        .then((l) => (stopped ? void l.release() : (lock = l)))
        .catch(() => {}) // sin soporte o con poca batería: el resto funciona igual
    }

    // Al volver de Waze o de una llamada, algunos teléfonos dejan muertos el GPS y el bloqueo de pantalla.
    const visible = () => {
      if (document.visibilityState !== 'visible') return
      start()
      void flush()
    }
    const online = () => {
      reachable = true
      void flush()
    }

    ;(navigator as Navigator & { getBattery?: () => Promise<{ level: number }> })
      .getBattery?.()
      .then((b) => (battery = Math.round(b.level * 100)))
      .catch(() => {})
    show()
    start()
    const timer = window.setInterval(() => {
      // Hay teléfonos que no avisan nada mientras no se mueven: se repite la última para no parecer perdido.
      if (hasFix && last && document.visibilityState === 'visible' && Date.now() - lastAt >= STILL_MS)
        add({ ...last, recorded_at: new Date().toISOString() })
      else void flush()
    }, 5000)
    document.addEventListener('visibilitychange', visible)
    window.addEventListener('online', online)
    window.addEventListener('offline', show)
    return () => {
      stopped = true
      if (watch !== undefined) navigator.geolocation.clearWatch(watch)
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', visible)
      window.removeEventListener('online', online)
      window.removeEventListener('offline', show)
      void lock?.release()
    }
  }, [token, orderId, enabled])

  return { state, mine }
}
