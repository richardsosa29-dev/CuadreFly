import { useEffect, useRef, useState } from 'react'
import { session } from '../lib/api'

export type LiveEvent = { type: string; [key: string]: unknown }

/** Escucha los eventos del comercio por WebSocket y se reconecta solo si se cae. */
export function useLiveEvents(slug: string, onEvent: (e: LiveEvent) => void) {
  const [connected, setConnected] = useState(false)
  const handler = useRef(onEvent)
  handler.current = onEvent

  useEffect(() => {
    let ws: WebSocket | null = null
    let retry = 0
    let timer: number | undefined
    let stopped = false

    function connect() {
      const proto = window.location.protocol === 'https:' ? 'wss' : 'ws'
      const token = encodeURIComponent(session.token ?? '')
      ws = new WebSocket(`${proto}://${window.location.host}/api/panel/${encodeURIComponent(slug)}/ws?token=${token}`)
      ws.onopen = () => {
        retry = 0
        setConnected(true)
      }
      ws.onmessage = (msg) => {
        try {
          const event = JSON.parse(msg.data) as LiveEvent
          if (event.type !== 'ping') handler.current(event)
        } catch {
          /* mensaje no válido */
        }
      }
      ws.onclose = () => {
        setConnected(false)
        if (stopped) return
        // Reintento con espera creciente, hasta 15 s.
        retry += 1
        timer = window.setTimeout(connect, Math.min(15_000, 1000 * 2 ** Math.min(retry, 4)))
      }
    }

    connect()
    return () => {
      stopped = true
      window.clearTimeout(timer)
      ws?.close()
    }
  }, [slug])

  return connected
}
