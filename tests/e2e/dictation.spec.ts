/**
 * Dictar con un micrófono de verdad, o casi: Chromium toma un WAV por micrófono y todo lo demás es lo
 * que se despliega —permiso, política de la página, worklet, remuestreo, corte por pausas y core—.
 *
 * El fichero son dos tonos con una pausa en medio, y el servicio de mentira contesta con el que oye.
 */
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { a11y, login, openSession } from './consola.js';

const RATE = 48_000;
/** Tonos que suben y bajan como sílabas: uno fijo se lo lleva la supresión de ruido del navegador. */
function recording(): string {
  const parts: Array<[hz: number, seconds: number]> = [[0, 0.6], [600, 1.4], [0, 1.4], [1200, 1.4], [0, 25]];
  const samples = parts.flatMap(([hz, seconds]) => Array.from({ length: seconds * RATE }, (_, at) => {
    const syllable = Math.max(0, Math.sin((2 * Math.PI * 4 * at) / RATE));
    return hz ? Math.round(Math.sin((2 * Math.PI * hz * at) / RATE) * syllable * 14_000) : 0;
  }));
  const wav = Buffer.alloc(44 + samples.length * 2);
  wav.write('RIFF', 0); wav.writeUInt32LE(36 + samples.length * 2, 4); wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(RATE, 24); wav.writeUInt32LE(RATE * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34);
  wav.write('data', 36); wav.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((value, at) => wav.writeInt16LE(value, 44 + at * 2));
  const file = join(mkdtempSync(join(tmpdir(), 'jarvis-dictado-')), 'voz.wav');
  writeFileSync(file, wav);
  return file;
}

test.use({ launchOptions: { args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', `--use-file-for-fake-audio-capture=${recording()}`] } });

const field = 'Qué quieres que haga el agente';

test('se habla, cada frase cae en la caja al hacer una pausa, y se para con otro toque', async ({ page }) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !/401|Failed to load resource/.test(message.text())) problems.push(message.text()); });
  await login(page);
  await openSession(page, 'timeout del pool');
  const box = page.getByLabel(field);
  await box.fill('Mira:');

  await page.getByRole('button', { name: 'Dictar', exact: true }).click();
  const stop = page.getByRole('button', { name: 'Parar de dictar' });
  await expect(stop).toBeVisible();
  await expect(page.locator('.voice')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Atajos' })).toBeHidden();
  await expect(box).toHaveValue(/^Mira: tono de 600$/, { timeout: 15_000 });
  expect(await a11y(page)).toEqual([]);
  // El segundo tono llega sin haber tocado nada, y detrás del primero.
  await expect(box).toHaveValue(/^Mira: tono de 600 tono de 1200/, { timeout: 15_000 });

  const row = await page.locator('.composer-row').evaluate((element) => ({ inner: element.scrollWidth, outer: element.clientWidth }));
  expect(row.inner).toBeLessThanOrEqual(row.outer);
  await stop.click();
  await expect(page.getByRole('button', { name: 'Dictar', exact: true })).toBeVisible();
  await expect(page.locator('.voice')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Atajos' })).toBeVisible();
  expect(problems).toEqual([]);
});

test('hablar y enviar: se manda lo dicho entero', async ({ page }) => {
  await login(page);
  await openSession(page, 'timeout del pool');
  await page.getByLabel(field).fill('');
  await page.getByRole('button', { name: 'Dictar', exact: true }).click();
  // El navegador repite la grabación desde donde vaya: basta con que haya caído una frase.
  await expect(page.getByLabel(field)).toHaveValue(/tono de \d+/, { timeout: 40_000 });
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.getByLabel(field)).toHaveValue('');
  await expect(page.locator('.turn').last()).toContainText(/tono de \d+/);
});
