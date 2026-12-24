/**
 * La IA de la casa, de punta a punta: las tres CLIs (falsas) por el ssh falso y una base de verdad.
 *
 * Lo que no puede fallar: que no quede ni un trabajo ni una sesión por haberla usado, que el nombre que
 * escribió una persona no se toque y que todo lo que se renombra se pueda dejar como estaba.
 */
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AiJob, AiState, Run, SessionSummary } from '@jarvis/contracts';
import { FakeSessionIndex, fakeSshPath, indexRow, waitFor } from '@jarvis/testkit';
import { buildApp } from '../../apps/core/src/app.js';
import { openDatabase } from '../../apps/core/src/platform/db.js';
import { buildServices, type CoreServices } from '../../apps/core/src/services.js';

const root = mkdtempSync(join(tmpdir(), 'jarvis-ai-'));
process.env['JARVIS_FAKE_SSH_ROOT'] = join(root, 'fake-ssh');

let services: CoreServices;
let app: FastifyInstance;
let index: FakeSessionIndex;

const ref = (sessionId: string) => ({ host: 'bastion', provider: 'claude' as const, sessionId });
const call = async <T>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object): Promise<{ status: number; body: T }> => {
  const response = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  return { status: response.statusCode, body: response.json<T>() };
};
const settled = async (url: string, payload: object): Promise<AiJob> => {
  const { status, body } = await call<{ id: string }>('POST', url, payload);
  expect(status).toBe(202);
  return waitFor(async () => (await call<{ job: AiJob }>('GET', `/api/ai/jobs/${body.id}`)).body.job, (job) => job.status !== 'running', { what: 'que conteste la IA', timeoutMs: 20_000 });
};
const session = async (id: string): Promise<SessionSummary> => (await call<{ sessions: SessionSummary[] }>('GET', '/api/sessions')).body.sessions.find((one) => one.ref.sessionId === id)!;
const open = async (id: string, title: string): Promise<string> => (await call<{ workspace: { id: string } }>('POST', '/api/workspaces', { ref: ref(id), cwd: '/srv/app', title })).body.workspace.id;
/** Un trabajo ya terminado, sin lanzarlo: aquí sólo importa que esté en la lista. */
const pastRun = (workspaceId: string, id: string, prompt: string): void => {
  services.db.prepare(`INSERT INTO runs (id, workspace_id, created_by, provider, session_id, prompt, work_host, execution_host, strategy, cwd, permission_profile, status, attempt, last_event_seq, created_at)
    VALUES (?, ?, 'test', 'claude', 's', ?, 'bastion', 'bastion', 'bastion', '/srv/app', 'safe', 'completed', 1, -1, ?)`).run(id, workspaceId, prompt, new Date().toISOString());
};

beforeEach(async () => {
  index = new FakeSessionIndex([
    indexRow({ session_key: 'k1', session_id: 'pool', title: 'Claude a758cca7', preview: 'el pool se queda sin conexiones de madrugada' }),
    indexRow({ session_key: 'k2', session_id: 'iban', title: '<environment_context>', preview: 'valida el IBAN antes de enviar el alta' }),
    indexRow({ session_key: 'k3', session_id: 'mia', title: 'x', preview: 'renueva el certificado del borde' }),
  ]);
  services = buildServices({
    db: openDatabase({ path: ':memory:' }), index: index as never,
    config: { hosts: ['bastion', 'serverB'], bastionHost: 'bastion', aiHost: 'bastion', aiGatherMs: 30, aiModels: { claude: 'haiku', codex: '', opencode: '' }, sshCommand: fakeSshPath(), knownHostsFile: '', spoolRoot: join(root, 'spool'), attachmentRoot: join(root, 'adjuntos'), titleApiKey: '' },
  });
  app = buildApp({ services, trustAllIdentities: true });
  await app.ready();
});
afterEach(async () => { await app.close(); services.close(); });
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('con quién se habla', () => {
  it('dice qué hay instalado y recuerda la preferencia', async () => {
    const { body } = await call<AiState>('GET', '/api/ai');
    expect(body).toMatchObject({ host: 'bastion', settings: { engine: 'auto', autoNames: false } });
    expect(body.engines.map((engine) => [engine.id, engine.available])).toEqual([['claude', true], ['codex', true], ['opencode', true]]);
    await call('PUT', '/api/ai/settings', { engine: 'codex', autoNames: true });
    expect((await call<AiState>('GET', '/api/ai')).body.settings).toEqual({ engine: 'codex', autoNames: true });
    expect((await call('PUT', '/api/ai/settings', { engine: 'gemini' })).status).toBe(400);
  });

  it('en automático empieza por la que tiene más cuota, y OpenCode sólo entra si se elige', async () => {
    const limits = (remaining: number) => JSON.stringify([{ label: 'week', usedPercent: 100 - remaining, remainingPercent: remaining, windowMinutes: null, resetsAt: null, resetDescription: null }]);
    for (const [provider, remaining] of [['claude', 20], ['codex', 80]] as const) {
      services.db.prepare('INSERT INTO usage_snapshots (provider, execution_host, account_json, limits_json, fetched_at) VALUES (?, ?, NULL, ?, ?)').run(provider, 'bastion', limits(remaining), new Date().toISOString());
    }
    expect(await services.ai.order('auto')).toEqual(['codex', 'claude']);
    expect(await services.ai.order('claude')).toEqual(['claude']);
    expect(await services.ai.order('opencode')).toEqual(['opencode']);
  });
});

describe('poner nombres', () => {
  it.each(['claude', 'codex', 'opencode'] as const)('%s nombra sesiones y trabajos, y no deja ninguno nuevo', async (engine) => {
    const workspaceId = await open('iban', 'valida el iban…');
    pastRun(workspaceId, `r-${engine}`, 'arregla el botón de guardar del formulario');
    const before = { runs: services.runs.listRecent().length, workspaces: services.workspaceRepository.all().length };

    const job = await settled('/api/ai/names', { engine, sessions: [ref('pool'), ref('iban')], runs: [`r-${engine}`] });
    expect(job).toMatchObject({ status: 'completed', engine, done: 3, total: 3, names: { kept: 0, skipped: 0 } });
    expect(await session('pool')).toMatchObject({ title: 'Asunto de el pool se queda sin', namedBy: 'ai', workspaceId: null });
    expect(await session('iban')).toMatchObject({ workspaceTitle: 'Asunto de valida el IBAN antes de', namedBy: 'ai' });
    expect((await call<{ run: Run }>('GET', `/api/runs/r-${engine}`)).body.run.title).toBe('Asunto de arregla el botón de guardar');

    expect({ runs: services.runs.listRecent().length, workspaces: services.workspaceRepository.all().length }).toEqual(before);
    const kept = join(root, 'fake-ssh/bastion/home/.opencode-falso');
    expect(existsSync(kept) ? readdirSync(kept) : []).toEqual([]);
  });

  it('el nombre que escribió una persona no se toca', async () => {
    const id = await open('mia', 'x');
    await call('PUT', `/api/workspaces/${id}/title`, { title: 'Certificados' });
    const job = await settled('/api/ai/names', { engine: 'claude', sessions: [ref('mia'), ref('pool')] });
    expect(job.names).toMatchObject({ kept: 1, changes: [{ key: 'bastion|claude|pool' }] });
    expect(await session('mia')).toMatchObject({ workspaceTitle: 'Certificados', namedBy: 'user' });
  });

  it('se deshace, salvo lo que alguien haya cambiado después', async () => {
    const id = await open('iban', 'valida el iban…');
    pastRun(id, 'r1', 'sube la versión');
    const job = await settled('/api/ai/names', { engine: 'claude', sessions: [ref('pool'), ref('iban')], runs: ['r1'] });
    await call('PUT', `/api/workspaces/${id}/title`, { title: 'Alta con IBAN' });
    const undone = (await call<{ job: AiJob }>('POST', `/api/ai/jobs/${job.id}/undo`)).body.job;
    expect(undone.names?.undone).toBe(true);
    expect((await session('pool')).namedBy).toBeUndefined();
    expect((await session('iban')).workspaceTitle).toBe('Alta con IBAN');
    expect(services.runs.find('r1')?.title).toBeNull();
  });

  it('volver a abrir la sesión desde la lista no le quita el nombre', async () => {
    await settled('/api/ai/names', { engine: 'claude', sessions: [ref('pool')] });
    const { title } = await session('pool');
    await open('pool', title!);
    await open('pool', 'Claude a758cca7');
    expect((await session('pool')).title).toBe('Asunto de el pool se queda sin');
  });

  it('rechaza lo vacío y lo desmedido', async () => {
    expect((await call('POST', '/api/ai/names', { sessions: [], runs: [] })).status).toBe(400);
    expect((await call('POST', '/api/ai/names', { runs: Array.from({ length: 301 }, (_, n) => `r${n}`) })).status).toBe(400);
  });

  it('con los nombres automáticos puestos, un trabajo que termina se nombra solo', async () => {
    const id = await open('pool', 'Claude a758cca7');
    pastRun(id, 'r-auto', 'mueve el backup a otra máquina');
    services.naming.afterRun(services.runs.find('r-auto')!);
    expect(services.runs.find('r-auto')?.title).toBeNull();
    services.ai.saveSettings({ autoNames: true });
    services.naming.afterRun(services.runs.find('r-auto')!);
    await waitFor(async () => services.runs.find('r-auto')?.title, (title) => title === 'Asunto de mueve el backup a otra', { what: 'el nombre automático', timeoutMs: 20_000 });
    expect(await session('pool')).toMatchObject({ namedBy: 'ai' });
  });
});

describe('buscar describiendo', () => {
  it('devuelve las sesiones que encajan, con el porqué', async () => {
    const job = await settled('/api/ai/search', { engine: 'codex', query: 'aquello de las conexiones que se agotaban', scope: 'sessions' });
    expect(job).toMatchObject({ status: 'completed', total: 3 });
    expect(job.matches?.map((match) => [match.session?.ref.sessionId, match.why])).toEqual([['pool', 'Menciona conexiones']]);
  });

  it('y los trabajos', async () => {
    const id = await open('pool', 'x');
    pastRun(id, 'r1', 'arregla el botón de guardar');
    pastRun(id, 'r2', 'sube la versión de node');
    const job = await settled('/api/ai/search', { query: 'lo del botón', scope: 'runs' });
    expect(job.matches?.map((match) => match.run?.id)).toEqual(['r1']);
  });

  it('sin coincidencias devuelve una lista vacía, y sin descripción no pregunta', async () => {
    expect((await settled('/api/ai/search', { query: 'zapatos', scope: 'sessions' })).matches).toEqual([]);
    expect((await call('POST', '/api/ai/search', { query: '  ', scope: 'sessions' })).status).toBe(400);
    expect((await call('POST', '/api/ai/search', { query: 'algo', scope: 'todo' })).status).toBe(400);
  });
});

describe('ordenar un mensaje', () => {
  it('devuelve el texto y nada más', async () => {
    expect(await settled('/api/ai/polish', { engine: 'claude', text: 'eh  mira   arregla esto' })).toMatchObject({ status: 'completed', text: 'Ordenado: eh mira arregla esto' });
    expect((await call('POST', '/api/ai/polish', { text: ' ' })).status).toBe(400);
  });

  it('si una IA no puede, en automático prueba las demás; elegida a mano, lo dice', async () => {
    const chosen = await settled('/api/ai/polish', { engine: 'claude', text: '@@sin-cuota' });
    expect(chosen).toMatchObject({ status: 'failed', engine: 'claude', error: 'Claude: Usage limit reached' });
    expect((await services.ai.order('auto'))[0]).not.toBe('claude');
    expect(await settled('/api/ai/polish', { engine: 'auto', text: '@@sin-cuota' })).toMatchObject({ status: 'failed', engine: 'claude' });
    const kept = join(root, 'fake-ssh/bastion/home/.opencode-falso');
    expect(existsSync(kept) ? readdirSync(kept) : []).toEqual([]);
  });

  it('una tarea es de quien la pidió', async () => {
    const { body } = await call<{ id: string }>('POST', '/api/ai/polish', { text: 'hola' });
    expect(() => services.ai.job(body.id, 'otra-persona')).toThrow('ya no está disponible');
    expect((await call('GET', '/api/ai/jobs/no-existe')).status).toBe(404);
  });
});

describe('el modo efímero', () => {
  /** Todo lo que hay escrito en la base, tabla por tabla. */
  const everything = (): string => (services.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>)
    .map(({ name }) => { try { return JSON.stringify(services.db.prepare(`SELECT * FROM "${name}"`).all()); } catch { return ''; } }).join('\n');
  const onDisk = (dir: string): string => (existsSync(dir) ? readdirSync(dir, { recursive: true, withFileTypes: true }) : [])
    .filter((entry) => entry.isFile()).map((entry) => `${entry.name}\n${readFileSync(join(entry.parentPath, entry.name), 'utf8')}`).join('\n');

  it.each(['claude', 'codex', 'opencode'] as const)('%s contesta y no queda ni una palabra en ninguna parte', async (engine) => {
    const secret = `ornitorrinco-${engine}`;
    const { body: { id } } = await call<{ id: string }>('POST', '/api/ai/quick', { engine, messages: [{ role: 'user', text: 'hola' }, { role: 'assistant', text: 'dime' }, { role: 'user', text: `qué es un ${secret}` }], timeZone: 'Europe/Madrid' });
    const job = await waitFor(async () => (await call<{ job: AiJob }>('GET', `/api/ai/jobs/${id}`)).body.job, (one) => one.status !== 'running', { what: 'la respuesta', timeoutMs: 20_000 });
    expect(job.error).toBeUndefined();
    expect(job).toMatchObject({ status: 'completed', engine, kind: 'quick' });
    expect(job.text).toContain(secret);

    expect((await app.inject({ method: 'DELETE', url: `/api/ai/jobs/${id}` })).statusCode).toBe(204);
    expect((await call('GET', `/api/ai/jobs/${id}`)).status).toBe(404);
    expect(everything()).not.toContain(secret);
    expect(onDisk(root)).not.toContain(secret);
    expect(services.runs.listRecent()).toEqual([]);
    expect(services.workspaceRepository.all()).toEqual([]);
    expect(readdirSync('/dev/shm').filter((name) => name.startsWith('jarvis-quick'))).toEqual([]);
  });

  it('cuenta por qué no pudo, y rechaza lo que no es una pregunta', async () => {
    expect(await settled('/api/ai/quick', { engine: 'claude', messages: [{ role: 'user', text: '@@sin-cuota' }] })).toMatchObject({ status: 'failed', error: 'Claude: Usage limit reached' });
    expect((await call('POST', '/api/ai/quick', { messages: [] })).status).toBe(400);
  });
});
