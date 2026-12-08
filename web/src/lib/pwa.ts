import { useEffect, useState, useSyncExternalStore } from 'react'

/** Tienda instalable: service worker, estado de la conexión e instalación en la pantalla de inicio. */

type InstallPromptEvent = Event & {
  prompt: () => Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

// Chrome/Android avisa una sola vez que la tienda se puede instalar, a veces antes de que React
// monte la tienda; por eso se escucha desde que carga este módulo.
let deferredPrompt: InstallPromptEvent | null = null
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((l) => l())
const subscribePrompt = (cb: () => void) => {
  listeners.add(cb)
  return () => {
    listeners.delete(cb)
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault() // la tienda muestra su propia tarjeta en vez del aviso del navegador
    deferredPrompt = e as InstallPromptEvent
    emit()
  })
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    emit()
  })
}

export function registerStoreWorker() {
  // Solo en contexto seguro (https o localhost): por IP de la red local el navegador no lo permite.
  if (!('serviceWorker' in navigator) || !window.isSecureContext) return
  navigator.serviceWorker.register('/sw.js').catch(() => {
    /* sin service worker la tienda funciona igual; solo no abre sin señal */
  })
}

/** Pone en el <head> el manifest y los íconos de esta tienda (cada tienda se instala con su nombre). */
export function useStoreHead(slug: string, base: string, name: string | undefined) {
  useEffect(() => {
    const api = `/api/public/stores/${encodeURIComponent(slug)}`
    const tags = [
      el('link', { rel: 'manifest', href: `${api}/manifest.webmanifest?base=${encodeURIComponent(base)}` }),
      el('link', { rel: 'apple-touch-icon', href: `${api}/icon-192.png` }),
      el('meta', { name: 'mobile-web-app-capable', content: 'yes' }),
      el('meta', { name: 'apple-mobile-web-app-capable', content: 'yes' }),
      el('meta', { name: 'apple-mobile-web-app-status-bar-style', content: 'default' }),
      el('meta', { name: 'apple-mobile-web-app-title', content: name ?? '' }),
    ]
    tags.forEach((t) => document.head.appendChild(t))
    return () => tags.forEach((t) => t.remove())
  }, [slug, base, name])
}

function el(tag: 'link' | 'meta', attrs: Record<string, string>) {
  const node = document.createElement(tag)
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
  return node
}

function subscribeOnline(cb: () => void) {
  window.addEventListener('online', cb)
  window.addEventListener('offline', cb)
  return () => {
    window.removeEventListener('online', cb)
    window.removeEventListener('offline', cb)
  }
}

export function useOnline() {
  return useSyncExternalStore(subscribeOnline, () => navigator.onLine, () => true)
}

export function isStandalone() {
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true
  )
}

/** iOS no tiene botón de instalar: hay que explicar «Compartir → Agregar a inicio». */
function isIosSafari() {
  const ua = navigator.userAgent
  const ios = /iPhone|iPad|iPod/.test(ua) || (ua.includes('Macintosh') && navigator.maxTouchPoints > 1)
  return ios && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua)
}

export type InstallState =
  | { kind: 'hidden' }
  | { kind: 'prompt'; install: () => Promise<void>; dismiss: () => void }
  | { kind: 'ios'; dismiss: () => void }

export function useInstall(slug: string): InstallState {
  const key = `cf.install.hidden.${slug}`
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(key) === '1'
    } catch {
      return false
    }
  })
  const prompt = useSyncExternalStore(subscribePrompt, () => deferredPrompt, () => null)

  const dismiss = () => {
    setHidden(true)
    try {
      localStorage.setItem(key, '1')
    } catch {
      /* sin almacenamiento: se oculta solo por esta visita */
    }
  }

  if (hidden || isStandalone()) return { kind: 'hidden' }
  if (prompt) {
    return {
      kind: 'prompt',
      dismiss,
      install: async () => {
        await prompt.prompt()
        const { outcome } = await prompt.userChoice
        deferredPrompt = null
        emit()
        if (outcome === 'accepted') dismiss()
      },
    }
  }
  if (isIosSafari()) return { kind: 'ios', dismiss }
  return { kind: 'hidden' }
}

const prefetched = new Set<string>()

/**
 * Con señal, descarga en segundo plano el detalle de cada plato para que el service worker lo
 * guarde: así se pueden elegir opciones y armar el carrito aunque luego se vaya la conexión.
 * No lo hace si el teléfono pidió ahorrar datos.
 */
export function prefetchProducts(slug: string, ids: string[]) {
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection
  if (!navigator.serviceWorker?.controller || !navigator.onLine || conn?.saveData) return
  const pending = ids.filter((id) => !prefetched.has(`${slug}/${id}`))
  if (!pending.length) return
  pending.forEach((id) => prefetched.add(`${slug}/${id}`))

  const run = async () => {
    const queue = [...pending]
    const worker = async () => {
      for (let id = queue.shift(); id; id = queue.shift()) {
        await fetch(`/api/public/stores/${encodeURIComponent(slug)}/products/${id}`).catch(() => {})
      }
    }
    await Promise.all([worker(), worker()]) // de dos en dos, para no competir con lo que el cliente ve
  }
  const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => void }).requestIdleCallback
  if (idle) idle(() => void run())
  else window.setTimeout(() => void run(), 1500)
}
