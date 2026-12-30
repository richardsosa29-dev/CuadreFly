import { useEffect, useState } from 'react'
import { ApiError } from '../lib/api'
import { bs, usd } from '../lib/format'
import { isTransient, keep, riderApi } from './api'

type Store = {
  store_name: string
  rides: { number: number; delivered_at: string; earned_usd_cents: number; cash_cents: number; cash_currency: 'usd' | 'bs' | null }[]
  earned_usd_cents: number
  cash_usd_cents: number
  cash_bs_cents: number
  net_usd_cents: number
  net_bs_cents: number | null
  payouts: {
    status: string
    amount_usd_cents: number
    amount_ves_cents: number | null
    reference: string | null
    at: string | null
  }[]
}

const hour = new Intl.DateTimeFormat('es-VE', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Caracas' })
const day = new Intl.DateTimeFormat('es-VE', { day: 'numeric', month: 'short', timeZone: 'America/Caracas' })
const STATUS: Record<string, string> = {
  approved: 'En camino',
  processing: 'En camino',
  paid: 'Pagado',
  failed: 'No salió: revisa tus datos con el restaurante',
  reversed: 'El banco lo devolvió',
}

/** «Mis ganancias»: lo de hoy, el efectivo que debe entregar y los abonos recibidos. */
export default function Earnings() {
  const [stores, setStores] = useState<Store[] | null>(() => keep.get<Store[] | null>('ganancias', null))
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const load = () =>
      riderApi<Store[]>('', 'earnings')
        .then((s) => {
          keep.set('ganancias', s)
          setStores(s)
          setError(null)
        })
        .catch((e) => setError(isTransient(e) ? 'Sin conexión. Ves lo último que se guardó.' : (e as ApiError).message))
    void load()
    const timer = window.setInterval(load, 30_000)
    return () => window.clearInterval(timer)
  }, [])

  if (!stores) return error ? <p className="form-error">{error}</p> : <div className="skeleton-row tall" aria-busy="true" />
  if (!stores.length) return <p>Todavía no trabajas con ningún restaurante.</p>

  return (
    <div className="earnings">
      {error && <p className="form-error">{error}</p>}
      {stores.map((s) => {
        const owes = s.net_usd_cents < 0
        const cash = [s.cash_usd_cents > 0 && usd(s.cash_usd_cents), s.cash_bs_cents > 0 && bs(s.cash_bs_cents)].filter(Boolean)
        return (
          <section key={s.store_name} aria-label={s.store_name}>
            {stores.length > 1 && <h2>{s.store_name}</h2>}
            <div className={`earn-net ${owes ? 'owes' : ''}`}>
              <span>{owes ? 'Debes entregar en caja' : s.net_usd_cents ? 'El restaurante te debe' : 'Saldo'}</span>
              <strong>{s.net_usd_cents ? usd(Math.abs(s.net_usd_cents)) : 'Estás al día'}</strong>
              {s.net_usd_cents !== 0 && s.net_bs_cents !== null && <span>{bs(Math.abs(s.net_bs_cents))} a la tasa BCV</span>}
            </div>
            <dl>
              <div>
                <dt>Ganado hoy</dt>
                <dd>{usd(s.earned_usd_cents)}</dd>
              </div>
              <div>
                <dt>Carreras hoy</dt>
                <dd>{s.rides.length}</dd>
              </div>
              <div>
                <dt>Efectivo que llevas</dt>
                <dd>{cash.length ? cash.join(' y ') : 'Nada'}</dd>
              </div>
            </dl>
            {s.rides.length > 0 && (
              <details>
                <summary>Ver las carreras de hoy</summary>
                <ul>
                  {s.rides.map((r) => (
                    <li key={r.number}>
                      <span>
                        Pedido #{r.number}
                        <small>
                          {hour.format(new Date(r.delivered_at))}
                          {r.cash_currency && ` · cobraste ${r.cash_currency === 'usd' ? usd(r.cash_cents) : bs(r.cash_cents)}`}
                        </small>
                      </span>
                      <b>{usd(r.earned_usd_cents)}</b>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <h3>Tus abonos</h3>
            {s.payouts.length === 0 ? (
              <p>Aquí verás cada abono con su referencia.</p>
            ) : (
              <ul>
                {s.payouts.map((p, i) => (
                  <li key={i}>
                    <span>
                      {STATUS[p.status] ?? p.status}
                      <small>
                        {p.at && day.format(new Date(p.at))}
                        {p.reference && ` · Ref. ${p.reference}`}
                      </small>
                    </span>
                    <b>{p.amount_ves_cents !== null ? bs(p.amount_ves_cents) : usd(p.amount_usd_cents)}</b>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}
