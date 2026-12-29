import { defineConfig, devices } from '@playwright/test'

/**
 * Corren contra el ambiente de pruebas (docker-compose.test.yml), que compila la app como en
 * producción. El cliente compra desde un teléfono (Android y iPhone); el panel se usa en computadora.
 */
export default defineConfig({
  testDir: './tests',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'reporte' }]],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:8090',
    locale: 'es-VE',
    timezoneId: 'America/Caracas',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'tienda-android', testMatch: /tienda\.spec/, use: { ...devices['Pixel 7'] } },
    { name: 'tienda-iphone', testMatch: /tienda\.spec/, use: { ...devices['iPhone 13'] } },
    { name: 'panel', testMatch: /(panel|venta|codigo)\.spec/, use: { ...devices['Desktop Chrome'] } },
  ],
})
