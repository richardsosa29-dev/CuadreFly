import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../lib/api'
import type { Storefront } from '../lib/types'

const REFRESH_MS = 60_000

/** Carga la tienda y la refresca al volver a la pestaña y cada minuto (precios y tasa al día). */
export function useStorefront(slug: string) {
  const [data, setData] = useState<Storefront | null>(null)
  const [error, setError] = useState<ApiError | null>(null)

  const load = useCallback(async () => {
    try {
      const sf = await api<Storefront>(`/api/public/stores/${encodeURIComponent(slug)}`)
      setData(sf)
      setError(null)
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
