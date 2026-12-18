import { expect, test } from '@playwright/test'
import { agregarPlato } from './ayuda'

test.describe('Cliente en el teléfono', () => {
  test('compra en La Esquina y paga con Pago Móvil', async ({ page }) => {
    await page.goto('/t/laesquina')
    await expect(page.getByRole('heading', { level: 1, name: 'Arepera La Esquina' })).toBeVisible()
    await expect(page.locator('.sf-announce')).toContainText(/Abierto|Cerrado/)

    // Busca y agrega dos platos (uno con opciones).
    await page.getByPlaceholder(/Busca en el menú/).fill('reina')
    // Solo quedan los platos con «reina» (Reina pepiada y la Sifrina, que la lleva).
    await expect(page.locator('.sf-grid .sf-card').first()).toContainText('Reina pepiada')
    await expect(page.locator('.sf-grid .sf-card', { hasText: 'Pabellón' })).toHaveCount(0)
    await page.getByPlaceholder(/Busca en el menú/).fill('')
    await agregarPlato(page, 'Reina pepiada')
    await agregarPlato(page, 'Pabellón')
    await expect(page.locator('.sf-cart-count')).toHaveText('2')

    await page.locator('.cart-bar').click()
    await expect(page).toHaveURL(/\/carrito$/)
    await page.getByRole('button', { name: /Continuar/ }).click()

    // Entrega y pago.
    await expect(page).toHaveURL(/\/entrega$/)
    await page.getByRole('button', { name: 'Pick-up' }).first().click()
    await page.getByLabel('Nombre y apellido').fill('Cliente Playwright')
    await page.getByLabel('Teléfono', { exact: true }).fill('0412-555-1234')
    await page.locator('.choice-featured input[type=radio]').check()
    await page.getByPlaceholder('V-12345678').fill('V-12345678')
    await page.locator('.bottom-action button').click()

    // Pantalla de pago: monto en Bs y simulación del banco.
    await expect(page).toHaveURL(/\/pago\//)
    await expect(page.locator('.pay-amount')).toContainText('Bs')
    await page.getByRole('button', { name: /simular el Pago Móvil/ }).click()
    await expect(page.getByRole('heading', { name: '¡Pago confirmado!' })).toBeVisible({ timeout: 20_000 })
  })

  test('paga en efectivo y el pedido sale por WhatsApp', async ({ page }) => {
    // En La Esquina (abre de 7:00 a 23:00): Brasa y Pan abre al mediodía y a otras horas rechazaría
    // el pedido por estar cerrada, que es lo correcto pero no lo que se prueba aquí.
    await page.goto('/t/laesquina')
    await agregarPlato(page, 'Pabellón')
    await page.locator('.cart-bar').click()
    await page.getByRole('button', { name: /Continuar/ }).click()
    await page.getByRole('button', { name: 'Pick-up' }).first().click()
    await page.getByLabel('Nombre y apellido').fill('Cliente WhatsApp')
    await page.getByLabel('Teléfono', { exact: true }).fill('0414-555-9876')
    await page.getByRole('radio', { name: /Efectivo/ }).first().check()
    await expect(page.locator('.bottom-action button')).toContainText('WhatsApp')
    await page.locator('.bottom-action button').click()
    // El pedido queda creado y el último paso es enviarlo por WhatsApp.
    await expect(page.getByRole('heading', { name: /envíalo por WhatsApp/ })).toBeVisible()
    await expect(page.locator('a[href*="wa.me"]').first()).toBeVisible()
  })

  test('Brasa y Pan muestra su horario y no deja pedir menos del mínimo', async ({ page }) => {
    await page.goto('/t/brasaypan')
    await expect(page.locator('.sf-announce')).toContainText(/Abierto|Abrimos|Cerrado/)
    await agregarPlato(page, 'Agua')
    await page.locator('.cart-bar').click()
    // Mínimo de $8: con un agua ($1) no se puede seguir.
    await expect(page.getByText(/pedido mínimo/i).first()).toBeVisible()
  })

  test('la tienda no se desborda en el ancho del teléfono', async ({ page }) => {
    await page.goto('/t/laesquina')
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    expect(overflow).toBeLessThanOrEqual(1)
  })
})
