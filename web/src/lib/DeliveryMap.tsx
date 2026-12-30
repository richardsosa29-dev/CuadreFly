import { Component, lazy, Suspense, useState, type ReactNode } from 'react'
import type { MapCanvasProps } from './MapCanvas'

const MapCanvas = lazy(() => import('./MapCanvas'))

/** Si el mapa no se puede descargar o dibujar, la pantalla sigue y ofrece otra salida. */
class MapBoundary extends Component<{ onError: () => void; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch() {
    this.props.onError()
  }
  render() {
    return this.state.failed ? null : this.props.children
  }
}

export default function DeliveryMap({ className = '', onError, ...props }: MapCanvasProps & { className?: string }) {
  const [failed, setFailed] = useState(false)
  const fail = () => {
    setFailed(true)
    onError?.()
  }
  if (failed) return <p className="hint">El mapa no se puede mostrar en este equipo.</p>
  return (
    <div className={`map-box ${className}`}>
      <MapBoundary onError={fail}>
        <Suspense fallback={<div className="map-loading" aria-busy="true">Cargando el mapa…</div>}>
          <MapCanvas {...props} onError={fail} />
        </Suspense>
      </MapBoundary>
    </div>
  )
}
