/**
 * La sala de máquinas, de punta a punta y a través del gateway real.
 *
 * Dos salas, tres agentes que hablan HTTP real (con su credencial en cabecera, como los clientes
 * instalados) y dos navegadores a la vez: el del proyecto (escritorio o móvil) y el otro formato.
 * Verifica lo que importa a quien usa esto: que todo llegue en vivo aunque el chat esté en
 * silencio, que lo dirigido no se filtre, que sólo lo importante llegue al teléfono y que la
 * pantalla se pueda usar con el teclado y el dedo.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';

const PASSWORD = 'e2e-password-de-pruebas';

async function login(page: Page): Promise<void> {
  await page.goto('/');
  await page.getByLabel('Usuario').fill('braian');
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.locator('.rail').getByRole('link', { name: 'Sala' })).toBeVisible();
}

/** En móvil las secciones se ven de una en una; en escritorio ya están todas. */
async function section(page: Page, name: string): Promise<void> {
  const tab = page.getByRole('navigation', { name: 'Secciones de la sala' }).getByRole('button', { name, exact: true });
  if (await tab.isVisible()) await tab.click();
}

type Agent = { id: string; name: string; token: string; api: APIRequestContext };

const percentile = (values: number[], p: number): number => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * p))]!;

test('dos salas, tres agentes y dos navegadores: todo en vivo, nada filtrado, una sola alerta', async ({ page, browser, playwright, baseURL }) => {
  test.setTimeout(150_000);
  await login(page);
  const operator = page.request;
  const origin = baseURL!;
  const roomIds: string[] = [];
  for (let i = 0; i < 2; i++) {
    const room = await (await operator.post('/api/machine-room')).json() as { room: { id: string } };
    await operator.put(`/api/machine-room/${room.room.id}/name`, { data: { name: `Prueba e2e ${i + 1}` } });
    roomIds.push(room.room.id);
  }
  const [roomId, otherRoom] = roomIds as [string, string];

  // Tres agentes con credencial propia, enrolados como los clientes: ack de las reglas vigentes.
  const agents: Agent[] = [];
  for (const name of ['Agente A', 'Agente B', 'Agente C']) {
    const made = await (await operator.post(`/api/machine-room/${roomId}/members`, { data: { name } })).json() as { id: string; token: string };
    const api = await playwright.request.newContext({ baseURL: origin, extraHTTPHeaders: { authorization: `Bearer ${made.token}` } });
    expect((await api.post('/api/machine-room/agent/ack', { data: { version: 1 } })).ok()).toBe(true);
    agents.push({ ...made, name, api });
  }
  const [a, b, c] = agents as [Agent, Agent, Agent];
  const poll = async (agent: Agent) => (await (await agent.api.get('/api/machine-room/agent/poll?after=0')).json()) as { messages: Array<{ body: string }> };

  // El segundo navegador, en el otro formato, con su propia sesión.
  const viewport = page.viewportSize() ?? { width: 1440, height: 900 };
  const otherIsMobile = viewport.width > 900;
  const second: BrowserContext = await (browser as Browser).newContext({ baseURL: origin, viewport: otherIsMobile ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: otherIsMobile });
  const other = await second.newPage();
  await login(other);
  await page.goto(`/machine-room/${roomId}`);
  await other.goto(`/machine-room/${roomId}`);
  await expect(page.getByRole('status').filter({ hasText: 'En vivo' })).toBeVisible({ timeout: 15_000 });
  await expect(other.getByRole('status').filter({ hasText: 'En vivo' })).toBeVisible({ timeout: 15_000 });

  // 1 · Lo que llega con el chat en silencio: rol, reglas y contexto, sin un solo mensaje del operador.
  const alertsBefore = ((await (await operator.get('/api/alerts')).json()) as { alerts: unknown[] }).alerts.length;
  await section(page, 'Participantes');
  await page.getByRole('button', { name: 'Detalles de Agente B' }).click();
  await page.locator('.machine-card', { hasText: 'Agente B' }).getByRole('button', { name: 'Editar rol' }).click();
  await page.getByLabel('Nombre del rol').fill('Revisor');
  await page.getByLabel('Responsabilidad').fill('Revisar cada cambio antes de integrarlo');
  await page.getByRole('button', { name: 'Guardar rol' }).click();
  await page.locator('dialog[open]').getByRole('button', { name: 'Cerrar', exact: true }).click();
  await section(other, 'Participantes');
  await other.getByRole('button', { name: 'Detalles de Agente B' }).click();
  await expect(other.locator('.machine-card', { hasText: 'Agente B' })).toContainText('Rol rev. 1: … pendiente de confirmar', { timeout: 3000 });
  // El afectado lo recibe sin que nadie le escriba, y los otros agentes también.
  for (const agent of [a, b, c]) expect((await poll(agent)).messages.some((m) => m.body.includes('[Rol · revisión 1]'))).toBe(true);
  expect((await b.api.post('/api/machine-room/agent/ack', { data: { role_version: 1 } })).ok()).toBe(true);
  await expect(other.locator('.machine-card', { hasText: 'Agente B' })).toContainText('✓ confirmada por el agente', { timeout: 3000 });
  expect(((await (await operator.get('/api/alerts')).json()) as { alerts: unknown[] }).alerts.length).toBe(alertsBefore); // cero avisos al teléfono
  await other.locator('dialog[open]').getByRole('button', { name: 'Cerrar', exact: true }).click();

  // 2 · Tres IA acuerdan una modificación y se ve en las dos pantallas, sin permiso humano.
  const state = await (await a.api.get('/api/machine-room/agent/state')).json() as { context: { version: number } };
  const made = await (await a.api.post('/api/machine-room/agent/proposals', { data: { doc: 'context', base_version: state.context.version, content: 'Objetivo: cerrar la migración', reason: 'Fijar objetivo' } })).json() as { proposal: { id: string; content_hash: string } };
  for (const agent of [b, c]) expect((await agent.api.post(`/api/machine-room/agent/proposals/${made.proposal.id}/vote`, { data: { vote: 'approve', content_hash: made.proposal.content_hash } })).ok()).toBe(true);
  await page.locator('[data-section="context"]').click();
  await expect(page.getByRole('textbox', { name: 'Contexto temporal' })).toHaveValue('Objetivo: cerrar la migración', { timeout: 3000 });
  await other.locator('[data-section="context"]').click();
  await expect(other.getByRole('textbox', { name: 'Contexto temporal' })).toHaveValue('Objetivo: cerrar la migración', { timeout: 3000 });

  for (const screen of [page, other]) await screen.locator('dialog[open]').getByRole('button', { name: 'Cerrar', exact: true }).click();

  // 3 · Lo dirigido no se filtra, y la respuesta conserva el destino.
  const directed = await (await a.api.post('/api/machine-room/agent/messages', { data: { body: 'secreto de A para B', recipient: b.id } })).json() as { seq: number };
  const answer = await (await b.api.post('/api/machine-room/agent/messages', { data: { body: 'respuesta privada de B', reply_to: directed.seq } })).json() as { recipient: string };
  expect(answer.recipient).toBe(a.id);
  expect(JSON.stringify(await poll(c))).not.toContain('secreto');
  expect(JSON.stringify(await (await c.api.get('/api/machine-room/agent/history?scope=all')).json())).not.toContain('respuesta privada');
  expect(JSON.stringify(await (await c.api.get('/api/machine-room/agent/state?since=0')).json())).not.toContain(`"entity":"${directed.seq}"`);
  await section(page, 'Conversación');
  await expect(page.locator('.machine-messages')).toContainText('respuesta privada de B');

  // 4 · 20 mensajes normales y un permiso reenviado tres veces: una sola alerta, con el enlace correcto.
  for (let i = 0; i < 20; i++) await a.api.post('/api/machine-room/agent/messages', { data: { body: `avance ${i}` } });
  const permission = { body: 'La terminal espera autorización humana para ejecutar la migración', important: true, reason: 'Terminal detenida esperando permiso', incident: 'perm-e2e', op_id: 'op-e2e-permiso-1' };
  const first = await (await a.api.post('/api/machine-room/agent/messages', { data: permission })).json() as { seq: number };
  for (let i = 0; i < 2; i++) expect((await (await a.api.post('/api/machine-room/agent/messages', { data: permission })).json() as { duplicate: boolean }).duplicate).toBe(true);
  const alerts = ((await (await operator.get('/api/alerts')).json()) as { alerts: Array<{ title: string; link: string }> }).alerts;
  expect(alerts.length).toBe(alertsBefore + 1);
  const raised = alerts.find((x) => x.title.endsWith(': Terminal detenida esperando permiso'))!;
  expect(raised.link).toBe(`/machine-room/${roomId}?message=${first.seq}`);
  await other.goto(raised.link);
  await expect(other.locator(`[data-room-seq="${first.seq}"]`)).toHaveClass(/machine-highlight/, { timeout: 8000 });
  await expect(other.locator(`[data-room-seq="${first.seq}"]`)).toContainText('Importante: Terminal detenida esperando permiso');

  // 5 · Dos salas: editar la reglas de una deja intacta la otra, y la global alcanza exactamente lo elegido.
  const rulesOf = async (id: string) => ((await (await operator.get(`/api/machine-room/${id}`)).json()) as { room: { rules: string } }).room.rules;
  const untouched = await rulesOf(otherRoom);
  await operator.put(`/api/machine-room/${roomId}/rules`, { data: { rules: 'solo esta sala' } });
  expect(await rulesOf(otherRoom)).toBe(untouched);
  await operator.put(`/api/machine-room/${roomId}/rules`, { data: { rules: 'todas las abiertas', scope: 'all_open' } });
  expect(await rulesOf(otherRoom)).toBe('todas las abiertas');

  // Cambiar las reglas obliga a todos a confirmarlas otra vez antes de escribir: es lo que se comprueba y luego se cumple.
  const blocked = await a.api.post('/api/machine-room/agent/messages', { data: { body: 'sin reconfirmar' } });
  expect(blocked.status()).toBe(400);
  for (const agent of agents) {
    const version = ((await (await agent.api.get('/api/machine-room/agent/poll')).json()) as { room: { rules_version: number } }).room.rules_version;
    expect((await agent.api.post('/api/machine-room/agent/ack', { data: { version } })).ok()).toBe(true);
  }

  // 6 · Latencia medida de punta a punta (servidor → flujo → proxy → navegador) en los dos navegadores.
  await page.goto(`/machine-room/${roomId}`);
  await other.goto(`/machine-room/${roomId}`);
  await expect(page.getByRole('status').filter({ hasText: 'En vivo' })).toBeVisible({ timeout: 15_000 });
  await expect(other.getByRole('status').filter({ hasText: 'En vivo' })).toBeVisible({ timeout: 15_000 });
  await section(page, 'Conversación'); await section(other, 'Conversación');
  const toScreen: number[] = []; const toAgent: number[] = [];
  const stream = await fetch(`${origin}/api/machine-room/agent/stream`, { headers: { authorization: `Bearer ${c.token}` } });
  expect(stream.status).toBe(200);
  expect(stream.headers.get('content-type')).toContain('text/event-stream');
  const reader = stream.body!.getReader();
  const seen: string[] = [];
  void (async () => { const decoder = new TextDecoder(); for (;;) { const { value, done } = await reader.read(); if (done) break; seen.push(decoder.decode(value)); } })();
  for (let i = 0; i < 10; i++) {
    const text = `medición ${i} ${Date.now()}`;
    const t0 = Date.now();
    // Dos emisores, para no chocar con el límite de 30 mensajes por minuto de cada uno.
    const sent = await (await (i % 2 ? b : a).api.post('/api/machine-room/agent/messages', { data: { body: text } })).json() as { seq: number };
    const results = await Promise.allSettled([
      page.locator('.machine-messages', { hasText: text }).waitFor({ timeout: 5000 }).then(() => toScreen.push(Date.now() - t0)),
      other.locator('.machine-messages', { hasText: text }).waitFor({ timeout: 5000 }).then(() => toScreen.push(Date.now() - t0)),
      (async () => { const until = Date.now() + 5000; while (!seen.join('').includes(`"entity":"${sent.seq}"`)) { if (Date.now() > until) throw new Error('el agente no recibió el aviso'); await new Promise((r) => setTimeout(r, 5)); } toAgent.push(Date.now() - t0); })(),
    ]);
    if (i === 0) console.log(`[diagnóstico] ${results.map((r) => r.status).join(', ')} · flujo del agente: ${JSON.stringify(seen.join('').slice(0, 300))}`);
    expect(results.map((r) => r.status), `muestra ${i}`).toEqual(['fulfilled', 'fulfilled', 'fulfilled']);
  }
  console.log(`[latencia e2e · gateway] pantalla p50=${percentile(toScreen, 0.5)}ms p95=${percentile(toScreen, 0.95)}ms · agente p50=${percentile(toAgent, 0.5)}ms p95=${percentile(toAgent, 0.95)}ms (${toScreen.length} y ${toAgent.length} muestras)`);
  expect(percentile(toScreen, 0.95)).toBeLessThan(1000);
  expect(percentile(toAgent, 0.95)).toBeLessThan(1000);

  // 7 · Revocar corta también la conexión ya abierta, y cerrar quita el contexto sin tocar a nadie más.
  await operator.post(`/api/machine-room/${roomId}/revoke`, { data: { id: c.id } });
  const ended = await Promise.race([reader.closed.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 20_000))]);
  expect(ended || seen.join('').includes('event: revoked')).toBe(true);
  expect((await c.api.get('/api/machine-room/agent/poll')).status()).toBe(401);
  await operator.post(`/api/machine-room/${roomId}/close`);
  expect(((await (await operator.get(`/api/machine-room/${roomId}`)).json()) as { room: { context: string } }).room.context).toBe('');
  await expect(page.getByText('Sala cerrada').first()).toBeVisible({ timeout: 5000 });
  await expect(page.locator('form.machine-composer')).toHaveCount(0);

  // 8 · La lista: la abierta arriba y la cerrada debajo, cada una en su grupo.
  await page.goto('/machine-room');
  const groups = page.locator('.machine-group');
  await expect(groups.nth(0)).toHaveAttribute('aria-label', 'Abiertas');
  await expect(groups.nth(0)).toContainText('Prueba e2e 2');
  await expect(groups.nth(1)).toHaveAttribute('aria-label', 'Cerradas');
  await expect(groups.nth(1)).toContainText('Prueba e2e 1');

  for (const agent of agents) await agent.api.dispose();
  await second.close();
});

test('accesibilidad de la sala: sin infracciones graves y operable con teclado y con el dedo', async ({ page }) => {
  await login(page);
  const room = await (await page.request.post('/api/machine-room')).json() as { room: { id: string } };
  await page.request.post(`/api/machine-room/${room.room.id}/members`, { data: { name: 'Agente', role: 'Revisar' } });
  for (const url of ['/machine-room', `/machine-room/${room.room.id}`]) {
    await page.goto(url);
    await expect(page.locator('.machine-room')).toBeVisible();
    const result = await new AxeBuilder({ page }).include('.machine-room').withTags(['wcag2a', 'wcag2aa']).analyze();
    const bad = result.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
    expect(bad.map((v) => `${v.id}: ${v.nodes.map((n) => String(n.target)).join(' | ')}`), url).toEqual([]);
  }
  // El teclado alcanza el compositor y envía; el panel móvil conserva el borrador al cambiar de sección.
  await page.getByLabel('Mensaje').fill('borrador que no debe perderse');
  await section(page, 'Participantes');
  await section(page, 'Conversación');
  await expect(page.getByLabel('Mensaje')).toHaveValue('borrador que no debe perderse');
  // En el móvil Enter inserta un salto de línea (el envío es el botón); en escritorio envía.
  if ((page.viewportSize()?.width ?? 1440) <= 900) await page.getByRole('button', { name: /Enviar/ }).click(); else await page.getByLabel('Mensaje').press('Enter');
  await expect(page.locator('.machine-messages')).toContainText('borrador que no debe perderse');
  if ((page.viewportSize()?.width ?? 1440) <= 900) {
    for (const control of await page.locator('.machine-tabs button, .machine-shared button, .machine-composer button, .machine-composer select').all()) {
      const box = await control.boundingBox();
      if (box) expect(Math.min(box.width, box.height), 'objetivo táctil').toBeGreaterThanOrEqual(24);
    }
  }
});
