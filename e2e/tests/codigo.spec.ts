import { expect, test, type Page } from '@playwright/test'
import { entrar, PASSWORD } from './ayuda'

const MAIL = process.env.MAIL_URL ?? 'http://localhost:8026'

/** El código del último correo que recibió esa persona en el buzón de prueba. */
async function ultimoCodigo(page: Page, email: string) {
  const list = await (await page.request.get(`${MAIL}/api/v1/search?limit=1&query=${encodeURIComponent(`to:"${email}"`)}`)).json()
  const mail = await (await page.request.get(`${MAIL}/api/v1/message/${list.messages[0].ID}`)).json()
  return /código es: (\d{6})/.exec(mail.Text)![1]
}

async function primerPaso(page: Page, email: string) {
  await page.goto('/panel')
  await page.locator('input[type=email]').fill(email)
  await page.locator('input[type=password]').fill(PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.getByRole('heading', { name: 'Revisa tu correo' })).toBeVisible()
}

test('el superadmin entra con el código que le llega al correo', async ({ page }) => {
  const email = 'admin@cuadrefly.test'
  await primerPaso(page, email)
  const code = await ultimoCodigo(page, email)
  const wrong = String((Number(code) + 1) % 1_000_000).padStart(6, '0')
  await page.getByLabel('Código').fill(wrong)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.getByRole('alert')).toContainText('no es correcto')

  await page.getByRole('button', { name: 'Enviar otro código' }).click()
  await expect(page.getByRole('status')).toContainText('otro código')
  await page.getByLabel('Código').fill(await ultimoCodigo(page, email))
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/panel\/admin$/)
})

test('un dueño activa el código, entra con él y lo apaga', async ({ page }) => {
  const email = 'dueno@brasaypan.test'
  await entrar(page, email)
  await page.goto('/panel/brasaypan/equipo')
  const card = page.locator('.email-code')
  await card.getByRole('button', { name: 'Activar código por correo' }).click()
  await expect(card.getByLabel('Código')).toBeVisible() // aparece cuando el correo ya salió
  await card.getByLabel('Código').fill(await ultimoCodigo(page, email))
  await card.getByRole('button', { name: 'Activar', exact: true }).click()
  await expect(card.getByText('Activo', { exact: true })).toBeVisible()

  await page.getByRole('button', { name: 'Salir' }).click()
  await primerPaso(page, email)
  await page.getByLabel('Código').fill(await ultimoCodigo(page, email))
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page).toHaveURL(/\/panel\/brasaypan$/)

  // Se deja como estaba para las demás pruebas.
  await page.goto('/panel/brasaypan/equipo')
  await card.getByRole('button', { name: 'Apagar' }).click()
  await card.locator('input[type=password]').fill(PASSWORD)
  await card.getByRole('button', { name: 'Apagar código' }).click()
  await expect(card.getByRole('button', { name: 'Activar código por correo' })).toBeVisible()
})
