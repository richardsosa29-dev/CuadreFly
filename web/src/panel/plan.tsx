import { useEffect, useState } from 'react'
import { api } from '../lib/api'
import { salesLink } from '../lib/sales'

export type Feature = 'online_payment' | 'cash' | 'zones' | 'gps'
export type PlanInfo = { plan: 'esencial' | 'pro' | 'completo'; name: string; features: Feature[] }

/** El plan de la tienda. El límite lo pone la API; aquí solo se decide qué mostrar. */
export function usePlan(slug: string) {
  const [plan, setPlan] = useState<PlanInfo | null>(null)
  useEffect(() => {
    let current = true
    setPlan(null)
    api<PlanInfo>(`/api/panel/${encodeURIComponent(slug)}/plan`, { auth: true })
      .then((p) => current && setPlan(p))
      .catch(() => {})
    return () => {
      current = false
    }
  }, [slug])
  return plan
}

/** Mientras no se sabe el plan no se bloquea nada: si hiciera falta, lo frena la API. */
export const includes = (plan: PlanInfo | null, feature: Feature) => !plan || plan.features.includes(feature)

export function upgradeLink(storeName: string) {
  return salesLink(`Hola, quiero pasar mi tienda «${storeName}» al plan Crece de CuadreFly.`)
}

/** Qué gana la tienda con el plan Crece y cómo pedirlo. */
export function Upgrade({ title, text, storeName }: { title: string; text: string; storeName: string }) {
  return (
    <section className="card upgrade">
      <h2>{title}</h2>
      <p>{text}</p>
      <a className="btn btn-primary" href={upgradeLink(storeName)} target="_blank" rel="noopener noreferrer">
        Pasar a Crece, $35 al mes
      </a>
    </section>
  )
}
