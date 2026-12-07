import { Link } from 'react-router-dom'
import type { Me } from '../lib/types'

export default function PanelHeader({ title, me, onLogout }: { title: string; me: Me; onLogout: () => void }) {
  return (
    <header className="panel-header">
      <div>
        <p className="brand-word">CuadreFly</p>
        <h1>{title}</h1>
      </div>
      <div className="panel-user">
        {me.is_superadmin && (
          <Link className="btn btn-ghost" to="/panel/admin">
            Tiendas
          </Link>
        )}
        <span>{me.full_name}</span>
        <button className="btn btn-ghost" onClick={onLogout}>
          Salir
        </button>
      </div>
    </header>
  )
}
