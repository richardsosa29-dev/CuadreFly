import { expect, test } from '@playwright/test'

test('la página de venta carga y muestra los planes', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('h1')).toBeVisible()
  await expect(page.getByText(/planes/i).first()).toBeVisible()
})
