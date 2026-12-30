import { devices, expect, type Browser, type Page } from '@playwright/test'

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
  // Por el nombre exacto del plato: funciona igual en todas las plantillas.
  await page.locator(`.tp-section [data-plato="${nombre}"]`).click()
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

/** Guarda una captura si se pide (CAPTURAS=/carpeta), para revisar el mapa a ojo. */
export async function foto(page: Page, nombre: string) {
  if (!process.env.CAPTURAS) return
  await page.waitForTimeout(3500) // los mosaicos llegan por internet
  await page.screenshot({ path: `${process.env.CAPTURAS}/${nombre}.png` })
}

/** Un cliente con teléfono propio marca su ubicación y pide en efectivo; paga con 100 para que haya vuelto. */
export async function pedirConPin(browser: Browser, captura?: typeof foto) {
  const { defaultBrowserType: _, ...pixel } = devices['Pixel 7']
  const telefonoCliente = await browser.newContext({
    ...pixel, locale: 'es-VE', geolocation: { latitude: 10.4931, longitude: -66.8535 }, permissions: ['geolocation'],
  })
  const cliente = await telefonoCliente.newPage()
  await cliente.goto('/t/laesquina')
  await agregarPlato(cliente, 'Pabellón')
  await cliente.locator('.cart-bar').click()
  await cliente.getByRole('button', { name: /Continuar/ }).click()
  await cliente.getByRole('button', { name: 'Usar mi ubicación' }).click()
  await expect(cliente.locator('.dropoff-fee')).toContainText(/Delivery \$/)
  await expect(cliente.locator('.map-pin')).toBeVisible()
  await cliente.locator('.map-box').scrollIntoViewIfNeeded()
  await captura?.(cliente, 'm1-entrega')
  await cliente.getByText('Ver cómo se calcula').click()
  await expect(cliente.locator('.breakdown')).toContainText('Tarifa base')

  const nombre = `Cliente Mapa ${Date.now() % 100000}`
  await cliente.getByLabel('Dirección').fill('Edificio de prueba, piso 2')
  await cliente.getByLabel('Nombre y apellido').fill(nombre)
  await cliente.getByLabel('Teléfono', { exact: true }).fill(telefono())
  await cliente.getByRole('radio', { name: 'Efectivo en $' }).check()
  await cliente.getByLabel('¿Con cuánto pagas?').fill('100')
  await cliente.locator('.bottom-action button').click()
  await expect(cliente.getByRole('heading', { name: /envíalo por WhatsApp/ })).toBeVisible()
  await expect(cliente.locator('.ride-status')).toContainText('de recorrido')
  return { cliente, nombre, telefonoCliente, pixel }
}
