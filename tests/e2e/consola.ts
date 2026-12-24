/**
 * Lo que toda prueba de la consola necesita: entrar, moverse y abrir una sesión.
 *
 * Los destinos se buscan dentro del carril —o de la barra de abajo, que en el teléfono es lo mismo—
 * y no en toda la página: «Sesiones» sale en más sitios, y pinchar el primero que aparezca deja de
 * probar la navegación para probar la suerte.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';

export const PASSWORD = 'e2e-password-de-pruebas';
export const PROMPT = 'Qué quieres que haga el agente';

export const isPhone = (testInfo: TestInfo): boolean => testInfo.project.name === 'movil';

export const nav = (page: Page, name: string | RegExp) => page.locator('.rail').getByRole('link', { name });

export async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Usuario').fill('braian');
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(nav(page, /^Sesiones/)).toBeVisible();
}

/** Ir a una sección. En el teléfono, dentro de una conversación no hay barra: antes se sale. */
export async function go(page: Page, name: 'Sesiones' | 'Trabajo' | 'Sala' | 'Terminal'): Promise<void> {
  const link = nav(page, new RegExp(`^${name}`));
  if (!await link.isVisible()) await page.getByRole('link', { name: /^Volver a / }).first().click();
  await link.click();
}

/** Una sesión de la lista, por su nombre. */
export const row = (page: Page, title: string | RegExp) => page.locator('.session-row', { hasText: title });

/** Abrir una sesión: buscarla y tocarla. Un solo toque, que es como se usa. */
export async function openSession(page: Page, title: string): Promise<string> {
  await go(page, 'Sesiones');
  await page.getByLabel('Buscar sesiones').fill(title);
  await row(page, title).locator('.session-open').click();
  await expect(page).toHaveURL(/\/w\//);
  await expect(page.getByLabel(PROMPT)).toBeVisible();
  return page.url();
}

/** La hoja o el diálogo que está abierto. */
export const sheet = (page: Page) => page.locator('dialog[open]').last();
export async function closeSheet(page: Page): Promise<void> {
  await sheet(page).getByRole('button', { name: 'Cerrar', exact: true }).click();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}

/** Abrir una terminal en una máquina y esperar a que conteste. */
export async function openTerminal(page: Page): Promise<void> {
  await page.goto('/terminal?host=bastion&provider=claude');
  await expect(page.getByText('conectada', { exact: true })).toBeVisible({ timeout: 30_000 });
}

/**
 * Un fallo se cuenta con el sitio donde está: «color-contrast» a secas no se arregla, hay que saber
 * qué elemento y con qué colores, y eso lo trae axe en el nodo.
 */
export function describeViolations(violations: Array<{ id: string; nodes: Array<{ target: unknown[]; failureSummary?: string }> }>): string[] {
  return violations.flatMap((violation) => violation.nodes.map((node) => [
    violation.id, node.target.join(' '), (node.failureSummary ?? '').split('\n').slice(1).join(' ').slice(0, 220),
  ].filter(Boolean).join(' | ')));
}

/** WCAG 2.1 A y AA. El lienzo de xterm es de terceros y trae su propio árbol accesible. */
export async function a11y(page: Page): Promise<string[]> {
  // Una transición a medias se mide con colores que no existen: primero que se quede quieta.
  // Las que no acaban nunca —o dependen del scroll— no se esperan, y las demás, un segundo como mucho.
  await page.evaluate(() => Promise.race([
    Promise.all(document.getAnimations().filter((one) => one.playState === 'running' && one.timeline === document.timeline && one.effect?.getTiming().iterations !== Infinity).map((one) => one.finished.catch(() => null))),
    new Promise((resolve) => { setTimeout(resolve, 1000); }),
  ]));
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).exclude('.terminal-host').analyze();
  return describeViolations(result.violations);
}

/** Lo que se sale de la pantalla por la derecha, con nombre. */
export const overflow = (page: Page): Promise<string[]> => page.evaluate(() => {
  const width = document.documentElement.clientWidth;
  if (document.documentElement.scrollWidth <= width) return [];
  return [...document.querySelectorAll<HTMLElement>('body *')].filter((element) => element.getBoundingClientRect().right > width + 1)
    .slice(0, 5).map((element) => `${element.tagName}.${element.className}`);
});
