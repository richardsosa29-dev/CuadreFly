import { expect, test } from '@playwright/test'
import { agregarPlato, entrar } from './ayuda'

for (const plantilla of ['carta', 'mostrador', 'brasa', 'vitrina']) {
  test(`plantilla ${plantilla}: se elige un plato, se busca y se llega al carrito en el teléfono`, async ({ page }) => {
    const errores: string[] = []
    page.on('pageerror', (e) => errores.push(e.message))
    await page.setViewportSize({ width: 375, height: 760 })
    await page.goto(`/t/laesquina?plantilla=${plantilla}`)
    await expect(page.locator(`.store[data-template="${plantilla}"]`)).toBeVisible()
    await agregarPlato(page, 'Reina pepiada')
    await agregarPlato(page, 'Pabellón')
    await expect(page.locator('.cart-bar')).toContainText('2 productos')
    await page.getByPlaceholder('Buscar un plato').fill('quesillo')
    await expect(page.locator('.tp-section [data-plato]')).toHaveCount(1)
    await page.getByPlaceholder('Buscar un plato').fill('')

    for (const width of [320, 375, 768, 1280]) {
      await page.setViewportSize({ width, height: 760 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `ancho ${width}`).toBeLessThanOrEqual(0)
    }
    await page.locator('.cart-bar').click()
    await expect(page.getByText('Pabellón').first()).toBeVisible()
    expect(errores).toEqual([])
  })
}

test('Brasa: el botón de la portada abre el plato que se está viendo', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 })
  await page.goto('/t/laesquina?plantilla=brasa')
  await page.getByRole('button', { name: 'Ver Pelúa' }).click()
  await page.getByRole('button', { name: 'Agregar Pelúa' }).click()
  await expect(page.locator('.sheet')).toContainText('Pelúa')
})

test('si una foto no carga se ve el nombre del plato, no un hueco', async ({ page }) => {
  await page.route('**/api/media/**', (r) => r.abort())
  await page.goto('/t/brasaypan?plantilla=mostrador')
  await expect(page.locator('.tp-section [data-plato="Clásica"] .tp-nophoto')).toBeVisible()
})

test('el dueño prueba una plantilla en la vista previa y la publica', async ({ page }) => {
  await entrar(page, 'dueno@brasaypan.test')
  await page.goto('/panel/brasaypan/mi-tienda')
  const preview = page.frameLocator('.preview-store')
  await expect(preview.locator('.store[data-template="mostrador"]')).toBeVisible()
  await page.getByRole('radio', { name: /Vitrina/ }).check()
  await expect(preview.locator('.store[data-template="vitrina"]')).toBeVisible()
  // Todavía no se publicó.
  const api = '/api/public/stores/brasaypan'
  expect((await (await page.request.get(api)).json()).store.template).toBe('mostrador')
  await page.getByRole('button', { name: 'Guardar y publicar' }).click()
  await expect(page.getByRole('button', { name: 'Sin cambios' })).toBeVisible()
  expect((await (await page.request.get(api)).json()).store.template).toBe('vitrina')
  await page.getByRole('radio', { name: /Mostrador/ }).check()
  await page.getByRole('button', { name: 'Guardar y publicar' }).click()
  await expect(page.getByRole('button', { name: 'Sin cambios' })).toBeVisible()
})
