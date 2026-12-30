import { lazy, Suspense, useEffect, useState } from 'react'
import { Link, Navigate, Route, Routes, useParams } from 'react-router-dom'
import DevBank from './DevBank'
import Landing from './landing/Landing'
import PanelApp from './panel/PanelApp'
import StoreApp from './store/StoreApp'

// La página del motorizado: se abre con el enlace que le manda la caja.
const DriverPage = lazy(() => import('./driver/DriverPage'))

// «tiendas» es el destino del CNAME de los dominios propios (docs/DESPLIEGUE.md §9).
const RESERVED = new Set(['www', 'app', 'panel', 'admin', 'api', 'tiendas'])

// Dominio raíz de las tiendas, fijado al compilar (VITE_ROOT_DOMAIN). laesquina.<dominio> abre esa tienda.
const ROOT_DOMAIN = (import.meta.env.VITE_ROOT_DOMAIN ?? 'cuadrefly.app').toLowerCase()

/** La tienda se identifica por subdominio: laesquina.localhost o laesquina.<dominio raíz>. */
export function slugFromHost(hostname: string): string | null {
  const host = hostname.toLowerCase()
  const parts = host.split('.')
  let candidate: string | null = null
  if (parts.length === 2 && parts[1] === 'localhost') candidate = parts[0]
  if (host.endsWith(`.${ROOT_DOMAIN}`) && parts.length === ROOT_DOMAIN.split('.').length + 1) candidate = parts[0]
  return candidate && !RESERVED.has(candidate) ? candidate : null
}

/**
 * Hosts de la plataforma, que nunca son el dominio propio de una tienda: el dominio raíz y sus
 * subdominios, localhost y <slug>.localhost, una IP (la laptop en la red local) y el túnel temporal.
 */
export function isPlatformHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return (
    host === ROOT_DOMAIN ||
    host.endsWith(`.${ROOT_DOMAIN}`) ||
    host === 'localhost' ||
    /^[^.]+\.localhost$/.test(host) ||
    /^[\d.]+$/.test(host) ||
    host.includes(':') || // IPv6
    host.endsWith('.trycloudflare.com')
  )
}

const HOST_CACHE = 'cf.host.'

function cachedHostSlug(host: string): string | null {
  try {
    return localStorage.getItem(HOST_CACHE + host)
  } catch {
    return null
  }
}

function rememberHostSlug(host: string, slug: string | null) {
  try {
    if (slug) localStorage.setItem(HOST_CACHE + host, slug)
    else localStorage.removeItem(HOST_CACHE + host)
  } catch {
    /* sin almacenamiento: se vuelve a preguntar en cada visita */
  }
}

/**
 * Dominio propio (pedidos.mirestaurante.com): la API dice qué tienda vive ahí. `null` si el dominio no
 * está aprobado; lanza si no hay conexión, para no olvidar una tienda que sí existe.
 */
export async function resolveCustomDomain(hostname: string): Promise<string | null> {
  const res = await fetch(`/api/public/domains/resolve?host=${encodeURIComponent(hostname)}`)
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`resolve ${res.status}`)
  const body = (await res.json()) as { slug: string }
  return body.slug
}

/** La tienda de este host: undefined mientras se consulta un dominio propio. */
function useHostSlug(hostname: string): string | null | undefined {
  const host = hostname.toLowerCase()
  const platform = isPlatformHost(host)
  // Con lo último que se supo, la tienda instalada abre al instante y sin señal; luego se confirma.
  const [slug, setSlug] = useState<string | null | undefined>(() =>
    platform ? slugFromHost(host) : (cachedHostSlug(host) ?? undefined),
  )

  useEffect(() => {
    if (platform) return
    let alive = true
    resolveCustomDomain(host)
      .then((found) => {
        rememberHostSlug(host, found)
        if (alive) setSlug(found)
      })
      .catch(() => {
        if (alive) setSlug((prev) => prev ?? null)
      })
    return () => {
      alive = false
    }
  }, [host, platform])

  return slug
}

export default function App() {
  const hostSlug = useHostSlug(window.location.hostname)
  const customHost = !isPlatformHost(window.location.hostname)

  // Un instante, mientras se pregunta de qué tienda es este dominio.
  if (hostSlug === undefined) return <div className="host-loading" aria-busy="true" />

  return (
    <Routes>
      <Route path="/panel/*" element={<PanelApp />} />
      <Route
        path="/moto"
        element={
          <Suspense fallback={<div className="host-loading" aria-busy="true" />}>
            <DriverPage />
          </Suspense>
        }
      />
      {hostSlug ? (
        <Route path="/*" element={<StoreApp slug={hostSlug} base="" />} />
      ) : customHost ? (
        <Route path="*" element={<UnknownDomain />} />
      ) : (
        <>
          {/* Respaldo por ruta, para la URL temporal del túnel que no admite subdominios. */}
          <Route path="/t/:slug/*" element={<StoreFromPath />} />
          {/* El banco simulado y el índice de demo solo existen en la laptop. */}
          {import.meta.env.DEV && <Route path="/banco" element={<DevBank />} />}
          {/* Dominio raíz: la página pública de venta. */}
          <Route path="/" element={<Landing />} />
          {import.meta.env.DEV && <Route path="/demo" element={<DevIndex />} />}
          <Route path="*" element={<Navigate to="/" replace />} />
        </>
      )}
    </Routes>
  )
}

/** Un dominio que apunta a CuadreFly pero todavía no está aprobado para ninguna tienda. */
function UnknownDomain() {
  return (
    <main className="dev-index">
      <h1>Esta tienda todavía no está lista</h1>
      <p>
        El dominio <strong>{window.location.hostname}</strong> apunta a CuadreFly, pero aún no está conectado a ninguna
        tienda. Si es tu dominio, revisa su estado en el panel, en «Mi tienda».
      </p>
      <p>
        <a href={`https://${ROOT_DOMAIN}/panel`}>Ir al panel de CuadreFly</a>
      </p>
    </main>
  )
}

function StoreFromPath() {
  const { slug = '' } = useParams()
  return <StoreApp key={slug} slug={slug} base={`/t/${slug}`} />
}

function DevIndex() {
  const port = window.location.port ? `:${window.location.port}` : ''
  return (
    <main className="dev-index">
      <h1>CuadreFly · demo local</h1>
      <p>Tiendas de demo:</p>
      <ul>
        {[
          ['laesquina', 'Arepera La Esquina'],
          ['brasaypan', 'Brasa y Pan'],
        ].map(([slug, name]) => (
          <li key={slug}>
            <a href={`http://${slug}.localhost${port}/`}>{name}</a> · <Link to={`/t/${slug}`}>por ruta</Link>
          </li>
        ))}
      </ul>
      <p>
        <Link to="/panel">Panel del restaurante</Link>
      </p>
      <p>
        <Link to="/banco">Banco simulado (R4)</Link>
      </p>
    </main>
  )
}
