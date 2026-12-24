/**
 * La terminal con las manos: el teclado del teléfono, la pantalla completa y subir a leer.
 *
 * Una terminal en un teléfono cabe en muy poco, y lo que se fue por arriba no está en el navegador.
 */
import { expect, test, type Page } from '@playwright/test';
import { a11y, closeSheet, isPhone, login, openTerminal, overflow, sheet } from './consola.js';

const UP = 'Subir en el historial de la sesión';
const DOWN = 'Bajar en el historial de la sesión';
const END = 'Volver al final de la sesión';

/** Lo que la página manda por el socket. */
function listen(page: Page): string[] {
  const sent: string[] = [];
  page.on('websocket', (socket) => socket.on('framesent', (frame) => { if (typeof frame.payload === 'string') sent.push(frame.payload); }));
  return sent;
}
/** Lo que se tecleó: los controles viajan como JSON y las teclas, tal cual. */
const typed = (sent: string[]): string[] => sent.filter((payload) => !payload.startsWith('{'));

/** La rejilla y el hueco que tiene. */
const measure = (page: Page): Promise<{ grid: number; box: number }> => page.evaluate(() => ({
  grid: document.querySelector('.terminal-host .xterm-screen')!.getBoundingClientRect().height,
  box: document.querySelector('.terminal-host')!.getBoundingClientRect().height,
}));

test.beforeEach(async ({ page }) => { await login(page); });

/**
 * Ningún test puede dejar una sesión mirando al pasado: subir mete a tmux en su modo copia, y ahí las
 * teclas dejan de llegar a la shell. La sesión sobrevive al test, así que el siguiente se reengancha a
 * ella, teclea y no ve su propio eco.
 */
test.afterEach(async ({ page }) => {
  const end = page.getByRole('button', { name: END });
  if (!await end.isVisible().catch(() => false)) return;
  await end.click().catch(() => undefined);
  await page.waitForTimeout(300);
});

test('no tiene fallos de accesibilidad ni se sale de la pantalla', async ({ page }) => {
  await openTerminal(page);
  expect(await a11y(page)).toEqual([]);
  expect(await overflow(page)).toEqual([]);
  await page.getByRole('button', { name: 'Opciones de la terminal' }).click();
  await expect(sheet(page)).toBeVisible();
  expect(await a11y(page), 'opciones').toEqual([]);
  await closeSheet(page);
});

test('con el teclado virtual abierto, la terminal y sus teclas siguen a la vista', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), 'el teclado virtual sólo existe en el teléfono');
  await openTerminal(page);
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { value: 420, configurable: true });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  const esc = page.getByRole('button', { name: 'Esc', exact: true });
  await expect.poll(async () => { const box = await esc.boundingBox(); return box!.y + box!.height; }).toBeLessThanOrEqual(420);
  // La terminal encoge en vez de empujar las teclas fuera.
  const { box } = await measure(page);
  expect(box).toBeLessThanOrEqual(320);
  expect(box).toBeGreaterThan(100);
});

test('a pantalla completa ocupa lo que se libera, y se puede volver', async ({ page }) => {
  await openTerminal(page);
  const before = await measure(page);
  await page.getByRole('button', { name: 'Opciones de la terminal' }).click();
  await sheet(page).getByRole('button', { name: 'Pantalla completa' }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement?.className)).toBe('tty');
  /*
   * Que el hueco crezca no basta: si xterm no se reajusta queda una terminal enorme con el contenido
   * apelotonado arriba, y tmux pintando al tamaño viejo.
   */
  await expect.poll(async () => { const now = await measure(page); return now.grid / now.box; }, { timeout: 10_000 }).toBeGreaterThan(0.85);
  expect((await measure(page)).box).toBeGreaterThanOrEqual(before.box);

  await page.getByRole('button', { name: 'Opciones de la terminal' }).click();
  await sheet(page).getByRole('button', { name: 'Salir de pantalla completa' }).click();
  await expect.poll(() => page.evaluate(() => document.fullscreenElement)).toBeNull();
  // Agrandar y encoger no son el mismo camino: si se queda con las filas de antes, se sale por debajo.
  await expect.poll(async () => { const now = await measure(page); return now.grid <= now.box + 2; }, { timeout: 10_000 }).toBe(true);
  await expect(page.getByText('conectada', { exact: true })).toBeVisible();
});

test('se puede subir y bajar por el historial sin teclear dentro', async ({ page }) => {
  const sent = listen(page);
  await openTerminal(page);
  // Un emulador contesta a lo que el programa remoto le pregunta al conectar, sin que nadie teclee.
  await page.waitForTimeout(500);
  sent.length = 0;
  await page.evaluate(() => {
    (window as unknown as { wheels: number[] }).wheels = [];
    document.querySelector('.xterm-screen')?.addEventListener('wheel', (event) => { (window as unknown as { wheels: number[] }).wheels.push((event as WheelEvent).deltaY); }, true);
  });
  for (const name of [UP, DOWN, END]) await page.getByRole('button', { name }).click();
  await page.waitForTimeout(300);

  const controls = sent.filter((payload) => payload.includes('"type":"scroll"'));
  expect(controls).toContain('{"type":"scroll","action":"end"}');
  expect(controls.every((payload) => /"action":"(up|down|end)"/.test(payload))).toBe(true);
  // Mirar no es teclear: ni un byte al TTY.
  expect(typed(sent)).toEqual([]);
  /*
   * Ni una rueda: con la pantalla alternativa, xterm traduce una rueda a treinta flechas del cursor, y
   * dentro de un agente eso le navega el historial de prompts y le cambia lo que tiene escrito.
   */
  expect(await page.evaluate(() => (window as unknown as { wheels: number[] }).wheels)).toEqual([]);
  await expect(page.getByText('conectada', { exact: true })).toBeVisible();
});

test('un toque sube una vez, mantenerlo sigue y soltar lo para', async ({ page }) => {
  const sent = listen(page);
  await openTerminal(page);
  await page.waitForTimeout(500);
  sent.length = 0;
  const up = page.getByRole('button', { name: UP });
  const ups = (): number => sent.filter((payload) => payload.includes('"action":"up"')).length;

  await up.click();
  await page.waitForTimeout(200);
  expect(ups()).toBe(1);

  sent.length = 0;
  await up.hover();
  await page.mouse.down();
  await page.waitForTimeout(800);
  await page.mouse.up();
  expect(ups()).toBeGreaterThan(2);
  const released = sent.length;
  await page.waitForTimeout(500);
  expect(sent.length).toBe(released);
  expect(typed(sent)).toEqual([]);
});
