/**
 * Capturas para revisar el aspecto a mano.
 *
 * No afirma nada —de eso se encargan los flujos— pero mirar la pantalla de verdad es la única forma de
 * ver que un icono se ha quedado solo en su línea. Van a `evidence/` y no se versionan.
 */
import { test, type Page } from '@playwright/test';
import { go, login, openSession, openTerminal, PROMPT } from './consola.js';

for (const scheme of ['light', 'dark'] as const) {
  test(`capturas en ${scheme === 'light' ? 'claro' : 'oscuro'}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    const shoot = async (name: string, here: Page = page): Promise<void> => {
      await here.waitForTimeout(700);
      await here.screenshot({ path: `evidence/ui-${testInfo.project.name}-${scheme}-${name}.png` });
    };
    await login(page);
    await page.locator('.session-row').first().waitFor();
    await shoot('sesiones');
    // Un trabajo de verdad: sin pasos, la cinta no se puede mirar.
    await openSession(page, 'timeout del pool');
    await page.getByLabel(PROMPT).fill('@@slow:4 revisa el pool');
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    await page.getByRole('region', { name: 'Trabajo en marcha' }).getByRole('button', { name: 'Parar' }).waitFor();
    await shoot('trabajando');
    await page.getByRole('region', { name: 'Trabajo en marcha' }).waitFor({ state: 'detached', timeout: 60_000 });
    await shoot('conversacion');
    await go(page, 'Trabajo');
    await shoot('trabajo');
    for (const [name, path] of [['sala', '/machine-room'], ['alertas', '/alerts'], ['salud', '/health']] as const) { await page.goto(path); await shoot(name); }
    await openTerminal(page);
    await shoot('terminal');
  });
}
