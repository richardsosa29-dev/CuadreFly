import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { api, ApiError } from '../lib/api'
import type { Me, TenantRow, TenantStatus } from '../lib/types'
import PanelHeader from '../panel/PanelHeader'
import AdminContacts from './AdminContacts'
import AdminDomains from './AdminDomains'
import CreateTenantForm from './CreateTenantForm'

const STATUS_LABELS: Record<TenantStatus, string> = {
  trial: 'Prueba',
  active: 'Activa',
  payment_due: 'Pago pendiente',
  suspended: 'Suspendida',
  onboarding: 'En alta',
}
const EDITABLE: TenantStatus[] = ['trial', 'active', 'suspended']
const PLAN_LABELS: Record<TenantRow['plan'], string> = { esencial: 'Arranque', pro: 'Crece', completo: 'Cadena' }

/** Superadmin: todas las tiendas, su estado y el alta de tiendas nuevas. */
export default function AdminTenants({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const navigate = useNavigate()
  const [rows, setRows] = useState<TenantRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const [filter, setFilter] = useState<'all' | TenantStatus>('all')
  const [rowError, setRowError] = useState<{ slug: string; message: string } | null>(null)

  useEffect(() => {
    api<TenantRow[]>('/api/admin/tenants', { auth: true })
      .then(setRows)
      .catch((e) => setError(e instanceof ApiError ? e.message : 'No pudimos cargar las tiendas.'))
  }, [])

  const counts = useMemo(() => {
    const c: Partial<Record<TenantStatus, number>> = {}
    for (const r of rows ?? []) c[r.status] = (c[r.status] ?? 0) + 1
    return c
  }, [rows])

  async function changeStatus(row: TenantRow, status: TenantStatus) {
    if (status === row.status) return
    if (
      status === 'suspended' &&
      !window.confirm(`¿Suspender «${row.name}»? Su tienda en línea dejará de verse y no recibirá pedidos.`)
    ) {
      return
    }
    await patch(row, { status })
  }

  async function patch(row: TenantRow, change: Partial<Pick<TenantRow, 'plan' | 'status'>>) {
    setRowError(null)
    try {
      const updated = await api<TenantRow>(`/api/admin/tenants/${encodeURIComponent(row.slug)}`, {
        method: 'PATCH',
        auth: true,
        body: JSON.stringify(change),
      })
      setRows((prev) => prev?.map((r) => (r.slug === updated.slug ? updated : r)) ?? null)
    } catch (e) {
      setRowError({ slug: row.slug, message: e instanceof ApiError ? e.message : 'No se guardó el cambio.' })
    }
  }

  async function changePlan(row: TenantRow, plan: TenantRow['plan']) {
    if (
      plan === 'esencial' &&
      !window.confirm(
        `¿Pasar «${row.name}» a Arranque? Deja de cobrar con Pago Móvil en línea, pierde la caja y le queda una sola tarifa de delivery. No se borra nada.`,
      )
    ) {
      return
    }
    await patch(row, { plan })
  }

  const visible = (rows ?? []).filter((r) => filter === 'all' || r.status === filter)

  return (
    <main className="panel-shell">
      <PanelHeader
        title="Tiendas"
        me={me}
        onLogout={() => {
          onLogout()
          navigate('/panel')
        }}
      />

      {error && <p className="notice notice-closed">{error}</p>}
      {!rows && !error && <div className="skeleton-row tall" aria-busy="true" />}

      {rows && (
        <>
          <div className="admin-toolbar">
            <div className="admin-filters" role="group" aria-label="Filtrar por estado">
              <button type="button" className="chip" aria-pressed={filter === 'all'} onClick={() => setFilter('all')}>
                Todas · {rows.length}
              </button>
              {(Object.keys(STATUS_LABELS) as TenantStatus[])
                .filter((s) => counts[s])
                .map((s) => (
                  <button key={s} type="button" className="chip" aria-pressed={filter === s} onClick={() => setFilter(s)}>
                    {STATUS_LABELS[s]} · {counts[s]}
                  </button>
                ))}
            </div>
            {!creating && (
              <button className="btn btn-primary" onClick={() => setCreating(true)}>
                Nueva tienda
              </button>
            )}
          </div>

          {creating && (
            <CreateTenantForm
              onCreated={(t) => setRows((prev) => [...(prev ?? []), t].sort((a, b) => a.name.localeCompare(b.name, 'es')))}
              onCancel={() => setCreating(false)}
            />
          )}

          <AdminContacts />

          <AdminDomains
            onChange={(d) =>
              setRows(
                (prev) =>
                  prev?.map((r) =>
                    r.slug === d.slug ? { ...r, custom_domain: d.domain, domain_status: d.status } : r,
                  ) ?? null,
              )
            }
          />

          <div className="table-wrap" role="region" aria-label="Tiendas" tabIndex={0}>
            <table className="data-table admin-table">
              <thead>
                <tr>
                  <th scope="col">Tienda</th>
                  <th scope="col">Dueño</th>
                  <th scope="col">Plan</th>
                  <th scope="col" className="num">
                    Platos
                  </th>
                  <th scope="col" className="num">
                    Pedidos
                  </th>
                  <th scope="col">Estado</th>
                  <th scope="col">
                    <span className="sr-only">Acciones</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {visible.map((r) => (
                  <tr key={r.slug}>
                    <td className="tenant-cell">
                      <span className="tenant-swatch" style={{ background: r.brand_color }} aria-hidden="true" />
                      <strong>{r.name}</strong>
                      <small className="tenant-sub">
                        {r.slug}
                        {r.city ? ` · ${r.city}` : ''}
                        {r.custom_domain && r.domain_status === 'active' ? ` · ${r.custom_domain}` : ''}
                      </small>
                    </td>
                    <td data-label="Dueño">{r.owners.join(', ') || '—'}</td>
                    <td data-label="Plan">
                      <select
                        aria-label={`Plan de ${r.name}`}
                        value={r.plan}
                        onChange={(e) => changePlan(r, e.target.value as TenantRow['plan'])}
                      >
                        {(Object.keys(PLAN_LABELS) as TenantRow['plan'][]).map((p) => (
                          <option key={p} value={p}>
                            {PLAN_LABELS[p]}
                          </option>
                        ))}
                      </select>
                    </td>
                    <td data-label="Platos" className="num">{r.products}</td>
                    <td data-label="Pedidos" className="num">{r.orders}</td>
                    <td data-label="Estado">
                      {EDITABLE.includes(r.status) ? (
                        <select
                          aria-label={`Estado de ${r.name}`}
                          value={r.status}
                          onChange={(e) => changeStatus(r, e.target.value as TenantStatus)}
                        >
                          {EDITABLE.map((s) => (
                            <option key={s} value={s}>
                              {STATUS_LABELS[s]}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="pill">{STATUS_LABELS[r.status]}</span>
                      )}
                      {rowError?.slug === r.slug && (
                        <small className="form-error" role="alert">
                          {rowError.message}
                        </small>
                      )}
                    </td>
                    <td className="tenant-action">
                      <Link to={`/panel/${r.slug}`}>Entrar como soporte</Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {visible.length === 0 && <p className="empty">No hay tiendas con ese estado.</p>}
        </>
      )}
    </main>
  )
}
