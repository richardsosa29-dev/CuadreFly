import { expect, test, type Page } from '@playwright/test'
import { entrar, PASSWORD } from './ayuda'

const MAIL = process.env.MAIL_URL ?? 'http://localhost:8026'

async function entrarSuperadmin(page: Page) {
  const email = 'admin@cuadrefly.test'
  await page.goto('/panel')
  await page.locator('input[type=email]').fill(email)
  await page.locator('input[type=password]').fill(PASSWORD)
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.getByLabel('Código')).toBeVisible()
  const list = await (await page.request.get(`${MAIL}/api/v1/search?limit=1&query=${encodeURIComponent(`to:"${email}"`)}`)).json()
  const mail = await (await page.request.get(`${MAIL}/api/v1/message/${list.messages[0].ID}`)).json()
  await page.getByLabel('Código').fill(/código es: (\d{6})/.exec(mail.Text)![1])
  await page.getByRole('button', { name: 'Entrar' }).click()
  await expect(page.getByRole('heading', { name: 'Tiendas', exact: true })).toBeVisible()
}

test('en Arranque el panel ofrece Crece, y al cambiar el plan se abre la caja', async ({ page, browser }) => {
  await entrar(page, 'dueno@brasaypan.test')
  await page.goto('/panel/brasaypan')
  await expect(page.getByText('Plan Arranque')).toBeVisible()
  await expect(page.getByText('Ventas de hoy', { exact: true })).toHaveCount(0)

  await page.goto('/panel/brasaypan/caja')
  await expect(page.getByRole('heading', { name: 'La caja del día viene con el plan Crece' })).toBeVisible()
  await expect(page.getByRole('link', { name: /Pasar a Crece/ })).toHaveAttribute('href', /wa\.me.*Brasa%20y%20Pan/)

  await page.goto('/panel/brasaypan/entrega')
  await expect(page.getByText('Tu plan incluye una tarifa')).toBeVisible()
  await expect(page.getByRole('button', { name: /Agregar zona/ })).toHaveCount(0)

  const admin = await browser.newPage()
  await entrarSuperadmin(admin)
  admin.on('dialog', (d) => d.accept())
  const plan = admin.getByLabel('Plan de Brasa y Pan')
  try {
    await plan.selectOption('pro')
    await expect.poll(async () => (await (await page.request.get('/api/panel/brasaypan/plan')).json()).name).toBe('Crece')
    await page.goto('/panel/brasaypan/caja')
    await expect(page.getByRole('heading', { name: 'Cobros por método' }).or(page.getByText(/Ventas/).first()).first()).toBeVisible()
    await page.goto('/panel/brasaypan/entrega')
    await expect(page.getByRole('button', { name: /Agregar zona/ })).toBeVisible()
  } finally {
    await plan.selectOption('esencial')
    await expect.poll(async () => (await (await page.request.get('/api/panel/brasaypan/plan')).json()).name).toBe('Arranque')
  }
})
