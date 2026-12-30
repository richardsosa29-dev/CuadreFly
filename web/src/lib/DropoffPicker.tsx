import { useState } from 'react'
import type { Quote } from '../store/useQuote'
import { BreakdownList } from './Breakdown'
import DeliveryMap from './DeliveryMap'
import { bs, usd } from './format'
import { km, locate, type LatLng } from './geo'

/** Marcar la entrega: GPS del teléfono, un toque en el mapa o mover el pin. Muestra ruta, tiempo y precio. */
export default function DropoffPicker({
  gps,
  store,
  pin,
  onPin,
  quote,
  loading,
  error,
  prepMinutes,
  forStaff = false,
  onMapError,
}: {
  gps: { lat: number; lng: number; radius_km: number }
  store: { name: string; color: string; logo: string | null }
  pin: LatLng | null
  onPin: (p: LatLng) => void
  quote: Quote | null
  loading: boolean
  error: string | null
  prepMinutes: number
  /** La caja marca la entrega de otra persona: sin «mi ubicación». */
  forStaff?: boolean
  onMapError?: () => void
}) {
  const [locating, setLocating] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const d = pin ? quote?.delivery : null
  const uncovered = pin && quote?.problems.find((p) => p.code === 'out_of_coverage')

  async function useMyLocation() {
    setLocating(true)
    setProblem(null)
    try {
      onPin(await locate())
    } catch (e) {
      setProblem((e as Error).message)
    } finally {
      setLocating(false)
    }
  }

  return (
    <div className="dropoff">
      {!forStaff && (
        <button type="button" className="btn" onClick={useMyLocation} disabled={locating}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="6" />
            <path d="M12 2v4M12 18v4M2 12h4M18 12h4" />
          </svg>
          {locating ? 'Buscando tu ubicación…' : 'Usar mi ubicación'}
        </button>
      )}
      {problem && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      <DeliveryMap
        label="Mapa para marcar dónde se entrega el pedido"
        center={gps}
        store={{ at: gps, ...store }}
        pin={pin}
        onPin={(p) => {
          setProblem(null)
          onPin(p)
        }}
        route={d?.route}
        estimated={d?.estimated}
        fitKey={d ? `${d.h3_dest}${d.distance_km}` : pin ? 'pin' : 'local'}
        onError={onMapError}
      />
      <div className={`dropoff-result ${loading ? 'is-loading' : ''}`} role="status">
        {!pin ? (
          <p className="hint">{forStaff ? 'Toca el mapa donde se entrega.' : 'Toca el mapa donde lo recibes y mueve el pin hasta tu puerta.'}</p>
        ) : uncovered ? (
          <p className="form-error">{uncovered.message}</p>
        ) : d && quote ? (
          <>
            <p className="dropoff-fee">
              <strong>{quote.delivery_fee_usd_cents === 0 ? 'Delivery gratis' : `Delivery ${usd(quote.delivery_fee_usd_cents)}`}</strong>
              {quote.delivery_fee_usd_cents > 0 && <span>{bs(d.fee_bs_cents)}</span>}
            </p>
            <p className="hint">
              {d.estimated ? 'Unos ' : ''}
              {km(d.distance_km)} de recorrido. {quote ? `Llega en unos ${prepMinutes + d.duration_min} min.` : ''}
            </p>
            {quote.delivery_fee_usd_cents > 0 && (
              <details>
                <summary>Ver cómo se calcula</summary>
                <BreakdownList b={d.breakdown} />
              </details>
            )}
          </>
        ) : error ? (
          <p className="form-error">{error}</p>
        ) : (
          <p className="hint">{forStaff && !quote ? 'Agrega un plato para ver el precio del delivery.' : 'Calculando tu delivery…'}</p>
        )}
      </div>
    </div>
  )
}
