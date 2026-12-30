import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { DriverPosition, OrderMap } from '../lib/geo'
import RideMap from '../lib/RideMap'
import { WhatsAppIcon } from '../store/StorePage'
import { IconClose } from './icons'

type Link = { path: string; map: OrderMap | null; simulator: boolean }
type Rider = { rider_id: string; user_id: string | null; name: string; open_orders: number }

/** Quién lleva el pedido: alguien del equipo, o cualquiera con un enlace. Y su recorrido en vivo. */
export default function DriverDialog({
  slug,
  order,
  position,
  onClose,
}: {
  slug: string
  order: { id: string; number: number; status: string; rider_id: string | null }
  position: DriverPosition | null
  onClose: () => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const [link, setLink] = useState<Link | null>(null)
  const [riders, setRiders] = useState<Rider[] | null>(null)
  const [assigned, setAssigned] = useState(order.rider_id)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const onTheWay = order.status === 'on_the_way'
  const panel = `/api/panel/${encodeURIComponent(slug)}`
  const linkUrl = `${panel}/orders/${order.id}/driver-link`

  useEffect(() => {
    const dialog = ref.current
    dialog?.showModal()
    return () => dialog?.close()
  }, [])

  const load = useCallback(async () => {
    try {
      const [l, r] = await Promise.all([
        api<Link>(linkUrl, { method: 'POST', auth: true }),
        api<Rider[]>(`${panel}/riders`, { auth: true }),
      ])
      setLink(l)
      setRiders(r)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No pudimos abrir la entrega.')
    }
  }, [linkUrl, panel])
  useEffect(() => void load(), [load])
  useEffect(() => setAssigned(order.rider_id), [order.rider_id])

  const url = link ? window.location.origin + link.path : ''
  const share = `https://wa.me/?text=${encodeURIComponent(`Pedido #${order.number}. Abre este enlace para ver la ruta, qué cobrar y compartir tu ubicación:\n${url}`)}`

  /** Corre una acción con los botones apagados y explica el resultado. */
  async function run(action: () => Promise<string>) {
    setBusy(true)
    setError(null)
    setNote(null)
    try {
      setNote(await action())
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudo. Vuelve a intentar.')
    } finally {
      setBusy(false)
    }
  }

  const assign = (rider: Rider | null) =>
    run(async () => {
      await api(`${panel}/orders/${order.id}/rider`, {
        method: 'POST',
        auth: true,
        body: JSON.stringify({ rider_id: rider?.rider_id ?? null }),
      })
      setAssigned(rider?.rider_id ?? null)
      await load()
      if (!rider) return 'El pedido quedó sin motorizado asignado.'
      return rider.user_id
        ? `Lo lleva ${rider.name}. Ya le aparece en su teléfono.`
        : `Lo lleva ${rider.name}. No tiene cuenta: envíale el enlace.`
    })

  const revoke = () =>
    run(async () => {
      setLink(await api<Link>(linkUrl, { method: 'DELETE', auth: true }))
      return 'Los enlaces enviados ya no sirven. Este es uno nuevo.'
    })

  const copy = () =>
    run(async () => {
      try {
        await navigator.clipboard.writeText(url)
        return 'Enlace copiado.'
      } catch {
        throw new ApiError(0, 'No se pudo copiar. Envíalo por WhatsApp.')
      }
    })

  const simulate = () =>
    run(async () => {
      await api('/api/dev/delivery/ride', { method: 'POST', body: JSON.stringify({ order_id: order.id }) })
      return 'La moto va en camino.'
    })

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
          <div role="status" aria-live="polite">
            {note && <p className="ok-text">{note}</p>}
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          {!link && !error && <div className="skeleton-row tall" aria-busy="true" />}
          {link && (
            <>
              <section className="driver-block" aria-labelledby="driver-team">
                <h3 id="driver-team">¿Quién lo lleva?</h3>
                {riders?.length ? (
                  <ul className="driver-team">
                    {riders.map((r) => (
                      <li key={r.rider_id}>
                        <button
                          type="button"
                          className={`choice ${assigned === r.rider_id ? 'selected' : ''}`}
                          aria-pressed={assigned === r.rider_id}
                          disabled={busy}
                          onClick={() => void assign(assigned === r.rider_id ? null : r)}
                        >
                          <span className="choice-main">
                            {r.name}
                            {!r.user_id && <small>Sin cuenta: recibe el enlace</small>}
                          </span>
                          <span className="choice-side">
                            {assigned === r.rider_id
                              ? 'Lleva este pedido'
                              : r.open_orders
                                ? `${r.open_orders} ${r.open_orders === 1 ? 'entrega abierta' : 'entregas abiertas'}`
                                : 'Libre'}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="hint">Todavía no tienes motorizados. El dueño o el gerente los agregan en «Equipo».</p>
                )}
              </section>
              <section className="driver-block" aria-labelledby="driver-link">
                <h3 id="driver-link">Enlace para quien no tiene cuenta</h3>
                <p className="hint">
                  El enlace muestra la dirección y el teléfono del cliente: mándalo solo a quien lleva el pedido. Vence al
                  entregar o a las 12 horas. Si no lo eliges arriba, su ganancia queda pendiente en Caja.
                </p>
                <div className="driver-share">
                  <a className="btn btn-primary" href={share} target="_blank" rel="noreferrer">
                    <WhatsAppIcon size={18} /> Enviar ruta por WhatsApp
                  </a>
                  <button type="button" className="btn btn-outline" onClick={() => void copy()}>
                    Copiar enlace
                  </button>
                  <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => void revoke()}>
                    Anular enlaces enviados
                  </button>
                </div>
              </section>
              {link.map ? (
                <RideMap
                  map={{ ...link.map, driver: position }}
                  store={{ name: 'Local', color: '#16130f' }}
                  onTheWay={onTheWay}
                />
              ) : (
                <p className="hint">Este pedido se hizo por zona, sin pin: el motorizado ve la dirección, pero no el mapa.</p>
              )}
              {link.simulator && link.map && ['ready', 'on_the_way'].includes(order.status) && (
                <button type="button" className="btn btn-outline" disabled={busy} onClick={() => void simulate()}>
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
