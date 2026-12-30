import { defineConfig, devices } from '@playwright/test'

const byte = () => 1 + Math.floor(Math.random() * 254)
const ip = `100.${byte()}.${byte()}.${byte()}`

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
    // Cada corrida simula una conexión distinta: así no choca con el límite de pedidos de la anterior.
    extraHTTPHeaders: { 'CF-Connecting-IP': ip },
    timezoneId: 'America/Caracas',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'tienda-android', testMatch: /tienda\.spec/, use: { ...devices['Pixel 7'] } },
    { name: 'tienda-iphone', testMatch: /tienda\.spec/, use: { ...devices['iPhone 13'] } },
    { name: 'panel', testMatch: /(panel|venta|codigo|plantillas|planes|cuadre)\.spec/, use: { ...devices['Desktop Chrome'] } },
    {
      name: 'mapa',
      testMatch: /(delivery|motorizado)\.spec/,
      use: {
        ...devices['Desktop Chrome'],
        // Sin la IP simulada: Cloudflare rechaza esa cabecera y no entregaría las calles del mapa.
        extraHTTPHeaders: {},
        // El GPS del navegador exige https o localhost: dentro de Docker, «localhost» es la web de pruebas.
        baseURL: process.env.BASE_URL === 'http://web' ? 'http://localhost' : (process.env.BASE_URL ?? 'http://localhost:8090'),
        launchOptions: {
          args: [
            ...(process.env.BASE_URL === 'http://web' ? ['--host-resolver-rules=MAP localhost web'] : []),
            // MapLibre dibuja con WebGL: sin tarjeta gráfica, por software.
            '--use-angle=swiftshader',
            '--enable-unsafe-swiftshader',
          ],
        },
      },
    },
  ],
})
