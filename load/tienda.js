// Prueba de carga de la tienda con k6 (docker-compose.test.yml → servicio «carga»).
//
// Cada usuario virtual hace lo que hace un cliente real en el teléfono: abre la tienda, mira el menú,
// abre un plato, a veces cotiza el carrito y a veces envía el pedido. Entre paso y paso «lee» unos
// segundos, como una persona. La carga sube por escalones para ver dónde empieza a costarle a la app.
//
//   docker compose -f docker-compose.test.yml --profile pruebas run --rm carga
//   docker compose -f docker-compose.test.yml --profile pruebas run --rm -e PICO=600 carga   # más usuarios
//   … run --rm -e RAPIDA=1 carga        # un minuto, para revisar un cambio
//
// Umbrales (si se pasan, k6 termina con error): menos de 1 % de fallas y el 95 % de las respuestas
// en menos de 1 segundo.

import http from 'k6/http'
import { check, group, sleep } from 'k6'
import { Rate, Trend } from 'k6/metrics'

const BASE = __ENV.BASE_URL || 'http://web'
const PICO = Number(__ENV.PICO || 300)
const STORES = ['laesquina', 'brasaypan']
const HEADERS = { 'Content-Type': 'application/json', 'X-Requested-With': 'cuadrefly' }

const pedidosCreados = new Rate('pedidos_ok')
const tiempoPedido = new Trend('tiempo_pedido', true)

export const options = {
  scenarios: {
    clientes: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: __ENV.RAPIDA ? [
        { duration: '15s', target: PICO },
        { duration: '40s', target: PICO },
        { duration: '5s', target: 0 },
      ] : [
        { duration: '30s', target: Math.round(PICO / 6) },
        { duration: '1m', target: Math.round(PICO / 3) },
        { duration: '1m', target: Math.round((PICO * 2) / 3) },
        { duration: '1m', target: PICO },
        { duration: '1m', target: PICO },
        { duration: '20s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<1000'],
    pedidos_ok: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
}

// Una vez al inicio: los platos sin opciones obligatorias de cada tienda.
export function setup() {
  const menus = {}
  for (const slug of STORES) {
    const res = http.get(`${BASE}/api/public/stores/${slug}`)
    if (res.status !== 200) throw new Error(`No carga la tienda ${slug}: ${res.status}`)
    const products = res
      .json()
      .categories.flatMap((c) => c.products)
      .filter((p) => p.is_available && !p.has_options)
      .map((p) => p.id)
    menus[slug] = products
  }
  return menus
}

const pick = (list) => list[Math.floor(Math.random() * list.length)]

export default function (menus) {
  const slug = pick(STORES)
  const products = menus[slug]

  group('abrir la tienda', () => {
    const page = http.get(`${BASE}/t/${slug}`, { tags: { name: 'pagina tienda' } })
    check(page, { 'página 200': (r) => r.status === 200 })
    const menu = http.get(`${BASE}/api/public/stores/${slug}`, { tags: { name: 'menu' } })
    check(menu, { 'menú 200': (r) => r.status === 200 })
  })
  sleep(2 + Math.random() * 3)

  group('ver un plato', () => {
    const detail = http.get(`${BASE}/api/public/stores/${slug}/products/${pick(products)}`, { tags: { name: 'plato' } })
    check(detail, { 'plato 200': (r) => r.status === 200 })
  })
  sleep(2 + Math.random() * 3)

  const items = [
    { product_id: pick(products), quantity: 4, option_ids: [] },
    { product_id: pick(products), quantity: 4, option_ids: [] },
  ]
  const draft = { fulfillment: 'pickup', items }

  if (Math.random() < 0.5) {
    group('cotizar el carrito', () => {
      const quote = http.post(`${BASE}/api/public/stores/${slug}/quote`, JSON.stringify(draft), {
        headers: HEADERS,
        tags: { name: 'cotizar' },
      })
      check(quote, { 'cotización 200': (r) => r.status === 200 })
    })
    sleep(3 + Math.random() * 4)
  }

  // Los pedidos van a La Esquina (abre de 7:00 a 23:00); Brasa y Pan abre al mediodía y cierra los
  // lunes, así que fuera de su horario rechazaría pedidos y parecería una falla de la app.
  if (Math.random() < 0.2 && slug === 'laesquina') {
    group('enviar el pedido', () => {
      const body = {
        ...draft,
        customer: { name: 'Cliente de carga', phone: `0412-${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}` },
        payment_method: 'efectivo_usd',
        send_via: 'whatsapp',
      }
      const res = http.post(`${BASE}/api/public/stores/${slug}/orders`, JSON.stringify(body), {
        // Cada usuario virtual tiene su propia conexión, como en la vida real.
        headers: { ...HEADERS, 'CF-Connecting-IP': `100.64.${__VU >> 8}.${__VU & 255}` },
        tags: { name: 'crear pedido' },
      })
      const ok = check(res, { 'pedido 201': (r) => r.status === 201 })
      if (!ok && __ITER < 3) console.warn(`pedido rechazado ${res.status}: ${String(res.body).slice(0, 200)}`)
      pedidosCreados.add(ok)
      tiempoPedido.add(res.timings.duration)
      if (ok) {
        sleep(2)
        const track = http.get(`${BASE}/api/public/stores/${slug}/orders/${res.json().id}`, { tags: { name: 'seguimiento' } })
        check(track, { 'seguimiento 200': (r) => r.status === 200 })
      }
    })
  }
  sleep(1 + Math.random() * 2)
}
