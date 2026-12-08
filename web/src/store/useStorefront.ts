import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { Storefront } from '../lib/types'

const REFRESH_MS = 60_000
const keyFor = (slug: string) => `cf.store.${slug}`

/** La última tienda que se vio, para abrir el menú aunque no haya señal. */
function saved(slug: string): Storefront | null {
  try {
    const raw = localStorage.getItem(keyFor(slug))
    return raw ? (JSON.parse(raw) as Storefront) : null
  } catch {
    return null
  }
}

/** Carga la tienda y la refresca al volver a la pestaña y cada minuto (precios y tasa al día). */
export function useStorefront(slug: string) {
  const [data, setData] = useState<Storefront | null>(() => saved(slug))
  const [error, setError] = useState<ApiError | null>(null)

  const load = useCallback(async () => {
    try {
      const sf = await api<Storefront>(`/api/public/stores/${encodeURIComponent(slug)}`)
      setData(sf)
      setError(null)
      try {
        localStorage.setItem(keyFor(slug), JSON.stringify(sf))
      } catch {
        /* sin almacenamiento: solo no abrirá sin señal */
      }
    } catch (e) {
      setError(e instanceof ApiError ? e : new ApiError(0, 'Algo salió mal.'))
    }
  }, [slug])

  useEffect(() => {
    load()
    const onVisible = () => document.visibilityState === 'visible' && load()
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(load, REFRESH_MS)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [load])

  return { data, error, reload: load }
}
