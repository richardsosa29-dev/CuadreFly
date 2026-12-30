import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { DriverPosition, OrderMap } from '../lib/geo'
import RideMap from '../lib/RideMap'
import { IconClose } from './icons'

type Link = { path: string; order: OrderMap; simulator: boolean }

/** Enlace para el motorizado (sin instalar nada) y su recorrido en vivo. */
export default function DriverDialog({
  slug,
  order,
  position,
  onClose,
}: {
  slug: string
  order: { id: string; number: number; status: string }
  position: DriverPosition | null
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [link, setLink] = useState<Link | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const onTheWay = order.status === 'on_the_way'

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  useEffect(() => {
    api<Link>(`/api/panel/${encodeURIComponent(slug)}/orders/${order.id}/driver-link`, { method: 'POST', auth: true })
      .then(setLink)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos crear el enlace.'))
  }, [slug, order.id])

  const url = link ? window.location.origin + link.path : ''
  const share = `https://wa.me/?text=${encodeURIComponent(`Pedido #${order.number}. Abre este enlace para ver la entrega y compartir tu ubicación:\n${url}`)}`

  async function copy() {
    try {
      await navigator.clipboard.writeText(url)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 2500)
    } catch {
      setError('No se pudo copiar. Envíalo por WhatsApp.')
    }
  }

  async function simulate() {
    setError(null)
    try {
      await api('/api/dev/delivery/ride', { method: 'POST', body: JSON.stringify({ order_id: order.id }) })
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo simular.')
    }
  }

  return (
    <dialog
      ref={ref}
      className="drawer"
      aria-labelledby="driver-title"
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
      onClick={(e) => e.target === ref.current && onClose()}
    >
      <div className="drawer-panel">
        <header className="drawer-head">
          <h2 id="driver-title">Motorizado del pedido #{order.number}</h2>
          <button type="button" className="icon-btn" onClick={onClose} aria-label="Cerrar">
            <IconClose />
          </button>
        </header>
        <div className="drawer-body">
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {!link && !error && <div className="skeleton-row tall" aria-busy="true" />}
          {link && (
            <>
              <p className="hint">
                Mándale el enlace a quien lleva el pedido. Verá la dirección y el teléfono del cliente, así que compártelo
                solo con esa persona. Deja de servir al entregar.
              </p>
              <div className="driver-share">
                <a className="btn btn-primary" href={share} target="_blank" rel="noreferrer">
                  Enviar por WhatsApp
                </a>
                <button type="button" className="btn btn-outline" onClick={copy}>
                  {copied ? 'Enlace copiado' : 'Copiar enlace'}
                </button>
              </div>
              <RideMap
                map={{ ...link.order, driver: position ?? link.order.driver }}
                store={{ name: 'Local', color: '#16130f' }}
                onTheWay={onTheWay}
              />
              {!onTheWay && <p className="hint">Marca «Salió» en el pedido para que el cliente vea la moto.</p>}
              {link.simulator && onTheWay && (
                <button type="button" className="btn btn-outline" onClick={simulate}>
                  Simular el recorrido (solo pruebas)
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </dialog>
  )
}
