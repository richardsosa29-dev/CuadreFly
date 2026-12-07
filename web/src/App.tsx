import { Link, Route, Routes, useParams } from 'react-router-dom'
import DevBank from './DevBank'
import PanelApp from './panel/PanelApp'
import StoreApp from './store/StoreApp'

const RESERVED = new Set(['www', 'app', 'panel', 'admin', 'api'])

/** La tienda se identifica por subdominio: laesquina.localhost o laesquina.cuadrefly.app. */
export function slugFromHost(hostname: string): string | null {
  const parts = hostname.toLowerCase().split('.')
  let candidate: string | null = null
  if (parts.length === 2 && parts[1] === 'localhost') candidate = parts[0]
  if (parts.length === 3 && parts[1] === 'cuadrefly' && parts[2] === 'app') candidate = parts[0]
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
          <Route path="/banco" element={<DevBank />} />
          <Route path="*" element={<DevIndex />} />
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
