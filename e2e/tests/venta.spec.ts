import { expect, test } from '@playwright/test'

test('la página de venta carga y muestra los planes', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('h1')).toBeVisible()
  await expect(page.getByText(/planes/i).first()).toBeVisible()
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
