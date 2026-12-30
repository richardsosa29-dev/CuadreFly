import { expect, test, type Page } from '@playwright/test'
import { entrar, foto, PASSWORD, telefono } from './ayuda'

const PANEL = '/api/panel/laesquina'

/** Llama a la API con la sesión de la página, para preparar un caso sin recorrer pantallas ya probadas. */
const llamar = <T>(page: Page, method: string, path: string, body?: unknown) =>
  page.evaluate(
    async ([m, p, b]) => {
      const r = await fetch(p as string, {
        method: m as string,
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'cuadrefly' },
        body: b === undefined ? undefined : JSON.stringify(b),
      })
      const text = await r.text()
      if (!r.ok) throw new Error(`${m} ${p}: ${r.status} ${text}`)
      return text ? JSON.parse(text) : null
    },
    [method, path, body],
  ) as Promise<T>

const cabe = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)

test('del reparto al abono: datos, efectivo, pago por R4 y ganancias del motorizado', async ({ page, browser }) => {
  test.setTimeout(120_000)
  const externo = `Pedro ${Date.now() % 100000}`
  const moto = 'Motorizado La Esquina'
  await entrar(page, 'dueno@laesquina.test')

  // Equipo: a dónde se le paga a cada uno.
  await page.goto('/panel/laesquina/equipo')
  await page.getByRole('button', { name: `Editar a ${moto}` }).click()
  const hoja = page.locator('dialog.drawer[open]')
  await hoja.getByLabel('Cédula o RIF del titular').fill('V-12.345.678')
  await hoja.getByLabel('Teléfono afiliado').fill('0414-555-1234')
  await hoja.getByLabel('Banco').selectOption('0134')
  await hoja.getByRole('button', { name: 'Guardar' }).click()
  await expect(hoja).toHaveCount(0)
  await expect(page.locator('.rider-accounts')).toContainText('Banesco (0134)')

  await page.getByLabel('Agregar a uno que no usa la app').fill(externo)
  await page.getByRole('button', { name: 'Agregar', exact: true }).click()
  await hoja.getByRole('button', { name: 'Por cuenta' }).click()
  await hoja.getByLabel('Cédula o RIF del titular').fill('V87654321')
  await hoja.getByLabel('Número de cuenta').fill('0102 0488 76 0100026671')
  await expect(hoja).toContainText('dígitos de control no cuadran')
  await hoja.getByLabel('Número de cuenta').fill('0102 0488 76 0100026670')
  await expect(hoja).not.toContainText('no cuadran')
  await foto(page, 'c1-datos')
  await hoja.getByRole('button', { name: 'Guardar' }).click()
  await expect(page.locator('.rider-accounts')).toContainText('Banco de Venezuela (0102)')

  // Un delivery cobrado en efectivo por el motorizado, y un bono para el otro.
  type Tienda = { store: { zones: { id: string }[] }; categories: { products: { id: string; is_available: boolean; has_options: boolean; price_usd_cents: number }[] }[] }
  const tienda = await llamar<Tienda>(page, 'GET', '/api/public/stores/laesquina')
  const plato = tienda.categories.flatMap((c) => c.products).find((p) => p.is_available && !p.has_options && p.price_usd_cents >= 300)!
  const zona = tienda.store.zones[0]
  const pedido = await llamar<{ id: string }>(page, 'POST', '/api/public/stores/laesquina/orders', {
    fulfillment: 'delivery', zone_id: zona.id, address: 'Casa de prueba', items: [{ product_id: plato.id, quantity: 2, option_ids: [] }],
    customer: { name: 'Cliente Cuadre', phone: telefono() }, payment_method: 'efectivo_usd', send_via: 'whatsapp',
  })
  const fichas = await llamar<{ id: string; name: string }[]>(page, 'GET', `${PANEL}/settlements/riders`)
  const ficha = (n: string) => fichas.find((f) => f.name === n)!.id
  await llamar(page, 'POST', `${PANEL}/orders/${pedido.id}/rider`, { rider_id: ficha(moto) })
  for (const status of ['preparing', 'ready', 'on_the_way', 'delivered']) await llamar(page, 'PATCH', `${PANEL}/orders/${pedido.id}`, { status })
  await llamar(page, 'POST', `${PANEL}/settlements/riders/${ficha(externo)}/adjustments`, {
    request_id: crypto.randomUUID(), category: 'goal_bonus', amount_usd_cents: 750, reason: 'Meta de la semana',
  })

  // Caja: debe efectivo; entrega solo lo que falta y se queda con su ganancia.
  await page.goto('/panel/laesquina/caja')
  await page.getByRole('button', { name: 'Motorizados' }).click()
  const fila = page.locator('.stack-table tr', { hasText: moto }).first()
  await expect(fila).toContainText('Debe entregar')
  await foto(page, 'c2-cuadre')
  await fila.getByRole('button', { name: 'Recibir efectivo' }).click()
  await hoja.getByRole('button', { name: /se queda con su ganancia/ }).click()
  await foto(page, 'c3-efectivo')
  await hoja.getByRole('button', { name: 'Registrar entrega en caja' }).click()
  await expect(fila).toContainText('Al día')

  // Un bono desde sus movimientos.
  await fila.getByRole('button', { name: 'Movimientos' }).click()
  await expect(hoja).toContainText('Se quedó con efectivo')
  await hoja.getByRole('button', { name: 'Hacer un ajuste' }).click()
  await hoja.getByLabel('Monto').fill('4,50')
  await hoja.getByLabel('Motivo').fill('Llovió toda la tarde')
  await hoja.getByRole('button', { name: 'Guardar ajuste' }).click()
  await expect(hoja).toContainText('Bono por lluvia')
  await expect(hoja).toContainText('La tienda le debe $4,50')
  await foto(page, 'c4-movimientos')
  await hoja.getByRole('button', { name: 'Cerrar' }).click()

  // Abonar a todos: se revisa, se confirma con la contraseña y el banco contesta.
  await page.getByRole('button', { name: /Abonar a todos/ }).click()
  await expect(hoja).toContainText('01020488760100026670')
  await expect(hoja).toContainText('0414-555-1234')
  await foto(page, 'c5-revisar')
  await hoja.getByLabel('Tu contraseña de CuadreFly').fill('no-es-esta')
  await hoja.getByRole('button', { name: /^Abonar Bs/ }).click()
  await expect(hoja.getByRole('alert')).toContainText('Esa no es tu contraseña')
  await hoja.getByLabel('Tu contraseña de CuadreFly').fill(PASSWORD)
  await hoja.getByRole('button', { name: /^Abonar Bs/ }).click()
  await expect(hoja.locator('.pill-paid')).toHaveCount(2)
  await expect(hoja).toContainText(/Ref\. \d{8}/)
  await foto(page, 'c6-pagado')
  await hoja.getByRole('button', { name: 'Listo' }).click()
  await expect(page.locator('.kpi-hero strong')).toHaveText('$0,00')
  const bajada = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Descargar CSV' }).last().click()
  expect((await bajada).suggestedFilename()).toMatch(/^abonos-motorizados-.*\.csv$/)

  // Se corta la conexión con el banco: queda procesando y no se puede volver a pagar.
  await llamar(page, 'POST', '/api/dev/r4/payouts/mode', { slug: 'laesquina', mode: 'timeout' })
  try {
    await llamar(page, 'POST', `${PANEL}/settlements/riders/${ficha(externo)}/adjustments`, {
      request_id: crypto.randomUUID(), category: 'goal_bonus', amount_usd_cents: 200, reason: 'Otra meta',
    })
    await page.reload()
    await page.getByRole('button', { name: 'Motorizados' }).click()
    const otra = page.locator('.stack-table tr', { hasText: externo }).first()
    await otra.getByRole('button', { name: 'Abonar' }).click()
    await hoja.getByLabel('Tu contraseña de CuadreFly').fill(PASSWORD)
    await hoja.getByRole('button', { name: /^Abonar Bs/ }).click()
    await expect(hoja).toContainText('R4 no contestó')
    await hoja.getByRole('button', { name: 'Cerrar', exact: true }).last().click()
    await expect(otra.getByRole('button', { name: 'Abonar' })).toHaveCount(0)
    await page.getByRole('button', { name: 'Consultar' }).first().click()
    await expect(page.getByText('El banco todavía no responde')).toBeVisible()
  } finally {
    await llamar(page, 'POST', '/api/dev/r4/payouts/mode', { slug: 'laesquina', mode: 'approve' })
  }

  // En el teléfono todo cabe a lo ancho.
  await page.setViewportSize({ width: 375, height: 812 })
  expect(await cabe(page)).toBe(true)
  await foto(page, 'c7-telefono')
  if (process.env.CAPTURAS) await page.screenshot({ path: `${process.env.CAPTURAS}/c8-telefono-todo.png`, fullPage: true })

  // La caja recibe efectivo, pero no abona.
  const otraPersona = await browser.newContext({ locale: 'es-VE' })
  const cajera = await otraPersona.newPage()
  await entrar(cajera, 'caja@laesquina.test')
  await cajera.getByRole('link', { name: 'Caja' }).click()
  await expect(cajera.getByRole('heading', { name: 'Cuadre por motorizado' })).toBeVisible()
  await expect(cajera.getByText('Ventas del día')).toHaveCount(0)
  await expect(cajera.getByRole('button', { name: /Abonar/ })).toHaveCount(0)
  await otraPersona.close()

  // El motorizado ve su abono con la referencia.
  const telefonoMoto = await browser.newContext({ locale: 'es-VE', viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true })
  const motorizado = await telefonoMoto.newPage()
  await motorizado.goto('/moto')
  await motorizado.locator('input[type=email]').fill('moto@laesquina.test')
  await motorizado.locator('input[type=password]').fill(PASSWORD)
  await motorizado.getByRole('button', { name: 'Entrar' }).click()
  await motorizado.getByRole('button', { name: 'Mis ganancias' }).click()
  await expect(motorizado.locator('.earnings')).toContainText('Carreras hoy')
  await expect(motorizado.locator('.earnings')).toContainText(/Pagado.*Ref\. \d{8}/s)
  await motorizado.getByText('Ver las carreras de hoy').click()
  expect(await cabe(motorizado)).toBe(true)
  await foto(motorizado, 'c9-ganancias')
  await telefonoMoto.close()
})

test('la comisión de la tienda se guarda en Entrega', async ({ page }) => {
  await entrar(page, 'dueno@laesquina.test')
  await page.goto('/panel/laesquina/entrega')
  const regla = page.getByLabel('Comisión que retienes al motorizado')
  await regla.selectOption('percent')
  await page.getByRole('textbox', { name: /^Porcentaje/ }).fill('12,5')
  await page.getByRole('button', { name: /Guardar/ }).click()
  await expect(page.getByText('La tienda ya usa estos ajustes')).toBeVisible()
  await page.reload()
  await expect(page.getByRole('textbox', { name: /^Porcentaje/ })).toHaveValue('12,50')
  await regla.selectOption('none')
  await page.getByRole('button', { name: /Guardar/ }).click()
  await expect(page.getByText('La tienda ya usa estos ajustes')).toBeVisible()
})

test('el dueño conecta R4, ve su token de avisos y enciende el cobro', async ({ page }) => {
  await entrar(page, 'dueno@laesquina.test')
  await page.goto('/panel/laesquina/mi-tienda')
  const r4 = page.locator('.r4-settings')
  await expect(r4).toContainText('Cobrando en línea')
  await foto(page, 'r1-conectado')

  await r4.getByRole('button', { name: 'Ver mi token de avisos' }).click()
  await r4.getByLabel('Tu contraseña de CuadreFly').fill('no-es-esta')
  await r4.getByRole('button', { name: 'Mostrar' }).click()
  await expect(r4).toContainText('Esa no es tu contraseña')
  await r4.getByLabel('Tu contraseña de CuadreFly').fill(PASSWORD)
  await r4.getByRole('button', { name: 'Mostrar' }).click()
  await expect(r4.locator('code', { hasText: /^[0-9a-f]{8}-/ })).toBeVisible()
  await r4.getByRole('button', { name: 'Probar conexión' }).click()
  await expect(r4).toContainText('La conexión funciona')

  await r4.getByRole('switch', { name: /Cobrar con Pago Móvil/ }).click()
  await expect(r4).toContainText('Conectado, sin cobrar')
  await r4.getByRole('switch', { name: /Cobrar con Pago Móvil/ }).click()
  await expect(r4).toContainText('Cobrando en línea')

  await r4.getByRole('button', { name: 'Cambiar datos' }).click()
  await r4.getByLabel('RIF').fill('J-1')
  await r4.getByLabel('Tu contraseña de CuadreFly').fill(PASSWORD)
  await r4.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect(r4).toContainText('Escribe el RIF completo')
  await r4.getByLabel('RIF').fill('J-40123456-7')
  await r4.getByLabel('Tu contraseña de CuadreFly').fill(PASSWORD)
  await page.setViewportSize({ width: 375, height: 812 })
  await r4.scrollIntoViewIfNeeded()
  await foto(page, 'r2-formulario')
  await r4.getByRole('button', { name: 'Guardar cambios' }).click()
  await expect(r4).toContainText('Guardado.')
  expect(await cabe(page)).toBe(true)
  if (process.env.CAPTURAS) await r4.screenshot({ path: `${process.env.CAPTURAS}/r3-telefono.png` })
})
