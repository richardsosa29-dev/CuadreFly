import { useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { DomainRow, DomainStatus } from '../lib/types'
import { DOMAIN_STATUS, when } from '../panel/DomainSettings'

/**
 * Superadmin: dominios propios pedidos por las tiendas. Antes de aprobar uno hay que agregarlo como Custom
 * Hostname en Cloudflare for SaaS (docs/DESPLIEGUE.md §9): aprobar solo hace que la web lo reconozca.
 */
export default function AdminDomains({ onChange }: { onChange: (row: DomainRow) => void }) {
  const [rows, setRows] = useState<DomainRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [rowNote, setRowNote] = useState<{ slug: string; ok: boolean; text: string } | null>(null)

  useEffect(() => {
    api<DomainRow[]>('/api/admin/domains', { auth: true })
      .then(setRows)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar los dominios.'))
  }, [])

  async function act(row: DomainRow, path: string, init: RequestInit) {
    setBusy(row.slug)
    setRowNote(null)
    try {
      const updated = await api<DomainRow>(path, { ...init, auth: true })
      setRows((prev) => prev?.map((r) => (r.slug === updated.slug ? updated : r)) ?? null)
      onChange(updated)
      if (updated.check_message) setRowNote({ slug: row.slug, ok: !!updated.dns_ok, text: updated.check_message })
    } catch (e) {
      setRowNote({ slug: row.slug, ok: false, text: e instanceof ApiError ? e.message : 'No se guardó el cambio.' })
    } finally {
      setBusy(null)
    }
  }

  const base = (slug: string) => `/api/admin/domains/${encodeURIComponent(slug)}`
  const review = (row: DomainRow, status: DomainStatus) => {
    let note: string | null = null
    if (status === 'rejected') {
      note = window.prompt(`¿Por qué se rechaza ${row.domain}? El dueño verá este mensaje.`)?.trim() || null
      if (!note) return
    }
    if (
      status === 'active' &&
      !window.confirm(
        `¿Ya agregaste ${row.domain} en Cloudflare (Custom Hostnames) y tiene el certificado activo?\n\n` +
          'Al aprobarlo, la tienda abre en ese dominio.',
      )
    ) {
      return
    }
    void act(row, base(row.slug), { method: 'PATCH', body: JSON.stringify({ status, note }) })
  }

  if (error) return <p className="notice notice-closed">{error}</p>
  if (!rows || rows.length === 0) return null
  const pending = rows.filter((r) => r.status === 'pending').length

  return (
    <section className="card-section admin-domains" aria-labelledby="admin-domains-title">
      <h2 id="admin-domains-title">
        Dominios propios {pending > 0 && <span className="pill pill-warn">{pending} por revisar</span>}
      </h2>
      <ul className="admin-domain-list">
        {rows.map((r) => (
          <li key={r.slug}>
            <div className="admin-domain-main">
              <strong className="admin-domain-name">{r.domain}</strong>
              <small className="tenant-sub">
                {r.name} · {r.slug}
              </small>
              <span className="admin-domain-state">
                <span className={DOMAIN_STATUS[r.status ?? 'pending'].className}>
                  {DOMAIN_STATUS[r.status ?? 'pending'].label}
                </span>
                <small className={r.dns_ok ? 'ok-text' : r.dns_ok === false ? 'form-error' : 'hint'}>
                  {r.dns_ok === null
                    ? 'DNS sin comprobar'
                    : `${r.dns_ok ? 'DNS apunta bien' : 'DNS no apunta'} · ${when(r.checked_at)}`}
                </small>
              </span>
              {r.status === 'rejected' && r.note && <small className="hint">Motivo: {r.note}</small>}
            </div>
            <div className="admin-domain-actions">
              <button
                type="button"
                className="btn small"
                disabled={busy === r.slug}
                onClick={() => act(r, `${base(r.slug)}/check`, { method: 'POST' })}
              >
                Comprobar DNS
              </button>
              {r.status !== 'active' && (
                <button
                  type="button"
                  className="btn small btn-primary"
                  disabled={busy === r.slug}
                  onClick={() => review(r, 'active')}
                >
                  Aprobar
                </button>
              )}
              {r.status !== 'rejected' && (
                <button
                  type="button"
                  className="btn small btn-ghost"
                  disabled={busy === r.slug}
                  onClick={() => review(r, 'rejected')}
                >
                  {r.status === 'active' ? 'Desactivar' : 'Rechazar'}
                </button>
              )}
            </div>
            {rowNote?.slug === r.slug && (
              <small className={rowNote.ok ? 'ok-text' : 'form-error'} role="status">
                {rowNote.text}
              </small>
            )}
          </li>
        ))}
      </ul>
    </section>
  )
}
