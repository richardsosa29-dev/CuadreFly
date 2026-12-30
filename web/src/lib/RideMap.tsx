import { useEffect, useState } from 'react'
import DeliveryMap from './DeliveryMap'
import { distanceKm, km, type OrderMap } from './geo'

const LOST_SECONDS = 90

/** Mapa del recorrido: local, cliente, ruta y la moto en vivo. Lo usan el cliente y la caja. */
export default function RideMap({
  map,
  store,
  onTheWay,
  outside = false,
  forCustomer = false,
}: {
  map: OrderMap
  store: { name: string; color: string; logo?: string | null }
  onTheWay: boolean
  outside?: boolean
  forCustomer?: boolean
}) {
  // Antes de salir hacia el cliente, la moto solo la ve el comercio.
  const driver = onTheWay || !forCustomer ? map.driver : null
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 15_000)
    return () => window.clearInterval(timer)
  }, [])

  const lost = driver && (now - new Date(driver.updated_at).getTime()) / 1000 > LOST_SECONDS
  const left = driver && distanceKm(driver, onTheWay ? map.dropoff : map.store)
  const near = left == null ? '' : left < 1 ? `${Math.max(50, Math.round((left * 1000) / 50) * 50)} m` : km(left)
  const text = outside
    ? forCustomer
      ? 'El motorizado te espera afuera.'
      : 'El motorizado está afuera, esperando al cliente.'
    : !onTheWay && !driver
    ? `${km(map.distance_km)} de recorrido, unos ${map.duration_min} min en moto.`
    : !driver
      ? forCustomer
        ? 'Tu pedido va en camino. Verás la moto aquí cuando comparta su ubicación.'
        : 'La moto todavía no comparte su ubicación.'
      : lost
        ? `Sin señal de la moto desde las ${new Date(driver.updated_at).toLocaleTimeString('es-VE', { hour: 'numeric', minute: '2-digit' })}.`
        : `La moto está a ${near} de ${!onTheWay ? 'tu local' : forCustomer ? 'ti' : 'la entrega'}.`

  return (
    <div className="ride">
      <p className="ride-status" role="status">
        {text}
      </p>
      <DeliveryMap
        label="Mapa del recorrido del pedido"
        center={map.store}
        store={{ at: map.store, ...store }}
        pin={map.dropoff}
        route={map.route}
        estimated={map.route.coordinates.length === 2}
        driver={driver}
        fitKey={driver ? 'moto' : 'ruta'}
      />
    </div>
  )
}
