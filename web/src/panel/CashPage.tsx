import { useState } from 'react'
import CashPanel from './CashPanel'
import { isManager, type Role } from './roles'
import RidersCash from './RidersCash'
import './settings.css'

/** Caja: las ventas del día (dueño y gerente) y el cuadre de los motorizados (también la caja). */
export default function CashPage({ slug, role }: { slug: string; role: Role }) {
  const [tab, setTab] = useState<'ventas' | 'motorizados'>('ventas')
  if (!isManager(role)) return <RidersCash slug={slug} role={role} />
  return (
    <>
      <div className="seg cash-tabs" role="group" aria-label="Qué ver en la caja">
        <button type="button" aria-pressed={tab === 'ventas'} onClick={() => setTab('ventas')}>
          Ventas del día
        </button>
        <button type="button" aria-pressed={tab === 'motorizados'} onClick={() => setTab('motorizados')}>
          Motorizados
        </button>
      </div>
      {tab === 'ventas' ? <CashPanel slug={slug} /> : <RidersCash slug={slug} role={role} />}
    </>
  )
}
