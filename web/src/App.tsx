import { Link, Navigate, Route, Routes, useParams } from 'react-router-dom'
import DevBank from './DevBank'
import Landing from './landing/Landing'
import PanelApp from './panel/PanelApp'
import StoreApp from './store/StoreApp'

const RESERVED = new Set(['www', 'app', 'panel', 'admin', 'api'])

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

export default function App() {
  const hostSlug = slugFromHost(window.location.hostname)

  return (
    <Routes>
      <Route path="/panel/*" element={<PanelApp />} />
      {hostSlug ? (
        <Route path="/*" element={<StoreApp slug={hostSlug} base="" />} />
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
