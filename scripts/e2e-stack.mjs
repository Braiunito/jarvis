#!/usr/bin/env node
/**
 * El stack que usan las pruebas de punta a punta.
 *
 * Es el mismo `dev-local` pero con su propio estado, su propio puerto y una cuenta ya creada, de
 * forma que la suite no dependa de lo que haya quedado de una sesión anterior.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * El front se construye si el bundle está viejo, y se dice.
 *
 * Esto sirve `apps/web/dist`, que no lo genera nadie por el camino: `tsc -b` compila el core y el
 * gateway, pero el navegador se lleva lo que dejó el último `vite build`. Sin esta comprobación,
 * una pantalla recién cambiada se prueba contra el bundle anterior y la suite falla diciendo que
 * no encuentra un botón que sí está en el código — o, peor, pasa en verde sin haber probado el
 * cambio. Cuesta cinco segundos y ahorra media hora de buscar en el sitio equivocado.
 */
function masReciente(dir) {
  let ultimo = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    ultimo = Math.max(ultimo, entry.isDirectory() ? masReciente(full) : statSync(full).mtimeMs);
  }
  return ultimo;
}

const bundle = join(root, 'apps/web/dist');
const fuentes = join(root, 'apps/web/src');
const bundleAl = existsSync(bundle) ? masReciente(bundle) : 0;
if (existsSync(fuentes) && masReciente(fuentes) > bundleAl) {
  console.log('[e2e] el front está más nuevo que su bundle: construyendo apps/web…');
  const built = spawnSync('npm', ['run', '-w', '@jarvis/web', 'build'], { cwd: root, stdio: 'inherit' });
  if (built.status !== 0) {
    console.error('[e2e] no se pudo construir el front; las pruebas medirían el bundle anterior');
    process.exit(1);
  }
}
// Un puerto distinto es un stack distinto: puertos, base y tmux propios, para correr varios a la vez.
const port = Number(process.env.JARVIS_E2E_PORT ?? 8099);
const corePort = port - 2;
const indexPort = port - 1;
const whatsappPort = port - 3;
const gatePort = port - 4;
const dictationPort = port - 5;
const state = join(root, '.e2e', String(port));
/** Los tmux de los hosts falsos de este stack: sin apagarlos, cada pasada deja los suyos vivos. */
const fakeRoot = join(state, 'fake-ssh');
const stopTmux = () => {
  for (const host of ['bastion', 'serverB']) {
    spawnSync('tmux', ['-L', `jarvis-${host}-${createHash('sha1').update(fakeRoot).digest('hex').slice(0, 8)}`, 'kill-server'], { stdio: 'ignore' });
  }
};
stopTmux();
rmSync(state, { recursive: true, force: true });
mkdirSync(state, { recursive: true });
for (const demo of ['app', 'deploy', 'edge']) mkdirSync(join('/tmp/jarvis-demo', demo), { recursive: true });

/**
 * Y lo mismo con el core y el gateway, que tampoco los construye nadie por el camino.
 *
 * Sin esto, un árbol recién clonado —o un worktree— arranca, no encuentra `dist/main.js` y muere
 * con un `MODULE_NOT_FOUND` enterrado en la salida del servidor; lo que se ve arriba es un
 * «Timed out waiting 60000ms» que no señala a nada. Pasó comprobando esto mismo.
 */
for (const entrada of ['apps/core/dist/main.js', 'apps/gateway/dist/src/main.js']) {
  if (existsSync(join(root, entrada))) continue;
  console.log(`[e2e] falta ${entrada}: compilando el proyecto…`);
  const built = spawnSync('npm', ['run', 'typecheck'], { cwd: root, stdio: 'inherit' });
  if (built.status !== 0) {
    console.error('[e2e] no se pudo compilar; las pruebas no tendrían contra qué correr');
    process.exit(1);
  }
  break;
}

const PASSWORD = 'e2e-password-de-pruebas';
const shared = {
  ...process.env,
  JARVIS_DATA_DIR: join(state, 'gateway'),
  JARVIS_INTERNAL_SECRET: 'e2e-internal-secret',
};

// La cuenta se crea antes de levantar nada: en este producto una cuenta sólo existe si alguien
// la creó por terminal, y la prueba no puede saltarse esa regla.
const users = join(root, 'apps/gateway/dist/bin/jarvis-users.js');
const runUsers = (args) => spawn(process.execPath, [users, ...args], { env: shared, stdio: 'inherit' });
await new Promise((done) => runUsers(['add', 'braian', 'Braian']).on('exit', done));
await new Promise((done) => runUsers(['set-password', 'braian', PASSWORD]).on('exit', done));

const children = [];
const start = (name, args, env) => {
  const child = spawn(process.execPath, args, { env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', (chunk) => process.stdout.write(`[${name}] ${chunk}`));
  child.stderr.on('data', (chunk) => process.stderr.write(`[${name}] ${chunk}`));
  children.push(child);
};

start('index', [join(root, 'packages/testkit/bin/fake-index.mjs')], { ...shared, JARVIS_FAKE_INDEX_PORT: String(indexPort) });
start('whatsapp', [join(root, 'packages/testkit/bin/fake-whatsapp.mjs')], { ...shared, JARVIS_FAKE_WHATSAPP_PORT: String(whatsappPort) });
start('dictado', [join(root, 'packages/testkit/bin/fake-dictation.mjs')], { ...shared, JARVIS_FAKE_DICTATION_PORT: String(dictationPort) });
// La puerta es la de verdad: lo que ella no deja pasar, la consola tampoco lo consigue aquí.
start('gate', [join(root, 'apps/core/dist/whatsapp/gate.js')], {
  ...shared, JARVIS_WHATSAPP_ENGINE_URL: `http://127.0.0.1:${whatsappPort}`, JARVIS_WHATSAPP_PASSWORD: 'fake', JARVIS_WHATSAPP_GATE_PORT: String(gatePort), JARVIS_WHATSAPP_GATE_BIND: '127.0.0.1',
});
start('core', [join(root, 'apps/core/dist/main.js')], {
  ...shared,
  JARVIS_CORE_DB: join(state, 'core', 'core.db'),
  JARVIS_CORE_BIND: '127.0.0.1',
  JARVIS_CORE_PORT: String(corePort),
  JARVIS_HOSTS: 'bastion,serverB,serverC,deadhost',
  JARVIS_BASTION_HOST: 'bastion',
  JARVIS_SSH_COMMAND: join(root, 'packages/testkit/bin/fake-ssh.mjs'),
  JARVIS_KNOWN_HOSTS_FILE: '',
  JARVIS_FAKE_SSH_ROOT: fakeRoot,
  JARVIS_SPOOL_ROOT: join(state, 'spool'),
  JARVIS_ATTACHMENT_ROOT: join(state, 'attachments'),
  JARVIS_INDEX_URL: `http://127.0.0.1:${indexPort}`,
  JARVIS_WHATSAPP_URL: `http://127.0.0.1:${gatePort}`,
  // Con la variable puesta se prueba con el modelo de verdad (`python3 apps/dictation/server.py`).
  JARVIS_DICTATION_URL: process.env.JARVIS_DICTATION_URL ?? `http://127.0.0.1:${dictationPort}`,
  JARVIS_POLL_INTERVAL_MS: '300',
});
start('gateway', [join(root, 'apps/gateway/dist/src/main.js')], {
  ...shared,
  JARVIS_PORT: String(port),
  JARVIS_BIND: '127.0.0.1',
  JARVIS_CORE_URL: `http://127.0.0.1:${corePort}`,
  JARVIS_STATIC_DIR: join(root, 'apps/web/dist'),
  JARVIS_RP_ID: 'localhost',
  JARVIS_ORIGINS: `http://127.0.0.1:${port},http://localhost:${port}`,
  JARVIS_INSECURE_LOGIN: 'true',
  JARVIS_INSECURE_COOKIES: 'true',
});

const stop = () => {
  for (const child of children) if (!child.killed) child.kill('SIGTERM');
  stopTmux();
};
process.on('SIGINT', () => { stop(); process.exit(0); });
process.on('SIGTERM', () => { stop(); process.exit(0); });
