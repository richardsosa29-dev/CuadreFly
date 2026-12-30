import { expect, test } from '@playwright/test'
import { entrar, foto, pedirConPin } from './ayuda'

test('el cliente marca su ubicación, paga por distancia y ve llegar la moto', async ({ page, browser }) => {
  test.setTimeout(120_000)
  const { cliente, nombre, telefonoCliente, pixel } = await pedirConPin(browser, foto)

  // La caja lo despacha y saca el enlace del motorizado.
  await entrar(page, 'caja@laesquina.test')
  await page.goto('/panel/laesquina/pedidos')
  const tarjeta = page.locator('.order-card', { hasText: nombre })
  for (const paso of ['Preparar', 'Marcar listo', 'Salió']) await tarjeta.getByRole('button', { name: paso }).click()
  await tarjeta.getByRole('button', { name: 'Motorizado' }).click()
  const dialogo = page.getByRole('dialog', { name: /Motorizado/ })
  const enlace = await dialogo.getByRole('link', { name: 'Enviar ruta por WhatsApp' }).getAttribute('href')
  const url = /https?:\/\/\S+\/moto#\S+/.exec(decodeURIComponent(enlace!))![0]

  // El motorizado comparte su ubicación y el cliente la ve sin recargar.
  const telefonoMoto = await browser.newContext({
    ...pixel, locale: 'es-VE', geolocation: { latitude: 10.4875, longitude: -66.8572 }, permissions: ['geolocation'],
  })
  const moto = await telefonoMoto.newPage()
  await moto.goto(url)
  await expect(moto.getByText('Edificio de prueba, piso 2')).toBeVisible()
  await expect(moto.getByText('GPS activo · En línea')).toBeVisible({ timeout: 20_000 }) // ya dio el permiso
  await expect(cliente.locator('.map-driver')).toBeVisible({ timeout: 25_000 })
  await expect(cliente.locator('.ride-status')).toContainText(/La moto está a .* de ti/)
  await expect(dialogo.locator('.map-driver')).toBeVisible()
  await cliente.locator('.ride').scrollIntoViewIfNeeded()
  await foto(cliente, 'm2-seguimiento')
  await foto(moto, 'm3-moto')
  await foto(page, 'd1-motorizado')

  // Al entregar, el enlace deja de servir y el mapa desaparece.
  await dialogo.getByRole('button', { name: 'Cerrar' }).click()
  await tarjeta.getByRole('button', { name: 'Entregado' }).click()
  await expect(cliente.locator('.ride')).toHaveCount(0, { timeout: 20_000 })
  await expect(moto.getByRole('heading', { name: 'Entrega cerrada' })).toBeVisible({ timeout: 20_000 })
  await telefonoCliente.close()
  await telefonoMoto.close()
})

test('el dueño prueba la tarifa en el mapa, dibuja una zona y ve los hexágonos', async ({ page }) => {
  await entrar(page, 'dueno@laesquina.test')
  await page.goto('/panel/laesquina/entrega')
  await page.getByRole('button', { name: 'Delivery por GPS' }).click()
  const mapa = page.locator('.geo .map-canvas canvas')
  await expect(mapa).toBeVisible()
  await page.waitForTimeout(1500) // la cámara encuadra el radio
  const caja = (await mapa.boundingBox())!
  const toca = (x: number, y: number) => page.mouse.click(caja.x + caja.width * x, caja.y + caja.height * y)

  await toca(0.55, 0.42)
  const precio = page.locator('.geo-result .dropoff-fee strong')
  await expect(precio).toContainText('$')
  const antes = await precio.textContent()
  await page.getByLabel('Tarifa base').fill('5,00')
  await expect(precio).not.toHaveText(antes!)

  await page.getByRole('button', { name: 'Dibujar zona' }).click()
  await toca(0.3, 0.3)
  await toca(0.4, 0.3)
  await toca(0.4, 0.45)
  await page.getByRole('button', { name: 'Terminar zona' }).click()
  await expect(page.locator('.geo-zones li')).toHaveCount(4)
  await expect(page.locator('.map-vertex')).toHaveCount(3)

  await page.getByText('Vista Hexágonos H3 / Demanda').click()
  await expect(page.getByText(/pedidos? con GPS/).first()).toBeVisible()
  await foto(page, 'd2-ajustes')
  if (process.env.CAPTURAS) {
    await page.setViewportSize({ width: 375, height: 812 })
    await foto(page, 'm4-ajustes')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  }
  // No se guarda: la demo queda igual.
})
