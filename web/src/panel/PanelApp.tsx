import { lazy, Suspense, useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom'
import { api, ApiError, SESSION_EXPIRED } from '../lib/api'
import { onColor } from '../lib/format'
import type { Me } from '../lib/types'
import ChangePassword from './ChangePassword'
import Home from './Home'
import {
  IconCash,
  IconDelivery,
  IconExternal,
  IconHome,
  IconLogout,
  IconMenu,
  IconOrders,
  IconPayments,
  IconStore,
  IconTeam,
} from './icons'
import { CodeForm, type CodeChallenge } from './LoginCode'
import MenuEditor from './MenuEditor'
import OrdersBoard from './OrdersBoard'
import PanelHeader from './PanelHeader'
import PaymentsPanel from './PaymentsPanel'
import { includes, Upgrade, usePlan } from './plan'
import { canSeePayments, isManager, ROLE_LABELS, type Role } from './roles'
import './panel.css'

// Solo el superadmin descarga el código de la pantalla de tiendas.
const AdminTenants = lazy(() => import('../admin/AdminTenants'))
// Lo que solo abre el dueño o el gerente se carga aparte.
const StoreSettings = lazy(() => import('./StoreSettings'))
const DeliverySettings = lazy(() => import('./DeliverySettings'))
const MenuStudio = lazy(() => import('./MenuStudio'))
const CashPage = lazy(() => import('./CashPage'))
const TeamSettings = lazy(() => import('./TeamSettings'))

/** El panel usa su propia paleta (tinta y rojo); la tienda conserva la suya. */
function usePanelTheme() {
  useEffect(() => {
    document.body.classList.add('theme-panel')
    return () => document.body.classList.remove('theme-panel')
  }, [])
}

export default function PanelApp() {
  usePanelTheme()
  const [me, setMe] = useState<Me | null>(null)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    // Antes el token se guardaba en el navegador: se borra lo que haya quedado.
    try {
      localStorage.removeItem('cf.panel.token')
    } catch {
      /* almacenamiento bloqueado */
    }
    // La cookie de sesión no se puede leer desde aquí: se pregunta a la API quién es.
    api<Me>('/api/auth/me')
      .then(setMe)
      .catch(() => setMe(null))
      .finally(() => setChecking(false))
    const expired = () => setMe(null)
    window.addEventListener(SESSION_EXPIRED, expired)
    return () => window.removeEventListener(SESSION_EXPIRED, expired)
  }, [])

  if (checking) return <main className="panel-shell" aria-busy="true" />
  if (!me) return <Login onLogin={setMe} />

  const logout = () => {
    setMe(null)
    // Cierra la sesión en el servidor y borra la cookie; si falla la red, vence sola.
    void api('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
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

type GoogleId = {
  accounts: {
    id: {
      initialize: (cfg: { client_id: string; callback: (r: { credential: string }) => void; ux_mode?: string }) => void
      renderButton: (el: HTMLElement, opts: Record<string, string | number>) => void
    }
  }
}

/**
 * «Continuar con Google»: solo aparece si la API tiene GOOGLE_CLIENT_ID. Google da un token firmado
 * que la API verifica; entra solo quien ya tiene acceso a un panel.
 */
function GoogleSignIn({ onLogin, onError }: { onLogin: (me: Me) => void; onError: (msg: string) => void }) {
  const [clientId, setClientId] = useState<string | null>(null)
  const slot = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api<{ google_client_id: string | null }>('/api/auth/options')
      .then((o) => setClientId(o.google_client_id))
      .catch(() => setClientId(null))
  }, [])

  useEffect(() => {
    if (!clientId || !slot.current) return
    const el = slot.current
    const render = () => {
      const google = (window as unknown as { google?: GoogleId }).google
      if (!google) return
      google.accounts.id.initialize({
        client_id: clientId,
        callback: async ({ credential }) => {
          try {
            const res = await api<{ me: Me }>('/api/auth/google', { method: 'POST', body: JSON.stringify({ credential }) })
            onLogin(res.me)
          } catch (err) {
            onError(err instanceof ApiError ? err.message : 'No pudimos entrar con Google.')
          }
        },
      })
      google.accounts.id.renderButton(el, {
        theme: 'outline',
        size: 'large',
        text: 'continue_with',
        shape: 'pill',
        locale: 'es',
        width: Math.min(360, el.clientWidth || 320),
      })
    }
    const existing = document.querySelector<HTMLScriptElement>('script[data-google-gsi]')
    if (existing) {
      if ((window as unknown as { google?: GoogleId }).google) render()
      else existing.addEventListener('load', render, { once: true })
      return
    }
    const script = document.createElement('script')
    script.src = 'https://accounts.google.com/gsi/client'
    script.async = true
    script.dataset.googleGsi = '1'
    script.addEventListener('load', render, { once: true })
    document.head.appendChild(script)
  }, [clientId, onLogin, onError])

  if (!clientId) return null
  return (
    <div className="login-google">
      <span className="login-or">o</span>
      <div ref={slot} className="login-google-btn" />
    </div>
  )
}

export function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <svg viewBox="0 0 32 32" width="32" height="32">
        <rect width="32" height="32" rx="7" fill="#d1310f" />
        <path d="M9 17.5l4.5 4.5L23 11" fill="none" stroke="#fff" strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </span>
  )
}

export function Login({
  onLogin,
  title = 'Entra a tu panel',
  hint = 'Usa el correo y la contraseña de tu restaurante.',
}: {
  onLogin: (me: Me) => void
  title?: string
  hint?: string
}) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [pending, setPending] = useState<CodeChallenge | null>(null)

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await api<{ me: Me | null; code: CodeChallenge | null }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      setPassword('')
      if (res.me) onLogin(res.me)
      else setPending(res.code)
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'No pudimos entrar.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="login">
      <section className="login-art" aria-hidden="true">
        <div className="login-art-text">
          <p className="login-kicker">Hecho para restaurantes en Venezuela</p>
          <h2>
            Tu tienda online,
            <br />
            cuadrada sola.
          </h2>
          <ul>
            <li>Pedidos por delivery y pick-up en tiempo real</li>
            <li>Pago Móvil que se confirma solo</li>
            <li>Caja del día en $ y en Bs</li>
          </ul>
        </div>
      </section>
      {pending ? (
        <div className="login-card">
          <div className="login-brand">
            <BrandMark />
            <span>CuadreFly</span>
          </div>
          <h1>Revisa tu correo</h1>
          <CodeForm
            pending={pending}
            submitLabel="Entrar"
            cancelLabel="Volver"
            onCancel={() => setPending(null)}
            onSubmit={async (code) => {
              const res = await api<{ me: Me }>('/api/auth/login/code', {
                method: 'POST',
                body: JSON.stringify({ challenge: pending.challenge, code }),
              })
              onLogin(res.me)
            }}
            onResend={async () =>
              setPending(
                await api<CodeChallenge>('/api/auth/login/code/resend', {
                  method: 'POST',
                  body: JSON.stringify({ challenge: pending.challenge }),
                }),
              )
            }
          />
        </div>
      ) : (
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">
          <BrandMark />
          <span>CuadreFly</span>
        </div>
        <h1>{title}</h1>
        <p className="login-sub">{hint}</p>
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
        <button className="btn btn-primary big" disabled={busy}>
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
        <GoogleSignIn onLogin={onLogin} onError={setError} />
      </form>
      )}
    </main>
  )
}

function StoreChooser({ me, onLogout }: { me: Me; onLogout: () => void }) {
  if (me.is_superadmin && me.stores.length === 0) return <Navigate to="admin" replace />
  // El motorizado no tiene panel: trabaja en /moto.
  const stores = me.stores.filter((s) => s.role !== 'rider')
  const rides = stores.length < me.stores.length
  if (!me.is_superadmin && stores.length === 0 && rides) return <Navigate to="/moto" replace />
  if (!me.is_superadmin && stores.length === 1 && !rides) return <Navigate to={stores[0].slug} replace />
  return (
    <main className="panel-shell">
      <PanelHeader title="Elige una tienda" me={me} onLogout={onLogout} />
      {rides && (
        <p>
          <Link className="btn btn-outline" to="/moto">
            Ir a mis entregas
          </Link>
        </p>
      )}
      {me.stores.length === 0 && <p className="empty">Tu usuario todavía no tiene una tienda asignada.</p>}
      <ul className="store-choices">
        {stores.map((s) => (
          <li key={s.slug}>
            <Link to={`/panel/${s.slug}`}>
              <span className="store-avatar" style={{ background: s.brand_color, color: onColor(s.brand_color) }}>
                {s.name.charAt(0)}
              </span>
              <span>
                <strong>{s.name}</strong>
                <small>{ROLE_LABELS[s.role as Role] ?? s.role}</small>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </main>
  )
}

type NavItem = { to: string; label: string; icon: ReactNode; show: boolean; end?: boolean }

const TITLES: Record<string, string> = {
  '': 'Inicio',
  pedidos: 'Pedidos',
  caja: 'Caja',
  pagos: 'Pagos',
  menu: 'Menú',
  'mi-tienda': 'Mi tienda',
  entrega: 'Entrega y horarios',
  equipo: 'Equipo',
}

function PanelStore({ me, onLogout }: { me: Me; onLogout: () => void }) {
  const { slug = '' } = useParams()
  const navigate = useNavigate()
  const location = useLocation()
  const store = me.stores.find((s) => s.slug === slug)
  const name = store?.name ?? (me.is_superadmin ? `${slug} (soporte)` : slug)
  // El superadmin entra a cualquier tienda como soporte; el resto, con el puesto que tiene en ella.
  const role: Role = me.is_superadmin ? 'superadmin' : ((store?.role as Role | undefined) ?? 'kitchen')
  const manager = isManager(role)
  const brand = store?.brand_color ?? '#d1310f'
  const base = `/panel/${slug}`
  const plan = usePlan(slug)
  const section = location.pathname.slice(base.length).split('/').filter(Boolean)[0] ?? ''

  const nav: NavItem[] = [
    { to: base, label: 'Inicio', icon: <IconHome />, show: manager, end: true },
    { to: `${base}/pedidos`, label: 'Pedidos', icon: <IconOrders />, show: true },
    { to: `${base}/caja`, label: 'Caja', icon: <IconCash />, show: canSeePayments(role) },
    { to: `${base}/pagos`, label: 'Pagos', icon: <IconPayments />, show: canSeePayments(role) },
    { to: `${base}/menu`, label: 'Menú', icon: <IconMenu />, show: true },
    { to: `${base}/mi-tienda`, label: 'Mi tienda', icon: <IconStore />, show: manager },
    { to: `${base}/entrega`, label: 'Entrega', icon: <IconDelivery />, show: manager },
    { to: `${base}/equipo`, label: 'Equipo', icon: <IconTeam />, show: manager },
  ]

  if (role === 'rider') return <Navigate to="/moto" replace />

  const exit = () => {
    onLogout()
    navigate('/panel')
  }
  const lazyPage = (el: ReactNode) => <Suspense fallback={<div className="skeleton-row tall" aria-busy="true" />}>{el}</Suspense>
  const toOrders = <Navigate to={`${base}/pedidos`} replace />

  return (
    <div className="cf-panel">
      <aside className="side">
        <div className="side-brand">
          <BrandMark />
          <span>CuadreFly</span>
        </div>

        <div className="side-store">
          <span className="store-avatar" style={{ background: brand, color: onColor(brand) } as CSSProperties}>
            {name.charAt(0)}
          </span>
          <span className="side-store-text">
            <strong>{name}</strong>
            <small>
              <span className={manager && plan ? 'side-role' : undefined}>{ROLE_LABELS[role]}</span>
              {manager && plan && <span>Plan {plan.name}</span>}
            </small>
          </span>
        </div>

        <nav className="side-nav" aria-label="Secciones del panel">
          {nav
            .filter((n) => n.show)
            .map((n) => (
              <NavLink key={n.to} to={n.to} end={n.end}>
                {n.icon}
                <span>{n.label}</span>
              </NavLink>
            ))}
        </nav>

        <div className="side-foot">
          <a className="side-link" href={`/t/${slug}`} target="_blank" rel="noreferrer">
            <IconExternal />
            <span>Ver mi tienda</span>
          </a>
          {me.is_superadmin && (
            <Link className="side-link" to="/panel/admin">
              <IconStore />
              <span>Todas las tiendas</span>
            </Link>
          )}
          <div className="side-user">
            <span className="user-avatar" aria-hidden="true">
              {me.full_name.charAt(0)}
            </span>
            <span className="side-user-text">
              <strong>{me.full_name}</strong>
              <small>{me.email}</small>
            </span>
            <button className="icon-btn" onClick={exit} aria-label="Salir" title="Salir">
              <IconLogout />
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <h1>{TITLES[section] ?? name}</h1>
          <a className="btn btn-outline small" href={`/t/${slug}`} target="_blank" rel="noreferrer">
            <IconExternal size={16} /> Ver tienda
          </a>
        </header>
        <div className="content" key={section}>
          <Routes>
            <Route index element={manager ? <Home slug={slug} firstName={me.full_name.split(' ')[0]} plan={plan} /> : toOrders} />
            <Route path="pedidos" element={<OrdersBoard slug={slug} role={role} dispatch={includes(plan, 'gps')} />} />
            <Route
              path="caja"
              element={
                !canSeePayments(role) ? (
                  toOrders
                ) : !plan ? (
                  <div className="skeleton-row tall" aria-busy="true" />
                ) : includes(plan, 'cash') ? (
                  lazyPage(<CashPage slug={slug} role={role} />)
                ) : (
                  <Upgrade
                    title="La caja del día viene con el plan Crece"
                    text="Cuánto vendiste, por qué método te pagaron y a qué hora entran más pedidos, sin sumar a mano."
                    storeName={name}
                  />
                )
              }
            />
            <Route
              path="pagos"
              element={canSeePayments(role) ? <PaymentsPanel slug={slug} plan={plan} storeName={name} /> : toOrders}
            />
            <Route
              path="menu"
              element={manager ? lazyPage(<MenuStudio slug={slug} />) : <MenuEditor slug={slug} role={role} />}
            />
            <Route path="mi-tienda" element={manager ? lazyPage(<StoreSettings slug={slug} />) : toOrders} />
            <Route path="entrega" element={manager ? lazyPage(<DeliverySettings slug={slug} plan={plan} storeName={name} />) : toOrders} />
            <Route
              path="equipo"
              element={manager ? lazyPage(<TeamSettings slug={slug} role={role} storeName={name} riders={includes(plan, 'cash')} />) : toOrders}
            />
            <Route path="*" element={<Navigate to={base} replace />} />
          </Routes>
        </div>
      </div>
    </div>
  )
}
