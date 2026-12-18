import { useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'

type Contact = {
  id: string
  name: string
  business: string
  city: string | null
  phone: string
  email: string | null
  message: string | null
  status: 'new' | 'done'
  created_at: string
}

const fmtDate = (iso: string) =>
  new Date(iso).toLocaleString('es-VE', { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'America/Caracas' })

const prettyPhone = (p: string) => (p.startsWith('58') ? `0${p.slice(2, 5)}-${p.slice(5, 8)}-${p.slice(8)}` : p)

/** Superadmin: lo que la gente dejó en la zona de contacto de la página de venta. */
export default function AdminContacts() {
  const [rows, setRows] = useState<Contact[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [showDone, setShowDone] = useState(false)

  useEffect(() => {
    api<Contact[]>('/api/admin/contacts', { auth: true })
      .then(setRows)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar los contactos.'))
  }, [])

  async function mark(row: Contact, status: Contact['status']) {
    setBusy(row.id)
    try {
      const updated = await api<Contact>(`/api/admin/contacts/${row.id}`, {
        auth: true,
        method: 'PATCH',
        body: JSON.stringify({ status }),
      })
      setRows((prev) => prev?.map((r) => (r.id === updated.id ? updated : r)) ?? null)
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se guardó el cambio.')
    } finally {
      setBusy(null)
    }
  }

  if (error) return <p className="notice notice-closed">{error}</p>
  if (!rows) return null
  const pending = rows.filter((r) => r.status === 'new')
  const shown = showDone ? rows : pending

  return (
    <section className="card-section admin-domains" aria-labelledby="admin-contacts-title">
      <h2 id="admin-contacts-title">
        Contactos de la página de venta{' '}
        {pending.length > 0 && <span className="pill pill-warn">{pending.length} por atender</span>}
      </h2>
      {shown.length === 0 ? (
        <p className="hint">{rows.length ? 'Todo atendido.' : 'Todavía nadie dejó sus datos.'}</p>
      ) : (
        <ul className="admin-domain-list">
          {shown.map((r) => (
            <li key={r.id}>
              <div className="admin-domain-main">
                <strong className="admin-domain-name">
                  {r.business} · {r.name}
                </strong>
                <small className="tenant-sub">{[r.city, fmtDate(r.created_at)].filter(Boolean).join(' · ')}</small>
                {r.message && <small className="hint">«{r.message}»</small>}
                <small>
                  <a href={`https://wa.me/${r.phone}`} target="_blank" rel="noreferrer">
                    WhatsApp {prettyPhone(r.phone)}
                  </a>
                  {r.email && (
                    <>
                      {' · '}
                      <a href={`mailto:${r.email}`}>{r.email}</a>
                    </>
                  )}
                </small>
              </div>
              <div className="admin-domain-actions">
                {r.status === 'new' ? (
                  <button
                    type="button"
                    className="btn small btn-primary"
                    disabled={busy === r.id}
                    onClick={() => void mark(r, 'done')}
                  >
                    Marcar atendido
                  </button>
                ) : (
                  <button
                    type="button"
                    className="btn small btn-ghost"
                    disabled={busy === r.id}
                    onClick={() => void mark(r, 'new')}
                  >
                    Volver a pendiente
                  </button>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.length > pending.length && (
        <button type="button" className="link-btn" onClick={() => setShowDone((v) => !v)}>
          {showDone ? 'Ver solo los pendientes' : `Ver también los atendidos (${rows.length - pending.length})`}
        </button>
      )}
    </section>
  )
}
