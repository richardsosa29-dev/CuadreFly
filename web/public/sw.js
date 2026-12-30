/* CuadreFly · service worker de la tienda.
 *
 * Objetivo: que la tienda instalada abra y muestre el menú aunque no haya señal. El carrito ya vive
 * en localStorage; aquí se guarda lo necesario para pintar la tienda.
 *
 * - Páginas, código y menú: primero la red (precios y tasa al día); si no responde en unos segundos
 *   o no hay conexión, lo último que se guardó.
 * - Fuentes y archivos con hash: primero lo guardado (no cambian).
 * - Nunca se guarda el panel, la sesión, los pedidos ni nada que no sea GET.
 */

const CACHE = 'cf-tienda-v1'
const SHELL = '/__shell' // la última página de la tienda que se abrió, para abrir sin red
const NETWORK_TIMEOUT_MS = 4000

self.addEventListener('install', () => self.skipWaiting())

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(keys.filter((k) => k.startsWith('cf-') && k !== CACHE).map((k) => caches.delete(k)))
      await self.clients.claim()
    })(),
  )
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return
  const url = new URL(req.url)

  if (url.origin === self.location.origin) {
    if (req.mode === 'navigate') {
      if (url.pathname.startsWith('/panel') || url.pathname.startsWith('/banco')) return
      // /moto también abre sin señal: es la misma aplicación. Sus datos no se guardan aquí.
      event.respondWith(networkFirst(req, SHELL))
      return
    }
    if (url.pathname.startsWith('/assets/')) {
      event.respondWith(cacheFirst(req))
      return
    }
    // En un dominio propio, la tienda pregunta primero de quién es el dominio: también tiene que abrir sin red.
    if (isStoreApi(url.pathname) || url.pathname.startsWith('/api/media/') || url.pathname === '/api/public/domains/resolve') {
      event.respondWith(networkFirst(req))
      return
    }
    // Código en desarrollo (Vite sirve los módulos sin empaquetar).
    if (/^\/(src|node_modules|@vite|@react-refresh|@id|@fs)\b/.test(url.pathname)) {
      event.respondWith(networkFirst(req))
    }
    return
  }

  if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
    event.respondWith(cacheFirst(req))
  }
})

/** Solo el menú, los productos, el manifest y los íconos; nunca pedidos ni horarios de entrega. */
function isStoreApi(path) {
  const m = path.match(/^\/api\/public\/stores\/[^/]+(\/.*)?$/)
  if (!m) return false
  const rest = m[1] || ''
  return (
    rest === '' || rest.startsWith('/products/') || rest === '/manifest.webmanifest' || /^\/icon-\d+\.png$/.test(rest)
  )
}

async function networkFirst(req, cacheKey) {
  const cache = await caches.open(CACHE)
  const key = cacheKey || req
  const network = fetch(req).then(async (res) => {
    if (res.ok) await cache.put(key, res.clone())
    return res
  })
  network.catch(() => {}) // si se responde con la copia, el fallo de la red no es un error
  try {
    return await withTimeout(network, NETWORK_TIMEOUT_MS)
  } catch {
    const cached = await cache.match(key, { ignoreVary: true })
    if (cached) return cached
    // Sin copia guardada: se espera a la red aunque tarde.
    return network
  }
}

async function cacheFirst(req) {
  const cache = await caches.open(CACHE)
  const cached = await cache.match(req)
  if (cached) return cached
  const res = await fetch(req)
  if (res.ok || res.type === 'opaque') await cache.put(req, res.clone())
  return res
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), ms)
    promise.then(
      (v) => {
        clearTimeout(timer)
        resolve(v)
      },
      (e) => {
        clearTimeout(timer)
        reject(e)
      },
    )
  })
}
