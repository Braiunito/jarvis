/** El modo efímero de punta a punta: se entra, contesta, y al recargar no queda nada. */
import { expect, test } from '@playwright/test';
import { a11y, isPhone, login, overflow } from './consola.js';

test('una pregunta efímera contesta y desaparece al recargar', async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on('pageerror', (error) => problems.push(error.message));
  await login(page);
  await page.getByRole('link', { name: isPhone(testInfo) ? 'Pregunta efímera' : 'Efímero' }).click();
  await expect(page.getByText('Pregunta lo que sea')).toBeVisible();
  expect(await a11y(page), 'vacía').toEqual([]);

  const field = page.getByLabel('Pregunta efímera');
  await field.fill('cuánto pesa un ornitorrinco');
  await page.getByRole('button', { name: 'Preguntar', exact: true }).click();
  await expect(page.locator('.answer')).toContainText('Respuesta aparte a: cuánto pesa un ornitorrinco');
  await field.fill('y uno grande');
  await page.getByRole('button', { name: 'Preguntar', exact: true }).click();
  await expect(page.locator('.answer')).toHaveCount(2);
  expect(await a11y(page), 'con respuestas').toEqual([]);
  expect(await overflow(page), 'con respuestas').toEqual([]);
  await page.screenshot({ path: `test-results/efimero-${testInfo.project.name}.png` });

  await page.goto('/runs');
  await expect(page.getByText('ornitorrinco')).toHaveCount(0);
  await page.goto('/quick');
  await expect(page.getByText('Pregunta lo que sea')).toBeVisible();
  await expect(page.getByText('ornitorrinco')).toHaveCount(0);
  expect(problems).toEqual([]);
});
