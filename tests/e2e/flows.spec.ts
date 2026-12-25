/**
 * Los flujos críticos, tal y como los recorre una persona, en escritorio y en el teléfono.
 *
 * Corren contra el stack completo con hosts falsos: login por el gateway, sesiones del índice,
 * trabajos que de verdad arrancan tmux y escriben su spool. Si algo de esto se rompe, el producto
 * está roto para quien lo usa, no sólo para un test unitario.
 */
import { expect, test } from '@playwright/test';
import { a11y, closeSheet, go, isPhone, login, nav, openSession, openTerminal, PASSWORD, PROMPT, row, sheet } from './consola.js';

/** Nada de lo que se hace con normalidad puede dejar un error en la consola del navegador. */
const problems = new WeakMap<object, string[]>();
test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  problems.set(page, seen);
  page.on('pageerror', (error) => seen.push(`excepción: ${error.message}`));
  // Un 401 al llegar es la pregunta «¿ya estoy dentro?», y el navegador la apunta como error.
  page.on('console', (message) => { if (message.type() === 'error' && !/401|Failed to load resource/.test(message.text())) seen.push(message.text()); });
  await login(page);
});
test.afterEach(async ({ page }) => { expect(problems.get(page)).toEqual([]); });

test('retomar trabajo: la lista, buscar, filtrar por máquina y abrir con un toque', async ({ page }, testInfo) => {
  // Una sola lista, lo último primero, con el nombre corto de la carpeta y no la ruta.
  const first = page.locator('.session-row').first();
  await expect(first).toContainText('timeout del pool');
  await expect(first).toContainText('app en bastion');
  await expect(page.locator('.session-row')).toHaveCount(5);
  await expect(page.getByText('/tmp/jarvis-demo/app')).toHaveCount(0);

  // Buscar basta con el principio de una palabra, como se teclea; y también mira la máquina.
  const search = page.getByLabel('Buscar sesiones');
  await search.fill('certif');
  await expect(page.locator('.session-row')).toHaveCount(1);
  await expect(row(page, 'certificado caducado')).toBeVisible();
  await search.fill('serv');
  await expect(row(page, 'certificado caducado')).toBeVisible();
  await expect(row(page, 'pipeline de despliegue')).toHaveCount(0);
  await search.fill('no existe esto');
  await expect(page.getByText('Nada coincide')).toBeVisible();
  await page.getByRole('button', { name: 'Borrar la búsqueda' }).last().click();
  await expect(page.locator('.session-row')).toHaveCount(5);

  const chips = page.getByRole('group', { name: 'Filtrar por máquina' });
  await chips.getByRole('button', { name: /^serverB/ }).click();
  await expect(page.locator('.session-row')).toHaveCount(2);
  await chips.getByRole('button', { name: 'Todas' }).click();

  // Lo que no es abrir está en su menú: la ruta entera, la terminal, otra en la misma carpeta.
  await page.getByRole('button', { name: /^Más sobre timeout del pool/ }).click();
  await expect(sheet(page)).toContainText('/tmp/jarvis-demo/app');
  await expect(sheet(page).getByText('Empezar otra en esta carpeta')).toBeVisible();
  await closeSheet(page);

  await row(page, 'timeout del pool').locator('.session-open').click();
  await expect(page).toHaveURL(/\/w\//);
  const turn = page.locator('.turn').first();
  await expect(turn).toContainText('La API devuelve 502');
  await expect(turn).toContainText('el pool llega a 20 conexiones');
  // Se abre por el final, que es donde se dejó.
  await expect(page.locator('.turn').last()).toBeInViewport();

  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const copy = turn.getByRole('button', { name: 'Copiar la respuesta' });
  await copy.click();
  await expect(copy).toHaveAttribute('title', 'Copiado');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('el pool llega a 20 conexiones');

  // Volver: en el teléfono, la flecha; en ancho la lista sigue ahí con la abierta marcada.
  if (isPhone(testInfo)) {
    await expect(page.locator('.rail')).toHaveCount(0);
    await page.getByRole('link', { name: 'Volver a Sesiones' }).click();
    await expect(row(page, 'timeout del pool')).toBeVisible();
  } else {
    await expect(row(page, 'timeout del pool').locator('[aria-current="page"]')).toBeVisible();
  }
});

test('recoger la barra lateral deja el hilo entero, y se recuerda', async ({ page }, testInfo) => {
  const toggle = page.getByRole('button', { name: 'Barra lateral' });
  if (isPhone(testInfo)) { await expect(toggle).toHaveCount(0); return; }
  await openSession(page, 'timeout del pool');
  const list = page.getByRole('complementary', { name: 'Lista de sesiones' });
  const thread = page.locator('main');
  const before = (await thread.boundingBox())!.width;
  await toggle.click();
  await expect(list).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(toggle).toBeFocused();
  expect((await thread.boundingBox())!.width).toBeGreaterThan(before + 300);
  // Sin rótulos a la vista, cada destino sigue teniendo su nombre.
  await expect(nav(page, /^Trabajo/)).toBeVisible();
  expect(await a11y(page)).toEqual([]);

  await page.reload();
  await expect(page.getByLabel(PROMPT)).toBeVisible();
  await expect(list).toHaveCount(0);
  // Sesiones enseña la lista entera: nada queda fuera de alcance.
  await nav(page, /^Sesiones/).click();
  await expect(page.locator('main .session-row').first()).toBeVisible();
  await page.locator('main .session-row .session-open').first().click();
  await page.keyboard.press('Control+b');
  await expect(list).toBeVisible();
});

test('lo que las herramientas meten en la conversación no se lee', async ({ page }) => {
  await openSession(page, 'caché de sesiones');
  const thread = page.locator('.thread');
  await expect(thread).toContainText('Las sesiones caducan antes de tiempo.');
  await expect(thread).toContainText('El TTL de redis');
  await expect(thread).not.toContainText('system-reminder');
  await expect(thread).not.toContainText('As you answer');
  await expect(thread).not.toContainText('task-notification');
  await expect(thread).not.toContainText('skills are available');
});

test('mandar trabajo: destino y permiso a la vista, verlo en vivo y leer la respuesta', async ({ page }) => {
  await openSession(page, 'timeout del pool');

  // Lo que se ve antes de pulsar es lo que se va a ejecutar, dicho con lo que puede hacer el agente.
  await expect(page.locator('.topbar-sub').last()).toContainText('claude en bastion, app');
  const permission = page.getByRole('button', { name: /^Permiso: / });
  await expect(permission).toContainText('Sólo lectura');
  await permission.click();
  await sheet(page).getByRole('radio', { name: /^Puede editar/ }).click();
  await expect(permission).toContainText('Puede editar');
  await permission.click();
  await sheet(page).getByRole('radio', { name: /^Sólo lectura/ }).click();
  await expect(permission).toContainText('Sólo lectura');

  // Con qué modelo trabajó la sesión; y con cuál se manda esto.
  const engine = page.getByRole('button', { name: /^Modelo: / });
  await expect(engine).toContainText('Opus 5');
  await engine.click();
  await sheet(page).locator('input[value="sonnet"]').click();
  await closeSheet(page);

  const sent = page.waitForRequest((request) => request.url().endsWith('/api/runs') && request.method() === 'POST');
  await page.getByLabel(PROMPT).fill(`@@slow:12 revisa el pool\n${'Con detalle, que la respuesta sea larga. '.repeat(8)}`);
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({ model: 'sonnet', permissionProfile: 'safe' });
  await expect(page.getByLabel(PROMPT)).toHaveValue('');

  // Lo mandado se ve en el hilo; lo que hace, encima de la caja, con Parar en su sitio.
  const turn = page.locator('.turn').last();
  await expect(turn).toContainText('revisa el pool');
  const now = page.getByRole('region', { name: 'Trabajo en marcha' });
  await expect(now.getByRole('button', { name: 'Parar' })).toBeVisible();
  await expect(turn).toContainText('paso 3/12');
  await expect(now).toHaveCount(0, { timeout: 60_000 });

  // Terminado: la respuesta entera, una sola vez, y lo que hizo contado.
  await expect(turn.getByText('respuesta a: @@slow:12 revisa el pool')).toHaveCount(1);
  await expect(turn.getByRole('button', { name: /lo que hizo/ })).toHaveAccessibleName(/1 consulta|1 comando|1 lectura/);
  for (const step of ['paso 1/12', 'paso 2/12', 'paso 12/12']) await expect(turn.getByText(step, { exact: true })).toHaveCount(1);
  await expect(turn).toContainText(/sonnet/i);
  await expect(engine).toContainText(/sonnet/i);
  await expect(turn.getByRole('button', { name: 'Copiar la respuesta' }).last()).toBeAttached();
});

test('parar un trabajo y mandar otra cosa mientras trabaja', async ({ page }) => {
  await openSession(page, 'certificado caducado');
  const field = page.getByLabel(PROMPT);
  await field.fill('@@hang espera');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  const now = page.getByRole('region', { name: 'Trabajo en marcha' });
  await expect(now).toBeVisible();

  // Lo segundo espera su turno, y se dice.
  await field.fill('y luego recarga nginx');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.locator('.turn').last()).toContainText('y luego recarga nginx');
  await expect(now).toContainText('en cola');

  await now.getByRole('button', { name: 'Parar' }).click();
  await expect(page.getByText(/^Lo paraste/).last()).toBeVisible({ timeout: 40_000 });
  await expect(page.locator('.turn').last()).toContainText('respuesta a:', { timeout: 40_000 });
});

test('el borrador sobrevive a irse, volver y recargar', async ({ page }) => {
  const url = await openSession(page, 'pipeline de despliegue');
  await page.getByLabel(PROMPT).fill('esto es un borrador a medio escribir');
  // Sin esperar a nada: salir también lo guarda.
  await go(page, 'Trabajo');
  await expect(page).toHaveURL(/\/runs/);
  await page.goto(url);
  await expect(page.getByLabel(PROMPT)).toHaveValue('esto es un borrador a medio escribir');
  // Y está en el servidor, no sólo en este navegador.
  const id = new URL(url).pathname.split('/').pop();
  await expect.poll(async () => ((await (await page.request.get(`/api/workspaces/${id}`)).json()) as { draft: { body: string } }).draft.body).toBe('esto es un borrador a medio escribir');
  await page.getByLabel(PROMPT).fill('');
});

test('si el envío falla, lo escrito vuelve a la caja', async ({ page }) => {
  await openSession(page, 'pipeline de despliegue');
  await page.route('**/api/runs', (route) => (route.request().method() === 'POST' ? route.fulfill({ status: 503, json: { error: { code: 'HOST_UNREACHABLE', message: 'La máquina no responde' } } }) : route.fallback()));
  await page.getByLabel(PROMPT).fill('un mensaje que no sale');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('La máquina no responde');
  await expect(page.getByLabel(PROMPT)).toHaveValue('un mensaje que no sale');
  await page.getByLabel(PROMPT).fill('');
});

test('diagnóstico: qué está roto y cómo se copia', async ({ page }) => {
  // Se entra por el escudo, que ya avisa de que algo va mal.
  const shield = page.locator('.health-shield');
  await expect(shield).toHaveClass(/danger|warn/);
  await shield.click();
  await expect(page).toHaveURL(/\/health/);
  await expect(page.getByRole('heading', { name: 'Lo que falla' })).toBeVisible();
  await expect(page.locator('.line', { hasText: 'deadhost' }).first()).toBeVisible();
  await expect(page.getByText(/No route to host/).first()).toBeVisible();
  // Lo que va bien está plegado, contado y a un toque.
  await expect(page.getByText('ssh:bastion')).toHaveCount(0);
  await page.getByRole('button', { name: /^Ver las \d+ que van bien$/ }).click();
  await expect(page.getByText('ssh:bastion')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copiar diagnóstico' })).toBeVisible();
});

test('un enlace viejo cae en la portada, no en una pantalla en blanco', async ({ page }) => {
  await page.goto('/assistant');
  await expect(page.getByLabel('Buscar sesiones')).toBeVisible();
});

test('la paleta lleva a una sesión y a una sección', async ({ page }) => {
  await openSession(page, 'timeout del pool');
  await go(page, 'Trabajo');
  await page.keyboard.press('ControlOrMeta+k');
  await expect(page.getByRole('dialog', { name: 'Ir a' })).toBeVisible();
  await page.getByPlaceholder(/^Ir a una sesión/).fill('timeout');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/w\//);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByPlaceholder(/^Ir a una sesión/).fill('trabajo');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/runs/);
});

test('Trabajo: ver un trabajo entero y volver a donde se estaba', async ({ page }, testInfo) => {
  await openSession(page, 'índices de la tabla');
  await page.getByLabel(PROMPT).fill('@@slow:6 mide la consulta por fecha');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect(page.locator('.turn').last()).toContainText('mide la consulta por fecha');
  // Codex enseña cada orden mientras corre, no cuando ya ha acabado.
  await expect(page.getByRole('region', { name: 'Trabajo en marcha' })).toContainText(/Ejecutando make paso-\d/);
  await expect(page.getByRole('region', { name: 'Trabajo en marcha' })).toHaveCount(0, { timeout: 60_000 });
  await go(page, 'Trabajo');
  await page.getByLabel('Buscar trabajos').fill('mide la consulta');
  await page.locator('.past-link', { hasText: 'mide la consulta por fecha' }).click();
  await expect(page).toHaveURL(/\/runs\/r/);
  await expect(page.locator('main')).toContainText('mide la consulta por fecha');
  if (isPhone(testInfo)) {
    await page.goBack();
    await expect(page.locator('.past-link', { hasText: 'mide la consulta por fecha' })).toBeVisible();
  }
});

test('la terminal se abre, escribe y no se cierra al salir', async ({ page }) => {
  await go(page, 'Terminal');
  await page.getByRole('button', { name: 'Abrir otra' }).click();
  await sheet(page).locator('label', { hasText: 'bastion' }).click();
  await sheet(page).getByRole('button', { name: 'Abrir en bastion' }).click();
  await expect(page.getByText('conectada', { exact: true })).toBeVisible({ timeout: 30_000 });

  // Adjuntar de verdad se prueba escribiendo: si vuelve el eco, hay un TTY al otro lado.
  await page.locator('.terminal-host').click();
  await page.keyboard.type('hola-jarvis');
  await expect(page.getByText(/hola-jarvis/).first()).toBeVisible({ timeout: 20_000 });

  await page.getByRole('link', { name: 'Volver a Terminal' }).click();
  await expect(page.locator('.terminal-row').first()).toBeVisible({ timeout: 20_000 });
});

test('cerrar la terminal sí la mata, y lo dice antes de hacerlo', async ({ page }) => {
  await openTerminal(page);
  await page.getByRole('button', { name: 'Opciones de la terminal' }).click();
  await sheet(page).getByText('Cerrar la terminal').click();
  const question = page.getByRole('dialog', { name: '¿Cerrar esta terminal?' });
  await expect(question).toContainText('No se puede deshacer');
  await expect(question).toContainText('bastion');
  await question.getByRole('button', { name: 'Cerrar la terminal' }).click();
  await expect(page.getByRole('button', { name: 'Abrir otra' })).toBeVisible({ timeout: 20_000 });
  await expect(page.getByLabel('Terminales en bastion').locator('.terminal-row')).toHaveCount(0, { timeout: 20_000 });
});

/**
 * Estrenar una sesión sin mensaje: crea el sitio y deja escribir la primera tarea ahí. Es el camino
 * que deja el estado raro —existe aquí y todavía no en la máquina—, que la pantalla tiene que contar.
 */
test('empezar una sesión desde cero', async ({ page }) => {
  await page.getByRole('button', { name: /^Nueva/ }).first().click();
  await expect(page.getByRole('dialog', { name: 'Nueva sesión' })).toBeVisible();
  await sheet(page).locator('label', { hasText: 'bastion' }).click();
  await sheet(page).getByRole('button', { name: 'Empezar sin mensaje' }).click();
  await expect(page).toHaveURL(/\/w\//);
  await expect(page.locator('.topbar-sub').last()).toContainText('sin estrenar');
  await expect(page.getByText('Sesión sin estrenar')).toBeVisible();
  await expect(page.getByLabel(PROMPT)).toBeVisible();
});

/**
 * Las máquinas se pueden elegir aunque el sondeo tarde: abre un SSH a cada una y contesta cuando ha
 * terminado la última; con una caída son los 20 s del timeout, y durante ese rato no salía ninguna.
 */
test('las máquinas salen aunque el sondeo no conteste', async ({ page }) => {
  const isProbe = (url: URL): boolean => url.pathname === '/api/hosts' && url.searchParams.get('probe') === '1';
  let held = 0;
  await page.route(isProbe, () => { held += 1; });
  await page.reload();
  await page.getByRole('button', { name: /^Nueva/ }).first().click();
  const machines = sheet(page).getByRole('group', { name: 'Máquina' }).getByRole('radio');
  await expect(machines).toHaveCount(4, { timeout: 3_000 });
  await expect(sheet(page).getByRole('radio', { name: 'bastion' })).toBeChecked();
  for (const machine of await machines.all()) await expect(machine).toBeEnabled();
  expect(held).toBeGreaterThan(0);
});

/**
 * Con dos factores el primer paso **no** emite cookie: responde `{authenticated: false, next,
 * pending}`. Lo que se comprueba es que la pantalla obedece —qué paso toca y que devuelve la prueba
 * del anterior—, y eso no depende de quién genere esas respuestas.
 */
test('con dos factores, la pantalla pide el segundo y lleva el token pendiente', async ({ page }) => {
  await page.route('**/auth/config', (route) => route.fulfill({
    json: { rpId: 'localhost', rpName: 'Jarvis', steps: ['password', 'totp'], discoverableLogin: true, userVerification: 'required', insecureLogin: false },
  }));
  await page.route('**/auth/password/verify', (route) => route.fulfill({ json: { authenticated: false, next: 'totp', pending: 'token-de-prueba' } }));
  let checks = 0;
  page.on('request', (request) => { if (request.url().endsWith('/auth/me')) checks += 1; });
  let pending: string | null = null;
  await page.route('**/auth/totp/verify', async (route) => {
    pending = (route.request().postDataJSON() as { pending?: string }).pending ?? null;
    await route.fulfill({ json: { authenticated: true, user: { username: 'braian', displayName: 'Braian' } } });
  });

  await page.context().clearCookies();
  await page.goto('/');
  await page.getByLabel('Usuario').fill('braian');
  await page.getByLabel('Contraseña').fill(PASSWORD);
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(page.getByLabel('Código de la aplicación')).toBeVisible();
  await page.getByLabel('Código de la aplicación').fill('123456');
  await page.getByRole('button', { name: 'Confirmar' }).click();
  // Una respuesta fingida no emite sesión: volver a preguntar quién soy es la prueba de que se dio
  // por dentro al final de la cadena y no en el primer paso.
  await expect.poll(() => checks).toBeGreaterThan(1);
  expect(pending).toBe('token-de-prueba');
});

test('adjuntar, dejar fuera, volver a incluir y mandarlo con el trabajo', async ({ page }) => {
  await openSession(page, 'pipeline de despliegue');
  await page.getByLabel('Adjuntar ficheros').setInputFiles([
    { name: 'notas.txt', mimeType: 'text/plain', buffer: Buffer.from('el pool se queda sin conexiones a las 3am') },
    // Una eñe rompía la subida: contar caracteres no es contar bytes. Y un PNG de verdad, para que sea binario.
    { name: 'añoración.txt', mimeType: 'text/plain', buffer: Buffer.from('el año pasado ya pasó; ñ, á, ü', 'utf8') },
    { name: 'punto.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64') },
  ]);
  const tray = page.getByRole('list', { name: 'Ficheros preparados' });
  for (const name of ['notas.txt', 'añoración.txt', 'punto.png']) await expect(tray.getByRole('button', { name: `Quitar ${name}` })).toBeVisible({ timeout: 20_000 });
  await expect(tray.getByRole('progressbar')).toHaveCount(0, { timeout: 20_000 });

  await tray.getByRole('button', { name: 'Quitar notas.txt' }).click();
  await expect(tray).toContainText('No se envía');
  await tray.getByRole('button', { name: 'Incluir notas.txt' }).click();

  const sent = page.waitForRequest((request) => request.url().endsWith('/api/runs') && request.method() === 'POST');
  await page.getByLabel(PROMPT).fill('lee las notas');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  expect(((await sent).postDataJSON() as { attachmentIds: string[] }).attachmentIds).toHaveLength(3);
  // Salen en el mensaje, ya no en la caja; y quedan en los detalles de la sesión.
  await expect(page.locator('.turn').last().locator('.mine-files')).toContainText('añoración.txt');
  await expect(tray).toHaveCount(0);
  await page.getByRole('button', { name: 'Detalles de la sesión' }).click();
  await expect(sheet(page).locator('.detail-files')).toContainText('notas.txt');
});

test('un vídeo adjunto se manda a ver, y su informe se abre con sus fotogramas', async ({ page }) => {
  await openSession(page, 'timeout del pool');
  const watch = page.getByRole('button', { name: 'Herramientas', exact: true });
  const option = sheet(page).getByRole('checkbox', { name: 'Vídeos y audios' });
  const note = page.getByText('Tendrá que usar vídeos y audios');
  await expect(watch).toHaveAttribute('aria-pressed', 'false');
  await page.getByLabel('Adjuntar ficheros').setInputFiles({ name: 'demo.mp4', mimeType: 'video/mp4', buffer: Buffer.from('un vídeo') });
  // Se enciende solo; se puede apagar, y volver a encender.
  await expect(watch).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
  await expect(note).toBeVisible();
  await page.locator('.dock-note').getByRole('button', { name: 'Quitar' }).click();
  await expect(note).toHaveCount(0);
  await watch.click();
  await option.check();
  await closeSheet(page);
  // Con un botón más, la fila de la caja sigue cabiendo.
  const row = page.locator('.composer-row');
  expect(await row.evaluate((element) => element.scrollWidth - element.clientWidth)).toBeLessThanOrEqual(0);

  const sent = page.waitForRequest((request) => request.url().endsWith('/api/runs') && request.method() === 'POST');
  await page.getByLabel(PROMPT).fill('@@medio adjunto cuándo sale el pedido');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({ media: true });
  await expect(watch).toHaveAttribute('aria-pressed', 'false');

  const turn = page.locator('.turn').last();
  await expect(turn).toContainText('respuesta a:', { timeout: 30_000 });
  const steps = turn.locator('.ribbon-row');
  if (await steps.getAttribute('aria-expanded') === 'false') await steps.click();
  await turn.getByRole('button', { name: 'Abrir el informe' }).click();
  await expect(sheet(page)).toContainText('demo.mp4');
  await expect(sheet(page)).toContainText('el pedido sale el martes');
  const frame = sheet(page).getByRole('img', { name: 'Un rótulo azul que dice «Pedidos»' });
  await expect.poll(() => frame.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBeGreaterThan(0);
  await expect(sheet(page).getByRole('link', { name: 'Transcripción' })).toBeVisible();
  await closeSheet(page);
});

test('bifurcar abre otra pestaña con la conversación hasta ahí', async ({ page, context }) => {
  await openSession(page, 'timeout del pool');
  const opened = context.waitForEvent('page');
  await page.locator('.turn').first().getByRole('button', { name: 'Bifurcar desde aquí' }).last().click();
  const fork = await opened;
  await expect(fork).toHaveURL(/\/w\//, { timeout: 20_000 });
  await expect(fork.getByText('Lleva el contexto de la conversación original')).toBeVisible();
  // El contexto va aparte: quien escribe no se encuentra un muro que no ha escrito.
  await expect(fork.getByLabel(PROMPT)).toHaveValue('');
  await fork.close();
});

test('la barra del teléfono lleva a los cinco sitios', async ({ page }, testInfo) => {
  test.skip(!isPhone(testInfo), 'sólo en el teléfono');
  await expect(page.locator('.rail a')).toHaveCount(5);
  const x = async (name: string | RegExp): Promise<number> => (await nav(page, name).boundingBox())?.x ?? Number.NaN;
  // Sesiones, en el centro: es donde llega el pulgar.
  expect(await x(/^Sala/)).toBeLessThan(await x(/^Sesiones/));
  expect(await x(/^Sesiones/)).toBeLessThan(await x(/^Terminal/));
  await expect(nav(page, /^Sesiones/)).toHaveAttribute('aria-current', 'page');
});

test('renombrar con IA lo que se ve, en sesiones y en trabajo, sin dejar rastro y con vuelta atrás', async ({ page }) => {
  await page.getByLabel('Buscar sesiones').fill('certif');
  await expect(page.locator('.session-row')).toHaveCount(1);
  const before = await page.locator('.session-title').first().textContent();
  const runs = async (): Promise<string[]> => ((await (await page.request.get('/api/runs?limit=200')).json()) as { runs: Array<{ id: string }> }).runs.map((run) => run.id);
  const had = await runs();

  await page.getByRole('button', { name: 'Renombrar sesiones' }).click();
  // Sólo lo que deja ver el buscador, no la lista entera.
  await sheet(page).getByRole('button', { name: 'Renombrar 1 sesión' }).click();
  await expect(sheet(page).getByText(/1 sesión con nombre nuevo/)).toBeVisible({ timeout: 30_000 });
  await expect(sheet(page).locator('.ai-changes li')).toContainText('Asunto de');
  await expect(page.locator('.session-title').first()).toContainText('Asunto de');
  await sheet(page).getByRole('button', { name: 'Deshacer' }).click();
  await expect(sheet(page).getByText('Todo se llama como antes')).toBeVisible();
  await sheet(page).getByRole('button', { name: 'Listo' }).click();
  await expect(page.locator('.session-title').first()).toHaveText(before!);

  // Y en Trabajo, con uno que se acaba de mandar.
  await openSession(page, 'timeout del pool');
  await page.getByLabel(PROMPT).fill('comprueba el puerto del proxy');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  await expect.poll(async () => (await runs()).length).toBe(had.length + 1);
  await go(page, 'Trabajo');
  await page.getByLabel('Buscar trabajos').fill('puerto del proxy');
  await page.getByRole('button', { name: 'Renombrar trabajos' }).click();
  await sheet(page).getByRole('button', { name: 'Renombrar 1 trabajo', exact: true }).click();
  await expect(sheet(page).getByText(/1 trabajo con nombre nuevo/)).toBeVisible({ timeout: 30_000 });
  await sheet(page).getByRole('button', { name: 'Listo' }).click();
  // Se llama de otra forma y se sigue encontrando por lo que se pidió.
  await expect(page.locator('.past-head').first()).toContainText('Asunto de comprueba el puerto del proxy');
  expect(await runs()).toHaveLength(had.length + 1);
});

test('buscar con IA describiendo, y volver a los resultados', async ({ page }) => {
  await page.getByLabel('Buscar sesiones').fill('aquello que caducaba: certificado');
  await page.getByRole('button', { name: 'Buscar con IA' }).last().click();
  await expect(sheet(page).getByLabel('Qué estás buscando')).toHaveValue('aquello que caducaba: certificado');
  await sheet(page).getByRole('button', { name: 'Buscar', exact: true }).click();
  const found = sheet(page).locator('.ai-found', { hasText: 'certificado caducado' });
  await expect(found).toContainText('Menciona', { timeout: 30_000 });
  await found.click();
  await expect(page).toHaveURL(/\/w\//);
  await expect(page.locator('dialog[open]')).toHaveCount(0);

  await page.keyboard.press('Control+k');
  await sheet(page).getByRole('combobox').fill('zzzz');
  await sheet(page).getByRole('option', { name: /Buscar «zzzz» con IA/ }).click();
  await expect(sheet(page).locator('.ai-found', { hasText: 'certificado caducado' })).toBeVisible();
});

test('ordenar un mensaje antes de mandarlo, y deshacerlo', async ({ page }) => {
  await openSession(page, 'timeout del pool');
  const box = page.getByLabel(PROMPT);
  const mess = 'eh mira   lo del pool que se queda sin conexiones de madrugada, míralo y arréglalo, y luego pasa las pruebas antes de subir nada';
  await box.fill('corto');
  await expect(page.getByRole('button', { name: 'Ordenar el mensaje con IA' })).toHaveCount(0);
  await box.fill(mess);
  await page.getByRole('button', { name: 'Ordenar el mensaje con IA' }).click();
  await expect(box).toHaveValue(/^Ordenado: eh mira lo del pool/, { timeout: 30_000 });
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(box).toHaveValue(mess);
  await box.fill('');
});

test('los agentes que lanza un agente se ven uno a uno, con lo suyo dentro', async ({ page }) => {
  await openSession(page, 'timeout del pool');
  await page.getByLabel(PROMPT).fill('repártelo @@agentes:3 @@malo @@ritmo:900');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  const team = page.locator('.turn').last().locator('.agents');
  await expect(team.locator('.agents-head')).toContainText('3 agentes trabajando', { timeout: 30_000 });
  const first = team.locator('.agent-row').first();
  await expect(first).toContainText('Repasar los tests de pedidos');
  await first.locator('.step-line').first().click();
  await expect(first).toContainText('Leyendo');

  await expect(page.locator('.turn').last()).toContainText('respuesta a:', { timeout: 30_000 });
  // Al acabar, lo hecho se recoge en la cinta: se abre y siguen ahí, con su informe.
  const ribbon = page.locator('.turn').last().locator('.ribbon-row');
  if (await ribbon.getAttribute('aria-expanded') === 'false') await ribbon.click();
  await expect(team.locator('.agent-row')).toHaveCount(3);
  await expect(team.locator('.agent-row').last()).toContainText('Falló');
  const again = team.locator('.agent-row').first();
  if (!(await again.locator('.agent-report').count())) await again.locator('.step-line').first().click();
  await expect(again.locator('.agent-report')).toContainText('El pool se cierra dos veces');
  await expect(again.locator('.agent-report')).not.toContainText('hand-back');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
});

test('encargar a otro agente desde un trabajo: se marca, se ve y se abre lo que hizo', async ({ page }) => {
  await openSession(page, 'timeout del pool');
  await page.getByRole('button', { name: 'Herramientas', exact: true }).click();
  await sheet(page).getByRole('checkbox', { name: 'Otros agentes' }).check();
  await sheet(page).getByText('Codex', { exact: true }).click();
  await sheet(page).getByRole('button', { name: 'Listo' }).click();
  await expect(page.getByText('Tendrá que usar otro agente (Codex)')).toBeVisible();
  const sent = page.waitForRequest((request) => request.url().endsWith('/api/runs') && request.method() === 'POST');
  await page.getByLabel(PROMPT).fill('@@usa encargar {"agente":"codex","titulo":"Repasar los índices","encargo":"@@slow:3 Mira los índices"}');
  await page.getByRole('button', { name: 'Enviar', exact: true }).click();
  expect((await sent).postDataJSON()).toMatchObject({ use: { agents: 'codex' } });
  const turn = page.locator('.turn').last();
  await expect(turn).toContainText('respuesta a:', { timeout: 40_000 });
  const ribbon = turn.locator('.ribbon-row');
  if (await ribbon.getAttribute('aria-expanded') === 'false') await ribbon.click();
  const row = turn.locator('.agent-row');
  await expect(row).toContainText('Repasar los índices');
  await expect(row).toContainText('Codex');
  await row.locator('.step-line').first().click();
  await expect(row.locator('.agent-report')).toContainText('Mira los índices');
  await expect(row.locator('.agent-report')).not.toContainText('Informe de');
});

test('un fichero que entrega el agente se baja desde el chat', async ({ page }) => {
  await openSession(page, 'timeout del pool');
  const send = async (text: string) => {
    await page.getByLabel(PROMPT).fill(text);
    await page.getByRole('button', { name: 'Enviar', exact: true }).click();
    const turn = page.locator('.turn').last();
    await expect(turn).toContainText('respuesta a:', { timeout: 40_000 });
    return turn;
  };
  const turn = await send('@@usa entregar {"ruta":"/etc/hostname","nombre":"Informe de prueba.txt"}');
  const ribbon = turn.locator('.ribbon-row');
  if (await ribbon.getAttribute('aria-expanded') === 'false') await ribbon.click();
  await turn.getByRole('button', { name: /Te entregó Informe de prueba/ }).click();
  const url = /\/api\/files\/[a-f0-9]{16}\/[^\s)]+/.exec(await turn.innerText())![0];

  await send(`Aquí lo tienes: [Informe de prueba.txt](${url})`);
  const button = page.locator('.turn').last().locator('.md-download').last();
  await expect(button).toBeVisible();
  expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const download = page.waitForEvent('download');
  await button.click();
  expect((await download).suggestedFilename()).toBe('Informe de prueba.txt');
  await button.scrollIntoViewIfNeeded();
  await page.screenshot({ path: `test-results/entregar-${test.info().project.name}.png` });
});
