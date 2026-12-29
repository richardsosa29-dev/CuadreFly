import { expect, type Page } from '@playwright/test'

export const PASSWORD = process.env.SEED_PASSWORD ?? 'demo-cuadre-2026'

/** Un teléfono distinto cada vez: la tienda limita los pedidos por teléfono. */
export const telefono = () => `0412-${String(Math.floor(Math.random() * 1e7)).padStart(7, '0')}`

/** Entra al panel como lo haría una persona: escribe correo y contraseña y pulsa «Entrar». */
export async function entrar(page: Page, email: string, password = PASSWORD) {
  await page.goto('/panel')
  await page.locator('input[type=email]').fill(email)
  await page.locator('input[type=password]').fill(password)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.locator('input[type=password]')).toHaveCount(0)
}

/** Agrega un plato desde la tienda: lo abre, elige lo obligatorio y pulsa «Agregar». */
export async function agregarPlato(page: Page, nombre: string) {
  // Por el nombre exacto del plato (no por la descripción: «Agua» no debe encontrar «aguacate»).
  await page
    .locator('.sf-grid .sf-card')
    .filter({ has: page.locator('.sf-card-name', { hasText: new RegExp(`^${nombre.replace(/[()]/g, '\\$&')}$`) }) })
    .first()
    .click()
  const sheet = page.locator('.sheet')
  await expect(sheet).toBeVisible()
  // Grupos obligatorios: la primera opción de cada uno (radio) o la primera casilla mientras el
  // botón diga «Elige …».
  const groups = sheet.locator('fieldset.option-group')
  for (let i = 0; i < (await groups.count()); i++) {
    const radio = groups.nth(i).locator('input[type=radio]')
    if ((await radio.count()) > 0 && !(await radio.first().isChecked())) await radio.first().check()
  }
  const add = sheet.locator('.add-btn')
  for (let i = 0; i < (await groups.count()) && (await add.isDisabled()); i++) {
    const box = groups.nth(i).locator('input[type=checkbox]')
    if ((await box.count()) > 0 && (await groups.nth(i).locator('input:checked').count()) === 0) await box.first().check()
  }
  await add.click()
  await expect(sheet).toBeHidden()
}
