import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import './rider.css'
import { api, ApiError, SESSION_EXPIRED } from '../lib/api'
import { usd } from '../lib/format'
import { registerStoreWorker, useInstall } from '../lib/pwa'
import type { Me } from '../lib/types'
import ChangePassword from '../panel/ChangePassword'
import { Login } from '../panel/PanelApp'
import { isOver, isTransient, keep, riderApi, type Active, type Stage } from './api'
import Earnings from './Earnings'
import Ride from './Ride'
import { useGeoTracker } from './useGeoTracker'

const POLL_MS = 10_000
const readHash = () => window.location.hash.slice(1)

/**
 * Modo motorizado. Con enlace (/moto#…) abre un solo pedido, sin cuenta; sin enlace, pide la sesión del
 * equipo y muestra las entregas asignadas.
 */
export default function RiderApp() {
  // Va detrás de «#»: el navegador no lo manda al servidor ni queda en los registros.
  const [token, setToken] = useState(readHash)

  useEffect(() => {
    document.title = 'Entregas · CuadreFly'
    document.body.classList.add('theme-panel', 'theme-rider')
    registerStoreWorker()
    // La barra del teléfono, del color de la página.
    const bar = document.querySelector('meta[name="theme-color"]')
    const before = bar?.getAttribute('content')
    const night = window.matchMedia('(prefers-color-scheme: dark)')
    const tint = () => bar?.setAttribute('content', night.matches ? '#16130f' : '#f1f1ee')
    tint()
    night.addEventListener('change', tint)
    const other = () => setToken(readHash()) // abrió otro enlace con la página ya abierta
    window.addEventListener('hashchange', other)
    return () => {
      window.removeEventListener('hashchange', other)
      night.removeEventListener('change', tint)
      if (before) bar?.setAttribute('content', before)
      document.body.classList.remove('theme-panel', 'theme-rider')
    }
  }, [])

  return token ? <Rides key={token} token={token} /> : <Team />
}

/** Motorizado fijo: entra con su cuenta y puede instalar el acceso directo. */
function Team() {
  const [me, setMe] = useState<Me | null>(null)
  const [checking, setChecking] = useState(true)

  useEffect(() => {
    const tags = [
      ['link', { rel: 'manifest', href: '/moto.webmanifest' }],
      ['link', { rel: 'apple-touch-icon', href: '/iconos/moto-192.png' }],
      ['meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }],
      ['meta', { name: 'apple-mobile-web-app-title', content: 'Entregas' }],
    ] as const
    const nodes = tags.map(([tag, attrs]) => {
      const el = document.createElement(tag)
      for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
      document.head.append(el)
      return el
    })
    const expired = () => setMe(null)
    window.addEventListener(SESSION_EXPIRED, expired)
    api<Me>('/api/auth/me')
      .then((m) => {
        keep.set('me', m)
        setMe(m)
      })
      // Sin señal no se cierra la sesión: se sigue con lo último que se vio.
      .catch((e) => setMe(isTransient(e) ? keep.get<Me | null>('me', null) : null))
      .finally(() => setChecking(false))
    return () => {
      nodes.forEach((n) => n.remove())
      window.removeEventListener(SESSION_EXPIRED, expired)
    }
  }, [])

  const logout = () => {
    keep.set('me', null)
    keep.set('view.equipo', null)
    keep.set('ganancias', null)
    setMe(null)
    void api('/api/auth/logout', { method: 'POST' }).catch(() => undefined)
  }

  if (checking) return <div className="host-loading" aria-busy="true" />
  if (!me) return <Login onLogin={setMe} title="Entra a tus entregas" hint="Usa el correo y la contraseña que te dio el restaurante." />
  if (me.must_change_password) return <ChangePassword me={me} onDone={setMe} onLogout={logout} />
  return <Rides token="" me={me} onLogout={logout} />
}

export type Pending = { status: Stage; pin?: string; note?: string }

function Rides({ token, me, onLogout }: { token: string; me?: Me; onLogout?: () => void }) {
  const viewKey = `view.${token ? token.slice(-16) : 'equipo'}`
  const [data, setData] = useState<Active | null>(() => keep.get<Active | null>(viewKey, null))
  const [ended, setEnded] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [sharing, setSharing] = useState(false)
  const [tab, setTab] = useState<'entregas' | 'ganancias'>('entregas')
  // Cambios de etapa que no pudieron salir por falta de señal, por pedido.
  const [pending, setPending] = useState<Record<string, Pending>>(() => keep.get('pending', {}))

  const load = useCallback(async () => {
    try {
      const next = await riderApi<Active>(token, 'active')
      setData(next)
      keep.set(viewKey, next)
      setProblem(null)
    } catch (e) {
      if (token && isOver(e)) {
        keep.set(viewKey, null)
        setSharing(false)
        setEnded((e as ApiError).message)
      } else if (!isTransient(e)) setProblem((e as ApiError).message)
      else setData((d) => (d ? d : (setProblem('Sin conexión. Reintentamos solos.'), null)))
    }
  }, [token, viewKey])

  useEffect(() => {
    if (ended) return
    void load()
    const timer = window.setInterval(load, POLL_MS)
    window.addEventListener('online', load)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', load)
    }
  }, [load, ended])

  const orders = data?.orders ?? []
  const open = orders.find((o) => o.id === openId) ?? (orders.length === 1 ? orders[0] : null)
  const showing = tab === 'ganancias' && me ? null : open
  // Mientras mira la lista, se sigue transmitiendo la entrega que va en camino.
  const tracked = open ?? orders.find((o) => o.status === 'on_the_way') ?? null

  // Si ya dio el permiso antes, no hace falta otro toque.
  useEffect(() => {
    if (!tracked?.map) return
    navigator.permissions
      ?.query({ name: 'geolocation' })
      .then((p) => p.state === 'granted' && setSharing(true))
      .catch(() => {})
  }, [Boolean(tracked?.map)])

  const gps = useGeoTracker(token, tracked?.map ? tracked.id : null, sharing && !ended, {
    blocked: (why) => {
      setSharing(false)
      setProblem(why)
    },
    over: () => void load(),
  })

  const queue = useCallback((id: string, p: Pending | null) => {
    setPending((all) => {
      const { [id]: _, ...rest } = all
      const next = p ? { ...rest, [id]: p } : rest
      keep.set('pending', next)
      return next
    })
  }, [])

  /** Manda la etapa. Sin señal queda guardada y se reintenta sola; un rechazo se explica en pantalla. */
  const advance = useCallback(
    async (id: string, p: Pending): Promise<string | null> => {
      try {
        const now = await riderApi<{ status: string; stage: Stage | null }>(token, `orders/${id}/status`, p)
        queue(id, null)
        setProblem(null)
        setData((d) => d && { ...d, orders: d.orders.map((o) => (o.id === id ? { ...o, ...now } : o)) })
        void load()
        return null
      } catch (e) {
        if (isTransient(e)) {
          queue(id, p)
          return null
        }
        queue(id, null)
        void load()
        return (e as ApiError).message
      }
    },
    [token, queue, load],
  )

  const retry = useRef(() => {})
  retry.current = () => {
    for (const [id, p] of Object.entries(pending)) void advance(id, p).then((why) => why && setProblem(why))
  }
  const waiting = Object.keys(pending).length > 0
  useEffect(() => {
    if (!waiting) return
    const go = () => navigator.onLine && retry.current()
    const timer = window.setInterval(go, 5000)
    window.addEventListener('online', go)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', go)
    }
  }, [waiting])

  if (ended) {
    return (
      <main className="state-screen">
        <h1>Entrega cerrada</h1>
        <p>{ended}</p>
      </main>
    )
  }
  if (!data) {
    return problem ? (
      <main className="state-screen">
        <h1>No pudimos abrir tus entregas</h1>
        <p>{problem}</p>
        <button type="button" className="btn btn-primary" onClick={() => void load()}>
          Intentar de nuevo
        </button>
      </main>
    ) : (
      <div className="host-loading" aria-busy="true" />
    )
  }

  if (showing) {
    return (
      <Ride
        key={showing.id}
        order={showing}
        gps={gps}
        sharing={sharing}
        onShare={(on) => {
          setProblem(null)
          setSharing(on)
        }}
        pending={pending[showing.id] ?? null}
        problem={problem}
        onAdvance={(p) => advance(showing.id, p)}
        onBack={orders.length > 1 ? () => setOpenId(null) : undefined}
        onLogout={onLogout}
      />
    )
  }
  const alsoPanel = me?.is_superadmin || me?.stores.some((s) => s.role !== 'rider')
  return (
    <main className="rider-list">
      <header>
        <div>
          <p>{data.rider_name}</p>
          <h1>{tab === 'ganancias' ? 'Mis ganancias' : 'Tus entregas'}</h1>
        </div>
        {onLogout && (
          <button type="button" className="btn btn-ghost" onClick={onLogout}>
            Salir
          </button>
        )}
      </header>
      {me && (
        <div className="seg" role="group" aria-label="Qué ver">
          <button type="button" aria-pressed={tab === 'entregas'} onClick={() => setTab('entregas')}>
            Entregas{orders.length > 0 && ` (${orders.length})`}
          </button>
          <button type="button" aria-pressed={tab === 'ganancias'} onClick={() => setTab('ganancias')}>
            Mis ganancias
          </button>
        </div>
      )}
      {problem && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      {tab === 'ganancias' ? (
        <Earnings />
      ) : orders.length === 0 ? (
        <div className="rider-empty">
          <h2>No tienes entregas asignadas</h2>
          <p>Cuando el restaurante te asigne una, aparece aquí sola.</p>
          {alsoPanel && <Link to="/panel">Ir al panel</Link>}
        </div>
      ) : (
        <ul>
          {orders.map((o) => (
            <li key={o.id}>
              <button type="button" onClick={() => setOpenId(o.id)}>
                <strong>
                  #{o.number} · {o.customer_name}
                </strong>
                <span>{o.address}</span>
                <span className="rider-list-foot">
                  <b>{STAGE_LABEL[o.stage ?? ''] ?? (o.ready ? 'Listo para retirar' : 'En preparación')}</b>
                  {o.charge.kind === 'collect' && <span>Cobrar {usd(o.charge.total_usd_cents)}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Install />
    </main>
  )
}

const STAGE_LABEL: Record<string, string> = {
  at_store: 'En el local',
  picked_up: 'Recogido',
  on_the_way: 'En camino',
  arriving: 'Afuera',
}

function Install() {
  const install = useInstall('moto')
  if (install.kind === 'hidden') return null
  return (
    <section className="rider-install">
      <h2>Tenlo en tu pantalla de inicio</h2>
      {install.kind === 'ios' && <p>En Safari pulsa Compartir y luego «Agregar a inicio». La primera vez tendrás que entrar de nuevo.</p>}
      <div>
        {install.kind === 'prompt' && (
          <button type="button" className="btn btn-primary" onClick={() => void install.install()}>
            Instalar
          </button>
        )}
        <button type="button" className="btn btn-ghost" onClick={install.dismiss}>
          Ahora no
        </button>
      </div>
    </section>
  )
}
