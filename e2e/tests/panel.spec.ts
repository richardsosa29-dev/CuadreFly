import { expect, test } from '@playwright/test'
import { agregarPlato, entrar, telefono } from './ayuda'

test.describe('Panel del restaurante', () => {
  test('la cocina recibe un pedido pagado y lo prepara', async ({ browser }) => {
    // El cliente compra en un teléfono…
    const cliente = await browser.newPage()
    await cliente.goto('/t/laesquina')
    await agregarPlato(cliente, 'Dominó')
    await agregarPlato(cliente, 'Tequeños (6)')
    await cliente.locator('.cart-bar').click()
    await cliente.getByRole('button', { name: /Continuar/ }).click()
    await cliente.getByRole('button', { name: 'Pick-up' }).first().click()
    await cliente.getByLabel('Nombre y apellido').fill('Pedido Para Cocina')
    await cliente.getByLabel('Teléfono', { exact: true }).fill(telefono())
    await cliente.locator('.choice-featured input[type=radio]').check()
    await cliente.getByPlaceholder('V-12345678').fill('V-20000000')
    await cliente.locator('.bottom-action button').click()
    await cliente.getByRole('button', { name: /simular el Pago Móvil/ }).click()
    await expect(cliente.getByRole('heading', { name: '¡Pago confirmado!' })).toBeVisible({ timeout: 20_000 })

    // …y la cocina lo ve y lo pasa a preparación.
    const cocina = await browser.newPage()
    await entrar(cocina, 'cocina@laesquina.test')
    await expect(cocina).toHaveURL(/\/panel\/laesquina\/pedidos/)
    const tarjeta = cocina.locator('article, li', { hasText: 'Pedido Para Cocina' }).first()
    await expect(tarjeta).toBeVisible()
    await tarjeta.getByRole('button', { name: 'Preparar' }).click()
    await expect(cocina.locator('article, li', { hasText: 'Pedido Para Cocina' }).first()).toBeVisible()
  })

  test('la cocina no ve la caja, los pagos ni el equipo', async ({ page }) => {
    await entrar(page, 'cocina@laesquina.test')
    const nav = page.getByRole('navigation', { name: 'Secciones del panel' })
    await expect(nav.getByRole('link', { name: 'Pedidos' })).toBeVisible()
    for (const name of ['Caja', 'Pagos', 'Equipo', 'Mi tienda']) {
      await expect(nav.getByRole('link', { name })).toHaveCount(0)
    }
    // Ni escribiendo la dirección a mano.
    await page.goto('/panel/laesquina/caja')
    await expect(page).toHaveURL(/\/pedidos$/)
  })

  test('la caja carga un pedido manual', async ({ page }) => {
    await entrar(page, 'caja@laesquina.test')
    await page.getByRole('button', { name: /Nuevo pedido/ }).click()
    const dialogo = page.getByRole('dialog', { name: 'Nuevo pedido' })
    await dialogo.getByRole('button', { name: /Chicha/ }).first().click()
    await dialogo.getByLabel('Nombre').fill('Pedido Por Teléfono')
    await dialogo.getByLabel('Teléfono', { exact: true }).fill('0424-555-1111')
    await dialogo.getByRole('button', { name: 'Crear pedido' }).click()
    await expect(dialogo).toBeHidden()
    await expect(page.locator('article, li', { hasText: 'Pedido Por Teléfono' }).first()).toBeVisible()
  })

  test('el dueño agrega a alguien al equipo y esa persona entra', async ({ page, browser }) => {
    await entrar(page, 'dueno@laesquina.test')
    await page.goto('/panel/laesquina/equipo')
    const correo = `e2e.${Date.now()}@laesquina.test`
    await page.locator('.team-add input').first().fill('Persona E2E')
    await page.locator('.team-add input[type=email]').fill(correo)
    await page.locator('.team-add input[value=kitchen]').check()
    await page.getByRole('button', { name: 'Agregar al equipo' }).click()
    const dialogo = page.locator('dialog[open]')
    const clave = await dialogo.getByLabel('Contraseña temporal').inputValue()
    expect(clave).toHaveLength(12)
    await dialogo.getByRole('button', { name: 'Ya la compartí' }).click()
    await expect(page.locator('.team-row', { hasText: correo })).toContainText('Aún no entra')

    // La persona nueva entra y el panel le pide cambiar la contraseña.
    const nueva = await browser.newPage()
    await nueva.goto('/panel')
    await nueva.locator('input[type=email]').fill(correo)
    await nueva.locator('input[type=password]').fill(clave)
    await nueva.getByRole('button', { name: 'Entrar' }).click()
    await expect(nueva.getByText(/contraseña/i).first()).toBeVisible()
    await expect(nueva.locator('input[type=password]').first()).toBeVisible()
  })

  test('«Salir» cierra la sesión de verdad', async ({ page, context }) => {
    await entrar(page, 'dueno@laesquina.test')
    // La cookie de sesión no es visible para el JavaScript de la página.
    expect(await page.evaluate(() => document.cookie)).not.toContain('cf_session')
    expect(await page.evaluate(() => localStorage.getItem('cf.panel.token'))).toBeNull()
    const antes = await context.cookies()
    expect(antes.find((c) => c.name === 'cf_session')?.httpOnly).toBe(true)

    await page.getByRole('button', { name: 'Salir' }).click()
    await expect(page.locator('input[type=password]')).toBeVisible()
    const despues = await context.cookies()
    expect(despues.find((c) => c.name === 'cf_session')).toBeUndefined()
    // Volver atrás no reabre el panel.
    await page.goto('/panel/laesquina/caja')
    await expect(page.locator('input[type=password]')).toBeVisible()
  })

  test('el dueño no puede entrar al superadmin', async ({ page }) => {
    await entrar(page, 'dueno@laesquina.test')
    await page.goto('/panel/admin')
    await expect(page).not.toHaveURL(/\/admin$/)
    const status = await page.evaluate(async () => (await fetch('/api/admin/tenants')).status)
    expect(status).toBe(403)
  })
})
