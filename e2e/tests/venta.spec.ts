import { expect, test } from '@playwright/test'

test('la página de venta carga y muestra los planes', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('h1')).toBeVisible()
  await expect(page.locator('#planes article')).toHaveCount(3)
  // Cada plan enseña su precio o invita a preguntarlo; nunca un marcador.
  for (const plan of await page.locator('#planes article').all()) await expect(plan).toContainText(/\$\d+ al mes|Preguntar el precio/)
})

test('la página de venta enseña cada plantilla y abre su tienda', async ({ page }) => {
  await page.goto('/')
  await page.getByRole('button', { name: /^Brasa/ }).click()
  const foto = page.getByAltText('Plantilla Brasa en la computadora')
  await foto.scrollIntoViewIfNeeded()
  await expect(foto).toHaveJSProperty('complete', true)
  expect(await foto.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0)
  await page.getByRole('link', { name: 'Abrir la tienda Brasa' }).click()
  await expect(page.locator('.store[data-template="brasa"]')).toBeVisible()
})

test('la página de venta no se desborda', async ({ page }) => {
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto('/')
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `ancho ${width}`).toBeLessThanOrEqual(0)
  }
})

test('alguien deja sus datos en la zona de contacto', async ({ page }) => {
  await page.goto('/#contacto')
  const form = page.locator('#contacto form')
  await form.getByLabel('Tu nombre').fill('Luis Playwright')
  await form.getByLabel('Nombre del restaurante').fill('Cachapas Playwright')
  await form.getByLabel('Tu WhatsApp').fill('0414-555-7788')
  await form.getByRole('button', { name: 'Quiero que me contacten' }).click()
  await expect(page.getByText('Recibimos los datos de Cachapas Playwright')).toBeVisible()
})
