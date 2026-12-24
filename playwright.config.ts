import { defineConfig, devices } from '@playwright/test';

/**
 * Cada ejecución levanta su propio stack en su propio puerto, así que se pueden correr varias a la
 * vez: `JARVIS_E2E_PORT=8199 npx playwright test --project=movil` junto a la de siempre.
 */
const port = Number(process.env['JARVIS_E2E_PORT'] ?? 8099);

/**
 * Los cinco flujos críticos, en escritorio y en móvil.
 *
 * El stack entero se levanta contra hosts falsos: es la única forma de probar durabilidad de
 * verdad —tmux, spool, reinicios— sin depender de un bastión que puede no estar.
 */
export default defineConfig({
  testDir: './tests/e2e',
  outputDir: `test-results/${port}`,
  fullyParallel: false,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: process.env['CI'] ? [['list'], ['json', { outputFile: 'evidence/e2e-report.json' }]] : 'list',
  use: {
    baseURL: process.env['JARVIS_E2E_URL'] ?? `http://127.0.0.1:${port}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'escritorio', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    /**
     * Móvil de 390×844 con táctil.
     *
     * A propósito sin `isMobile`: esa emulación reinterpreta el meta viewport y acaba con un
     * viewport de layout de 1476 px de alto mientras la ventana visible mide 844. Una barra fija
     * abajo se coloca entonces fuera de la pantalla y nada de lo que hay ahí se puede pulsar, que
     * es un artefacto del emulador y no algo que le pase a nadie con un teléfono.
     */
    {
      name: 'movil',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 390, height: 844 },
        hasTouch: true,
        deviceScaleFactor: 2,
      },
    },
  ],
  webServer: {
    command: 'node scripts/e2e-stack.mjs',
    url: `http://127.0.0.1:${port}/healthz`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
