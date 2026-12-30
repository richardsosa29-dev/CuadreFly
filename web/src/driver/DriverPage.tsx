import { useCallback, useEffect, useRef, useState } from 'react'
import './driver.css'
import { api, ApiError } from '../lib/api'
import type { DriverPosition, OrderMap } from '../lib/geo'
import RideMap from '../lib/RideMap'

type View = {
  number: number
  status: string
  store_name: string
  customer_name: string
  customer_phone: string
  address: string | null
  notes: string | null
  map_url: string | null
  map: OrderMap
}

const SEND_EVERY_MS = 4000

/** Página del motorizado: datos de la entrega y su ubicación en vivo. Se abre con un enlace, sin cuenta. */
export default function DriverPage() {
  // Va detrás de «#»: el navegador no lo manda al servidor ni queda en los registros.
  const [token] = useState(() => window.location.hash.slice(1))
  const [view, setView] = useState<View | null>(null)
  const [ended, setEnded] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)
  const [mine, setMine] = useState<DriverPosition | null>(null)
  const lastSent = useRef(0)

  useEffect(() => {
    document.title = 'Entrega · CuadreFly'
    document.body.classList.add('theme-panel')
    return () => document.body.classList.remove('theme-panel')
  }, [])

  const fail = useCallback((e: unknown) => {
    if (e instanceof ApiError && (e.status === 401 || e.status === 410)) {
      setEnded(e.message)
      setSharing(false)
    } else setProblem(e instanceof ApiError ? e.message : 'Sin conexión.')
  }, [])

  const load = useCallback(() => {
    api<View>('/api/driver/order', { headers: { 'X-Driver-Token': token } })
      .then((v) => {
        setView(v)
        setProblem(null)
      })
      .catch(fail)
  }, [token, fail])

  useEffect(() => {
    if (ended) return
    load()
    const timer = window.setInterval(load, 15_000)
    return () => window.clearInterval(timer)
  }, [load, ended])

  const onTheWay = view?.status === 'on_the_way'

  useEffect(() => {
    if (!sharing || !onTheWay) return
    if (!navigator.geolocation || !window.isSecureContext) {
      setProblem('Este navegador no comparte la ubicación aquí. Abre el enlace en Chrome o Safari.')
      setSharing(false)
      return
    }
    const watch = navigator.geolocation.watchPosition(
      ({ coords }) => {
        const now = Date.now()
        if (now - lastSent.current < SEND_EVERY_MS) return
        lastSent.current = now
        const heading = coords.heading != null && Number.isFinite(coords.heading) ? coords.heading : null
        const at = { lat: coords.latitude, lng: coords.longitude, heading }
        setMine({ ...at, updated_at: new Date().toISOString() })
        api('/api/driver/location', { method: 'POST', headers: { 'X-Driver-Token': token }, body: JSON.stringify(at) })
          .then(() => setProblem(null))
          .catch(fail)
      },
      (e) => {
        if (e.code === e.PERMISSION_DENIED) {
          setProblem('Falta el permiso de ubicación. Actívalo en los ajustes del navegador y vuelve a intentar.')
          setSharing(false)
        } else setProblem('Buscando señal de GPS…')
      },
      { enableHighAccuracy: true, maximumAge: 2000 },
    )
    // La ubicación solo se comparte con la pantalla encendida: se pide que no se apague.
    let lock: WakeLockSentinel | null = null
    let stopped = false
    const keepAwake = () => {
      if (document.visibilityState !== 'visible') return
      navigator.wakeLock
        ?.request('screen')
        .then((l) => (stopped ? void l.release() : (lock = l)))
        .catch(() => {})
    }
    keepAwake()
    document.addEventListener('visibilitychange', keepAwake)
    return () => {
      stopped = true
      navigator.geolocation.clearWatch(watch)
      document.removeEventListener('visibilitychange', keepAwake)
      void lock?.release()
    }
  }, [sharing, onTheWay, token, fail])

  if (ended) {
    return (
      <main className="state-screen">
        <h1>Entrega cerrada</h1>
        <p>{ended}</p>
      </main>
    )
  }
  if (!view) return problem ? <main className="state-screen"><h1>No pudimos abrir la entrega</h1><p>{problem}</p></main> : <div className="host-loading" aria-busy="true" />

  const { lat, lng } = view.map.dropoff
  return (
    <main className="driver">
      <header>
        <p>{view.store_name}</p>
        <h1>Pedido #{view.number}</h1>
      </header>
      {problem && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      <section className="driver-card">
        <h2>{view.customer_name}</h2>
        <p>{view.address}</p>
        {view.notes && <p className="hint">Nota: {view.notes}</p>}
        <div className="driver-actions">
          <a className="btn" href={`tel:${view.customer_phone}`}>
            Llamar
          </a>
          <a className="btn" href={`https://www.google.com/maps/dir/?api=1&destination=${lat},${lng}`} target="_blank" rel="noreferrer">
            Google Maps
          </a>
          <a className="btn" href={`https://waze.com/ul?ll=${lat},${lng}&navigate=yes`} target="_blank" rel="noreferrer">
            Waze
          </a>
        </div>
      </section>
      <RideMap map={{ ...view.map, driver: mine ?? view.map.driver }} store={{ name: view.store_name, color: '#16130f' }} onTheWay={onTheWay} />
      <div className="driver-foot">
        {!onTheWay ? (
          <p className="hint">Podrás compartir tu ubicación cuando el restaurante marque que saliste.</p>
        ) : sharing ? (
          <>
            <p className="driver-live">
              <i aria-hidden="true" /> El cliente ve tu recorrido. Deja esta página abierta.
            </p>
            <button type="button" className="btn" onClick={() => setSharing(false)}>
              Dejar de compartir
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary big" onClick={() => setSharing(true)}>
            Compartir mi ubicación
          </button>
        )}
      </div>
    </main>
  )
}
