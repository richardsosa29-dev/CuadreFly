import { expect, test, type Page } from '@playwright/test'
import { entrar, foto, pedirConPin } from './ayuda'

const AJUSTES = '/api/panel/laesquina/settings/delivery'

/** Enciende o apaga el código de entrega de La Esquina con la sesión del dueño. */
async function codigo(dueno: Page, activo: boolean) {
  const ok = await dueno.evaluate(
    async ([url, on]) => {
      const antes = await (await fetch(url as string)).json()
      const headers = { 'Content-Type': 'application/json', 'X-Requested-With': 'cuadrefly' }
      const body = JSON.stringify({ ...antes, delivery_pin_enabled: on })
      return (await fetch(url as string, { method: 'PUT', headers, body })).ok
    },
    [AJUSTES, activo],
  )
  expect(ok).toBeTruthy()
}

test('el motorizado del equipo hace la entrega completa, también sin señal', async ({ page, browser }) => {
  test.setTimeout(150_000)
  const dueno = await (await browser.newContext()).newPage()
  await entrar(dueno, 'dueno@laesquina.test')
  await codigo(dueno, true)
  const { cliente, nombre, telefonoCliente, pixel } = await pedirConPin(browser)
  await codigo(dueno, false)
  const pin = (await cliente.locator('.track-pin strong').textContent())!
  expect(pin).toMatch(/^\d{4}$/)

  // La caja lo prepara y se lo asigna a alguien del equipo.
  await entrar(page, 'caja@laesquina.test')
  await page.goto('/panel/laesquina/pedidos')
  const tarjeta = page.locator('.order-card', { hasText: nombre })
  await tarjeta.getByRole('button', { name: 'Preparar' }).click()
  await tarjeta.getByRole('button', { name: 'Motorizado' }).click()
  const dialogo = page.getByRole('dialog', { name: /Motorizado/ })
  await dialogo.getByRole('button', { name: /Motorizado La Esquina/ }).click()
  await expect(dialogo.getByText(/Lo lleva Motorizado La Esquina/)).toBeVisible()
  await foto(page, 'd3-asignar')
  await dialogo.getByRole('button', { name: 'Cerrar' }).click()

  // Entra por el panel y llega directo a sus entregas; el panel no se le abre.
  const telefonoMoto = await browser.newContext({
    ...pixel, locale: 'es-VE', geolocation: { latitude: 10.4805, longitude: -66.8605 }, permissions: ['geolocation'],
  })
  const moto = await telefonoMoto.newPage()
  await entrar(moto, 'moto@laesquina.test')
  await expect(moto).toHaveURL(/\/moto$/)
  await moto.goto('/panel/laesquina/pedidos')
  await expect(moto).toHaveURL(/\/moto$/)
  const suya = moto.getByRole('button', { name: new RegExp(nombre) })
  const llegue = moto.getByRole('button', { name: 'Llegué al local' })
  await expect(suya.or(llegue).first()).toBeVisible()
  if (await suya.isVisible()) await suya.click() // quedó otra entrega abierta: hay lista

  await expect(moto.getByRole('heading', { name: /^Cobra/ })).toBeVisible()
  await expect(moto.locator('.charge')).toContainText('Vuelto')
  await expect(moto.getByText('GPS activo · En línea')).toBeVisible({ timeout: 20_000 })
  await expect(moto.locator('.ride-eta')).toContainText('hasta el local', { timeout: 20_000 })
  await expect(tarjeta.locator('.rider-line')).toContainText('GPS en vivo', { timeout: 15_000 })
  await foto(moto, 'r1-al-local')
  await foto(page, 'd4-tablero')

  // Los botones se tocan con guantes: 52 px o más. Y nada se sale por los lados.
  for (const b of await moto.locator('.ride-app .btn:visible').all()) expect((await b.boundingBox())!.height).toBeGreaterThanOrEqual(52)
  expect(await moto.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)

  await llegue.click()
  await expect(moto.getByRole('button', { name: /Esperando que esté listo/ })).toBeDisabled()
  await tarjeta.getByRole('button', { name: 'Marcar listo' }).click()
  await expect(cliente.locator('.map-driver')).toHaveCount(0) // todavía no va hacia el cliente
  await moto.getByRole('button', { name: 'Iniciar viaje hacia el cliente' }).click({ timeout: 20_000 })
  await expect(cliente.locator('.map-driver')).toBeVisible({ timeout: 20_000 })
  await expect(moto.locator('.ride-eta')).toContainText('hasta el cliente')

  // Se mueve y el cliente lo ve en vivo.
  const estado = cliente.locator('.ride-status')
  await expect(estado).toContainText('de ti')
  const antes = await estado.textContent()
  await telefonoMoto.setGeolocation({ latitude: 10.4815, longitude: -66.8598 })
  await expect(estado).not.toHaveText(antes!, { timeout: 20_000 })
  await foto(moto, 'r2-al-cliente')
  if (process.env.CAPTURAS) {
    await moto.emulateMedia({ colorScheme: 'dark' })
    await foto(moto, 'r3-de-noche')
    await moto.setViewportSize({ width: 844, height: 390 })
    await foto(moto, 'r4-acostado')
    await moto.setViewportSize({ width: 375, height: 667 })
    await foto(moto, 'r5-pequeno')
    await moto.setViewportSize({ width: 412, height: 839 })
    await moto.emulateMedia({ colorScheme: 'light' })
  }

  // Sin señal: el recorrido y el paso quedan guardados, y salen solos al volver.
  await telefonoMoto.setOffline(true)
  await expect(moto.getByText('Reconectando señal…')).toBeVisible()
  await telefonoMoto.setGeolocation({ latitude: 10.4822, longitude: -66.8593 })
  await moto.getByRole('button', { name: 'Estoy afuera' }).click()
  await expect(moto.getByText(/Sin señal: guardamos este paso/)).toBeVisible()
  await foto(moto, 'r6-sin-senal')
  await expect(cliente.getByText('Tu pedido está afuera')).toHaveCount(0)
  await telefonoMoto.setOffline(false)
  await expect(cliente.getByText('Tu pedido está afuera')).toBeVisible({ timeout: 20_000 })
  await foto(cliente, 'm5-afuera')

  // Cierra con el código que da el cliente.
  await moto.getByRole('button', { name: 'Marcar como entregado' }).click()
  const cierre = moto.getByRole('dialog', { name: /Entregaste/ })
  await cierre.getByLabel('Código del cliente').fill(pin === '0000' ? '1111' : '0000')
  await cierre.getByRole('button', { name: 'Confirmar entrega' }).click()
  await expect(cierre.getByText('Ese código no es')).toBeVisible()
  expect(await cierre.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await foto(moto, 'r7-cierre')
  await cierre.getByLabel('Código del cliente').fill(pin)
  await cierre.getByLabel(/Nota/).fill('Lo recibió la vecina')
  await cierre.getByRole('button', { name: 'Confirmar entrega' }).click()
  await expect(moto.getByRole('heading', { name: 'Tus entregas' })).toBeVisible()
  await expect(cliente.locator('.track-head strong')).toHaveText('Entregado', { timeout: 20_000 })
  await foto(moto, 'r8-lista')
  await telefonoCliente.close()
  await telefonoMoto.close()
})
