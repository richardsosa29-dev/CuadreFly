import { useEffect, useRef } from 'react'
import type { LiveEvent } from '../panel/useLiveEvents'

/** Canal en vivo de un pedido (estado y moto). Si se cae, la página sigue con su consulta cada 15 s. */
export function useOrderLive(slug: string, orderId: string, enabled: boolean, onEvent: (e: LiveEvent) => void) {
  const handler = useRef(onEvent)
  handler.current = onEvent

  useEffect(() => {
    if (!enabled) return
    let ws: WebSocket | null = null
    let timer: number | undefined
    let retry = 0
    let stopped = false

    function connect() {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
      ws = new WebSocket(
        `${proto}://${window.location.host}/api/public/stores/${encodeURIComponent(slug)}/orders/${encodeURIComponent(orderId)}/ws`,
      )
      ws.onopen = () => (retry = 0)
      ws.onmessage = (msg) => {
        try {
          handler.current(JSON.parse(msg.data) as LiveEvent)
        } catch {
          /* mensaje no válido */
        }
      }
      ws.onclose = () => {
        if (stopped) return
        retry += 1
        timer = window.setTimeout(connect, Math.min(30_000, 1000 * 2 ** retry))
      }
    }

    connect()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      ws?.close()
    }
  }, [slug, orderId, enabled])
}
