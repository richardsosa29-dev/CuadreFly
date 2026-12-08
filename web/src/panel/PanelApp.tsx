import { lazy, Suspense, useEffect, useState, type FormEvent } from 'react'
import { Navigate, NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError, session } from '../lib/api'
import type { Me } from '../lib/types'
import CashPanel from './CashPanel'
import ChangePassword from './ChangePassword'
import PanelHeader from './PanelHeader'
import { canSeePayments, isManager, type Role } from './roles'

// Solo el superadmin descarga el código de la pantalla de tiendas.
const AdminTenants = lazy(() => import('../admin/AdminTenants'))
// Los ajustes de la tienda solo los abre el dueño o el gerente: se cargan aparte.
const StoreSettings = lazy(() => import('./StoreSettings'))
const DeliverySettings = lazy(() => import('./DeliverySettings'))
import MenuEditor from './MenuEditor'
import OrdersBoard from './OrdersBoard'
import PaymentsPanel from './PaymentsPanel'

export default function PanelApp() {
  const [me, setMe] = useState<Me | null>(null)
  const [checking, setChecking] = useState(Boolean(session.token))

  useEffect(() => {
    if (!session.token) return
    api<Me>('/api/auth/me', { auth: true })
      .then(setMe)
      .catch(() => session.set(null))
      .finally(() => setChecking(false))
  }, [])

  if (checking) return <main className="panel-shell" aria-busy="true" />
  if (!me) return <Login onLogin={setMe} />

  const logout = () => {
    session.set(null)
    setMe(null)
  }

  if (me.must_change_password) return <ChangePassword me={me} onDone={setMe} onLogout={logout} />

  return (
    <Routes>
      <Route index element={<StoreChooser me={me} onLogout={logout} />} />
      <Route
        path="admin"
        element={
          me.is_superadmin ? (
            <Suspense fallback={<main className="panel-shell" aria-busy="true" />}>
              <AdminTenants me={me} onLogout={logout} />
            </Suspense>
          ) : (
            <Navigate to="/panel" replace />
          )
        }
      />
      <Route path=":slug/*" element={<PanelStore me={me} onLogout={logout} />} />
    </Routes>
  )
}

function Login({ onLogin }: { onLogin: (me: Me) => void }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ access_token: string; me: Me }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      session.set(res.access_token)
      onLogin(res.me)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No pudimos entrar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <form className="login-card" onSubmit={submit}>
        <p className="brand-word">CuadreFly</p>
        <h1>Entra a tu panel</h1>
        <label>
          Correo
          <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </label>
        <label>
          Contraseña
          <input
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" disabled={busy}>
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
    </main>
  )
}

function StoreChooser({ me, onLogout }: { me: Me; onLogout: () => void }) {
  if (me.is_superadmin && me.stores.length === 0) return <Navigate to="admin" replace />
  if (!me.is_superadmin && me.stores.length === 1) return <Navigate to={me.stores[0].slug} replace />
  return (
    <main className="panel-shell">
      <PanelHeader title="Elige una tienda" me={me} onLogout={onLogout} />
      {me.stores.length === 0 && <p className="empty">Tu usuario todavía no tiene una tienda asignada.</p>}
      <ul className="store-choices">
        {me.stores.map((s) => (
          <li key={s.slug}>
            <a href={`/panel/${s.slug}`} style={{ borderLeftColor: s.brand_color }}>
              {s.name}
            </a>
          </li>
        ))}
      </ul>
    </main>
  )
}

function PanelStore({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const { slug = '' } = useParams()
  const navigate = useNavigate()
  const store = me.stores.find((s) => s.slug === slug)
  const title = store?.name ?? (me.is_superadmin ? `${slug} (soporte)` : slug)
  // El superadmin entra a cualquier tienda como soporte; el resto, con el puesto que tiene en ella.
  const role: Role = me.is_superadmin ? 'superadmin' : ((store?.role as Role | undefined) ?? 'kitchen')

  return (
    <main className="panel-shell">
      <PanelHeader
        title={title}
        me={me}
        onLogout={() => {
          onLogout()
          navigate('/panel')
        }}
      />
      <nav className="panel-tabs" aria-label="Secciones del panel">
        <NavLink end to={`/panel/${slug}`}>
          Pedidos
        </NavLink>
        {isManager(role) && <NavLink to={`/panel/${slug}/caja`}>Caja</NavLink>}
        {canSeePayments(role) && <NavLink to={`/panel/${slug}/pagos`}>Pagos</NavLink>}
        <NavLink to={`/panel/${slug}/menu`}>Menú</NavLink>
        {isManager(role) && <NavLink to={`/panel/${slug}/mi-tienda`}>Mi tienda</NavLink>}
        {isManager(role) && <NavLink to={`/panel/${slug}/entrega`}>Entrega</NavLink>}
      </nav>
      <Routes>
        <Route index element={<OrdersBoard slug={slug} role={role} />} />
        <Route
          path="caja"
          element={isManager(role) ? <CashPanel slug={slug} /> : <Navigate to={`/panel/${slug}`} replace />}
        />
        <Route
          path="pagos"
          element={canSeePayments(role) ? <PaymentsPanel slug={slug} /> : <Navigate to={`/panel/${slug}`} replace />}
        />
        <Route path="menu" element={<MenuEditor slug={slug} role={role} />} />
        <Route
          path="mi-tienda"
          element={
            isManager(role) ? (
              <Suspense fallback={<div className="skeleton-row tall" aria-busy="true" />}>
                <StoreSettings slug={slug} />
              </Suspense>
            ) : (
              <Navigate to={`/panel/${slug}`} replace />
            )
          }
        />
        <Route
          path="entrega"
          element={
            isManager(role) ? (
              <Suspense fallback={<div className="skeleton-row tall" aria-busy="true" />}>
                <DeliverySettings slug={slug} />
              </Suspense>
            ) : (
              <Navigate to={`/panel/${slug}`} replace />
            )
          }
        />
      </Routes>
    </main>
  )
}
