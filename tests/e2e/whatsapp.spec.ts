/**
 * WhatsApp de punta a punta: vincular, leer, bajar un fichero y pedirle algo a Jarvis.
 *
 * El motor es de mentira, con gente que no existe; la puerta que sólo deja leer es la de verdad.
 */
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { a11y, closeSheet, isPhone, login, openSession, overflow, PROMPT, sheet } from './consola.js';

/** Añadir una cuenta, hasta la hoja que la vincula. */
async function add(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Añadir un WhatsApp' }).click();
  await sheet(page).getByLabel('Nombre').fill('Personal');
  await sheet(page).getByRole('button', { name: 'Seguir' }).click();
}
/** El stack es uno para toda la pasada: la primera prueba que llega vincula y las demás la encuentran hecha. */
async function linked(page: Page): Promise<void> {
  await page.goto('/whatsapp');
  const chats = page.locator('.wa-chats .session-row').first();
  const none = page.getByText('Trae tu WhatsApp a Jarvis');
  await expect(chats.or(none)).toBeVisible();
  if (await none.isVisible()) {
    await add(page);
    await sheet(page).getByRole('button', { name: 'Escanear un código' }).click();
  }
  await expect(chats).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
}
const measure = async (page: Page, what: string): Promise<void> => {
  expect(await a11y(page), what).toEqual([]);
  expect(await overflow(page), what).toEqual([]);
};

test('vincular con un código, leer una conversación, bajar un PDF y preguntarle a Jarvis', async ({ page }, testInfo) => {
  const phone = isPhone(testInfo);
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  await login(page);
  // En el teléfono se llega por la cuenta, que está en Sesiones; en ancho, por el carril.
  if (phone) await page.getByRole('button', { name: /^Cuenta de/ }).click();
  await (phone ? sheet(page).getByRole('button', { name: 'WhatsApp' }) : page.locator('.rail').getByRole('link', { name: 'WhatsApp' })).click();
  await expect(page).toHaveURL(/\/whatsapp/);
  await add(page);
  if (phone) {
    // Con la consola en el mismo teléfono no hay con qué escanear: se ofrece el código escrito.
    await sheet(page).getByLabel('El número de ese WhatsApp').fill('+54 9 000 000 0009');
    await sheet(page).getByRole('button', { name: 'Darme el código' }).click();
    await expect(sheet(page).getByText('ABCD-1234')).toBeVisible();
    await sheet(page).getByRole('button', { name: 'Escanear un código' }).click();
  }
  await expect(sheet(page).getByAltText('Código para vincular WhatsApp')).toBeVisible();
  await measure(page, 'vincular');

  const chat = page.locator('.wa-chats .session-row', { hasText: 'Marta Ejemplo' });
  await expect(chat).toBeVisible();
  await expect(page.locator('dialog[open]')).toHaveCount(0);
  await measure(page, 'los chats');

  await chat.locator('.session-open').click();
  const thread = page.getByRole('region', { name: 'Mensajes' });
  await expect(thread.getByText('Empezamos el lunes 4 de enero')).toBeVisible();
  await measure(page, 'la conversación');

  const download = page.waitForEvent('download');
  await thread.getByRole('button', { name: /presupuesto-baño\.pdf/ }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe('presupuesto-baño.pdf');
  expect((await readFile(await file.path())).subarray(0, 5).toString()).toBe('%PDF-');
  await thread.getByRole('button', { name: /^Foto/ }).click();
  await expect(thread.getByRole('img', { name: 'así quedaría' })).toBeVisible();

  await page.getByRole('button', { name: 'Pedir a Jarvis', exact: true }).click();
  await measure(page, 'pedir');
  await sheet(page).getByLabel('Qué quieres sacar').fill('¿Cuánto sale?');
  await sheet(page).getByRole('button', { name: 'Leer y contestar' }).click();
  await expect(sheet(page).locator('.wa-answer')).toContainText('850.000', { timeout: 30_000 });
  await expect(sheet(page).getByText('Leí 7 mensajes y 1 PDF')).toBeVisible();
  await measure(page, 'la respuesta');
  await closeSheet(page);

  // Y volver: en el teléfono la conversación ocupa todo y se sale con la flecha.
  if (phone) await page.getByRole('link', { name: 'Volver a los chats' }).click();
  await expect(chat).toBeVisible();
  expect(problems).toEqual([]);
});

test('dejar que un agente lea un chat, sólo en ese mensaje', async ({ page }) => {
  await login(page);
  await linked(page);
  await page.goto('/');
  await openSession(page, 'caché de sesiones');
  const toggle = page.getByRole('button', { name: 'Herramientas', exact: true });
  await toggle.click();
  await measure(page, 'las herramientas');
  await sheet(page).getByRole('button', { name: /^WhatsApp/ }).click();
  await sheet(page).getByRole('button', { name: 'Marta Ejemplo', exact: true }).click();
  await measure(page, 'el permiso');
  await sheet(page).getByRole('button', { name: 'Permitir en este mensaje' }).click();
  await expect(page.getByText('Tendrá que usar WhatsApp (Marta Ejemplo)')).toBeVisible();
  await measure(page, 'permitido');
  await page.getByLabel(PROMPT).fill('Mira qué acordamos.\n@@usa whatsapp_leer');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');

  // Se ve que leyó, y que lo que leyó no está aquí.
  const turn = page.locator('.turn').last();
  await expect(turn).toContainText('respuesta a:', { timeout: 40_000 });
  const steps = turn.locator('.ribbon-row');
  if (await steps.getAttribute('aria-expanded') === 'false') await steps.click();
  await turn.getByRole('button', { name: /Leyó WhatsApp/ }).click();
  await expect(turn).toContainText('sólo lo vio el agente');
  await expect(page.getByText('850.000')).toHaveCount(0);
});

test('cargar lo anterior de un grupo no mueve lo que se está leyendo', async ({ page }) => {
  await login(page);
  await linked(page);
  await page.locator('.wa-chats .session-row', { hasText: 'Obra calle Falsa' }).locator('.session-open').click();
  const thread = page.getByRole('region', { name: 'Mensajes' });
  await expect(thread.getByText('Mensaje de obra número 130', { exact: true })).toBeInViewport();
  await thread.evaluate((box) => { box.scrollTop = 0; });
  const reading = thread.getByText('Mensaje de obra número 81', { exact: true });
  const before = (await reading.boundingBox())!.y;
  await thread.getByRole('button', { name: 'Ver anteriores' }).click();
  await expect(thread.getByText('Mensaje de obra número 31', { exact: true })).toBeAttached();
  expect(Math.abs((await reading.boundingBox())!.y - before)).toBeLessThan(60);
});

test('un nombre larguísimo, de chat, de persona o de fichero, no ensancha nada', async ({ page }) => {
  await login(page);
  await linked(page);
  const row = page.locator('.wa-chats .session-row', { hasText: 'Familia Ejemplo' });
  await expect(row).toBeVisible();
  const sizes = [360, 390, 768, 1080];
  for (const width of sizes) {
    await page.setViewportSize({ width, height: 800 });
    await page.goto('/whatsapp');
    await expect(row).toBeVisible();
    expect(await overflow(page), `los chats a ${width}`).toEqual([]);
    await row.locator('.session-open').click();
    const thread = page.getByRole('region', { name: 'Mensajes' });
    await expect(thread.getByRole('button', { name: /acta_de_la_reunion/ })).toBeVisible();
    expect(await overflow(page), `la conversación a ${width}`).toEqual([]);
    // La conversación se desplaza por dentro, y ahí un desborde no lo ve quien mide la página.
    expect(await thread.evaluate((box) => box.scrollWidth - box.clientWidth), `el hilo a ${width}`).toBeLessThanOrEqual(0);
    await page.getByRole('button', { name: 'Pedir a Jarvis', exact: true }).click();
    await expect(sheet(page)).toBeVisible();
    expect(await sheet(page).locator('.sheet-body').evaluate((box) => box.scrollWidth - box.clientWidth), `la hoja a ${width}`).toBeLessThanOrEqual(0);
    await closeSheet(page);
  }
});

for (const scheme of ['light', 'dark'] as const) {
  test(`capturas y accesibilidad en ${scheme === 'light' ? 'claro' : 'oscuro'}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme: scheme });
    await login(page);
    await linked(page);
    const chat = page.locator('.wa-chats .session-row', { hasText: 'Marta Ejemplo' });
    await expect(chat).toBeVisible();
    const shoot = async (name: string): Promise<void> => { await page.waitForTimeout(500); await page.screenshot({ path: `evidence/ui-${testInfo.project.name}-${scheme}-whatsapp-${name}.png` }); };
    await shoot('chats');
    await measure(page, 'los chats');
    await chat.locator('.session-open').click();
    await expect(page.getByText('Empezamos el lunes 4 de enero')).toBeVisible();
    await shoot('conversacion');
    await measure(page, 'la conversación');
    await page.getByRole('button', { name: 'Pedir a Jarvis', exact: true }).click();
    await sheet(page).getByLabel('Qué quieres sacar').fill('¿Cuánto sale y cuándo empiezan?');
    await shoot('pedir');
    await measure(page, 'pedir');
    await sheet(page).getByRole('button', { name: 'Leer y contestar' }).click();
    await expect(sheet(page).locator('.wa-answer')).toBeVisible({ timeout: 30_000 });
    await shoot('respuesta');
    await measure(page, 'la respuesta');
  });
}
