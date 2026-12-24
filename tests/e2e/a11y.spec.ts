/**
 * Accesibilidad y teléfono, comprobados en la aplicación de verdad.
 *
 * No es una auditoría completa —eso no lo da ninguna herramienta— pero sí cubre lo que se rompe
 * solo al editar pantallas: contraste por debajo de AA, un botón sin nombre, algo que se sale por la
 * derecha. Corre contra el mismo stack que los flujos, así que mide la página real.
 *
 * Lo que axe no puede ver va aparte: que el foco se vea, que el orden de tabulación empiece por el
 * atajo al contenido, y que con el dedo los objetivos midan 44 px.
 */
import { expect, test, type Page } from '@playwright/test';
import { a11y, closeSheet, go, isPhone, login, nav, openSession, overflow, sheet } from './consola.js';

/** Todos los plegables del hilo, abiertos. El primero cada vez: al pulsarlo cambia cuál es el siguiente. */
async function expandAll(page: Page): Promise<void> {
  const folded = page.locator('main').locator('[aria-expanded="false"]:not([aria-haspopup])');
  for (let guard = 0; guard < 30 && await folded.count(); guard += 1) await folded.first().click();
}

test('la pantalla de entrada', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByLabel('Usuario')).toBeVisible();
  expect(await a11y(page)).toEqual([]);
  expect(await overflow(page)).toEqual([]);
});

/** Las pantallas y lo que tiene que haber llegado para que medirlas signifique algo. */
const SCREENS: Array<{ name: string; path: string; ready: (page: Page) => ReturnType<Page['locator']> }> = [
  { name: 'Sesiones', path: '/', ready: (page) => page.locator('.session-row').first() },
  { name: 'Trabajo', path: '/runs', ready: (page) => page.getByRole('heading', { name: 'Trabajo' }).first() },
  { name: 'Terminal', path: '/terminal', ready: (page) => page.getByRole('region', { name: 'Terminales en bastion' }) },
  { name: 'Sala', path: '/machine-room', ready: (page) => page.getByRole('button', { name: 'Cómo traer una máquina' }) },
  { name: 'Alertas', path: '/alerts', ready: (page) => page.getByRole('heading', { name: 'Alertas' }).first() },
  { name: 'Salud', path: '/health', ready: (page) => page.getByRole('button', { name: 'Copiar diagnóstico' }) },
];

for (const scheme of ['light', 'dark'] as const) {
  test.describe(scheme === 'light' ? 'tema claro' : 'tema oscuro', () => {
    test.use({ colorScheme: scheme });

    test('ninguna pantalla tiene fallos de accesibilidad', async ({ page }) => {
      await login(page);
      for (const screen of SCREENS) {
        await page.goto(screen.path);
        await expect(screen.ready(page)).toBeVisible();
        expect(await a11y(page), screen.name).toEqual([]);
      }
    });

    test('las hojas de la IA', async ({ page }) => {
      await login(page);
      await page.getByRole('button', { name: 'Renombrar sesiones' }).click();
      await expect(sheet(page).getByText('Con qué IA')).toBeVisible();
      expect(await a11y(page), 'renombrar').toEqual([]);
      expect(await overflow(page), 'renombrar').toEqual([]);
      await closeSheet(page);
      await page.getByRole('button', { name: 'Buscar con IA' }).first().click();
      await sheet(page).getByLabel('Qué estás buscando').fill('el pool de conexiones');
      await sheet(page).getByRole('button', { name: 'Buscar', exact: true }).click();
      await expect(sheet(page).locator('.ai-found').first()).toBeVisible({ timeout: 30_000 });
      expect(await a11y(page), 'los resultados').toEqual([]);
      expect(await overflow(page), 'los resultados').toEqual([]);
    });

    test('una conversación, desplegada y con sus hojas', async ({ page }) => {
      await login(page);
      await openSession(page, 'timeout del pool');
      await expect(page.locator('.turn').first()).toBeVisible();
      expect(await a11y(page), 'el hilo').toEqual([]);
      await expandAll(page);
      expect(await a11y(page), 'los turnos abiertos').toEqual([]);

      await page.getByRole('button', { name: 'Detalles de la sesión' }).click();
      await expect(sheet(page)).toBeVisible();
      expect(await a11y(page), 'los detalles').toEqual([]);
      await closeSheet(page);

      for (const [label, open] of [['permiso', /^Permiso/], ['modelo', /^Modelo/]] as const) {
        await page.locator('.chat-foot').getByRole('button', { name: open }).click();
        await expect(sheet(page)).toBeVisible();
        expect(await a11y(page), label).toEqual([]);
        await closeSheet(page);
      }
    });

    test('las hojas de empezar y de ir a', async ({ page }) => {
      await login(page);
      await page.getByRole('button', { name: /^Nueva/ }).first().click();
      await expect(sheet(page).getByRole('radio', { name: 'bastion' })).toBeChecked();
      expect(await a11y(page), 'nueva sesión').toEqual([]);
      await closeSheet(page);
      await page.keyboard.press('ControlOrMeta+k');
      await expect(sheet(page).getByRole('option').first()).toBeVisible();
      expect(await a11y(page), 'ir a').toEqual([]);
    });

    test('los distintivos de estado cumplen AA, incluidos los que aquí no salen', async ({ page }) => {
      await login(page);
      expect((await badgeContrast(page)).filter((tone) => tone.ratio < 4.5)).toEqual([]);
    });
  });
}

/**
 * Los estados que las pruebas no llegan a producir: se inserta un distintivo de cada tono y se calcula
 * el contraste con la fórmula de axe. Los colores se pintan en un lienzo para leerlos en sRGB sea cual
 * sea la notación (`color-mix()` se computa como `color()` u `oklab()`, no como `rgb()`).
 */
const TONES = ['ok', 'warn', 'danger', 'running', 'neutral', 'accent'];
const badgeContrast = (page: Page): Promise<Array<{ tone: string; ratio: number }>> => page.evaluate((tones) => {
  const canvas = document.createElement('canvas');
  canvas.width = 1; canvas.height = 1;
  const paint = canvas.getContext('2d', { willReadFrequently: true })!;
  const seen = (...layers: string[]): number[] => {
    paint.clearRect(0, 0, 1, 1);
    for (const layer of layers) { paint.fillStyle = layer; paint.fillRect(0, 0, 1, 1); }
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const luminance = (rgb: number[]): number => {
    const [r, g, b] = rgb.map((value) => { const c = value / 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const surface = getComputedStyle(document.body).backgroundColor;
  return tones.map((tone) => {
    const badge = document.createElement('span');
    badge.className = `badge ${tone}`;
    badge.textContent = 'prueba';
    document.body.append(badge);
    const style = getComputedStyle(badge);
    const back = luminance(seen(surface, style.backgroundColor));
    const ink = luminance(seen(surface, style.backgroundColor, style.color));
    badge.remove();
    return { tone, ratio: Math.round(((Math.max(back, ink) + 0.05) / (Math.min(back, ink) + 0.05)) * 100) / 100 };
  });
}, TONES);

test('nada se sale de la pantalla, del teléfono más estrecho a la tableta', async ({ page }) => {
  await login(page);
  const conversation = new URL(await openSession(page, 'índices de la tabla')).pathname;
  for (const [width, height] of [[360, 640], [390, 844], [768, 1024], [1080, 720]] as const) {
    await page.setViewportSize({ width, height });
    for (const screen of [...SCREENS, { name: 'Conversación', path: conversation, ready: (here: Page) => here.locator('.turn').first() }]) {
      await page.goto(screen.path);
      await expect(screen.ready(page)).toBeVisible();
      expect(await overflow(page), `${screen.name} a ${width}`).toEqual([]);
    }
  }
});

test('el primer tabulador lleva al contenido, y el foco se ve', async ({ page }) => {
  await login(page);
  // El atajo va antes que los destinos: con ellos delante, llegar al contenido costaba una docena de saltos.
  await page.keyboard.press('Tab');
  const skip = page.getByRole('link', { name: 'Saltar al contenido' });
  await expect(skip).toBeFocused();
  const outline = await skip.evaluate((element) => { const style = getComputedStyle(element); return { width: parseFloat(style.outlineWidth), style: style.outlineStyle }; });
  expect(outline.style).not.toBe('none');
  expect(outline.width).toBeGreaterThanOrEqual(2);
  await expect(skip).toBeInViewport();
  await skip.press('Enter');
  await expect(page.locator('main#contenido')).toBeFocused();
});

/** Con el tabulador y no con `focus()`: `:focus-visible` depende de **cómo** se llegó al elemento. */
test('recorrer la portada con el tabulador enseña siempre dónde estás', async ({ page }) => {
  await login(page);
  await expect(page.locator('.session-row').first()).toBeVisible();
  const without: string[] = [];
  const walked: string[] = [];
  for (let step = 0; step < 28; step += 1) {
    await page.keyboard.press('Tab');
    const focused = await page.evaluate(() => {
      const element = document.activeElement as HTMLElement | null;
      if (!element || element === document.body) return null;
      const style = getComputedStyle(element);
      return { label: (element.getAttribute('aria-label') || element.textContent || element.tagName).trim().slice(0, 40),
        ring: (style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2) || style.boxShadow !== 'none' };
    });
    if (!focused) break;
    walked.push(focused.label);
    if (!focused.ring) without.push(focused.label);
  }
  expect(walked.length).toBeGreaterThan(8);
  expect(without).toEqual([]);
});

test('en el teléfono, Sesiones va en el centro de la barra y es la portada', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), 'sólo aplica a la pantalla de teléfono');
  await login(page);
  const names = await page.locator('.rail').getByRole('link').evaluateAll((links) => links.filter((link) => (link as HTMLElement).offsetParent !== null).map((link) => link.textContent?.replace(/\d+/g, '').trim()));
  expect(names).toEqual(['Trabajo', 'Sala', 'Sesiones', 'Terminal', 'Alertas']);
  await expect(nav(page, /^Sesiones/)).toHaveAttribute('aria-current', 'page');
});

test('con el dedo, los objetivos miden 44 px', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), 'sólo aplica a la pantalla de teléfono');
  await login(page);
  const conversation = new URL(await openSession(page, 'timeout del pool')).pathname;
  for (const screen of [...SCREENS, { name: 'Conversación', path: conversation, ready: (here: Page) => here.locator('.turn').first() }]) {
    await page.goto(screen.path);
    await expect(screen.ready(page)).toBeVisible();
    const small = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.rail a, .topbar a, .topbar button, .btn, .icon-btn, .chip-btn, .select, .input, .avatar, .send')]
      .filter((element) => element.offsetParent !== null && !element.closest('.visually-hidden'))
      // Lo que se toca es la caja más lo que `::after` le añade alrededor, si lo hace.
      .map((element) => { const extra = getComputedStyle(element, '::after'); const box = element.getBoundingClientRect(); return { label: (element.getAttribute('aria-label') || element.textContent || element.className).trim().slice(0, 30),
        height: Math.round(Math.max(box.height, extra.content !== 'none' && extra.position === 'absolute' ? parseFloat(extra.height) || 0 : 0)) }; })
      .filter((target) => target.height < 43.5));
    expect(small, `objetivos pequeños en ${screen.name}`).toEqual([]);
  }
});

/**
 * Un botón no se selecciona: en un teléfono, mantener el dedo sobre texto seleccionable levanta el menú
 * del sistema y se come el gesto. Y lo contrario: lo que se lee se tiene que poder copiar.
 */
test('ningún control deja seleccionar su texto, y lo que se lee sí', async ({ page }) => {
  await login(page);
  for (const screen of ['Sesiones', 'Trabajo', 'Terminal'] as const) {
    await go(page, screen);
    await expect(page.locator('.topbar').last()).toBeVisible();
    const selectable = await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('button, .btn, [role="button"], .list-open')]
      .filter((element) => element.offsetParent !== null && getComputedStyle(element).userSelect !== 'none').map((element) => element.textContent?.trim().slice(0, 30) || element.className));
    expect(selectable, `controles seleccionables en ${screen}`).toEqual([]);
  }
  await openSession(page, 'timeout del pool');
  for (const text of ['.mine', '.answer']) expect(await page.locator(text).first().evaluate((element) => getComputedStyle(element).userSelect), text).not.toBe('none');
});

/** El teclado del teléfono: Playwright no abre uno, así que se simula lo único que la aplicación mira. */
test('con el teclado abierto, lo que se escribe y lo último que se dijo siguen a la vista', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), 'el teclado virtual sólo existe en el teléfono');
  await login(page);
  await openSession(page, 'timeout del pool');
  await page.getByLabel('Qué quieres que haga el agente').tap();
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, 'height', { value: 420, configurable: true });
    window.visualViewport!.dispatchEvent(new Event('resize'));
  });
  const bottom = async (selector: string): Promise<number> => { const box = await page.locator(selector).last().boundingBox(); return box!.y + box!.height; };
  await expect.poll(() => bottom('.chat-foot')).toBeLessThanOrEqual(421);
  await expect(page.locator('.topbar').last()).toBeInViewport();
  // Lo último que se dijo queda encima de la caja, no detrás.
  const foot = await page.locator('.chat-foot').boundingBox();
  expect(await bottom('.turn')).toBeLessThanOrEqual(foot!.y + 2);
});

/** Los nombres los ponen las personas, los agentes y las IA: ninguno puede ensanchar la página. */
test('un nombre larguísimo se corta en su sitio y no ensancha la pantalla', async ({ page }) => {
  await login(page);
  const long = 'Rediseño del calendario de reservas de la biblioteca y revisión de cada ficha pendiente de la semana';
  const id = (await openSession(page, 'timeout del pool')).split('/w/')[1]!;
  const now = new Date().toISOString();
  // Una sesión trabajando es la única fila que pinta su propia tarjeta: se simula para que no termine a mitad.
  await page.route(/\/api\/(runs|workspaces|sessions)(\?|$)/, async (route) => {
    const response = await route.fetch();
    const body = await response.json() as { runs?: Array<Record<string, unknown>>; workspaces?: Array<{ title: string }>; sessions?: Array<{ workspaceTitle: string }> };
    body.runs?.unshift({ id: 'r-largo', workspaceId: id, provider: 'claude', status: 'running', promptPreview: long, workHost: 'bastion', executionHost: 'bastion', cwd: `/srv/${'carpeta'.repeat(12)}`, permissionProfile: 'safe', createdAt: now, startedAt: now, finishedAt: null });
    for (const workspace of body.workspaces ?? []) workspace.title = long;
    for (const session of body.sessions ?? []) session.workspaceTitle = long;
    await route.fulfill({ response, json: body });
  });
  for (const path of ['/', '/runs']) {
    await page.goto(path);
    await expect(page.getByText(long).first()).toBeVisible();
    if (path === '/') await expect(page.locator('.live-row').first()).toBeVisible();
    expect(await overflow(page), path).toEqual([]);
  }
});
