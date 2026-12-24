/**
 * MEDIA-01 de punta a punta: un agente pide ver un vídeo y recibe una carpeta.
 *
 * Todo es de verdad menos quien ve: el trabajo corre en su tmux, la herramienta habla MCP, el core
 * lleva el fichero y el programa que se ejecuta es `jarvis-media` entero, con un Codex y un ffmpeg
 * falsos debajo.
 */
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { FakeSessionIndex, fakeSshPath, indexRow, waitFor } from '@jarvis/testkit';
import { defaultSshConfig, sshExec } from '@jarvis/agent-adapters';
import { mediaIdIn, type Attachment, type MediaView, type Run, type RunEvent } from '@jarvis/contracts';
import { buildApp } from '../../apps/core/src/app.js';
import { openDatabase } from '../../apps/core/src/platform/db.js';
import { buildServices, type CoreServices } from '../../apps/core/src/services.js';

const root = mkdtempSync(join(tmpdir(), 'jarvis-medios-'));
process.env['JARVIS_FAKE_SSH_ROOT'] = join(root, 'fake-ssh');
const clip = join(root, 'reunion.mp4');
writeFileSync(clip, 'un vídeo');
writeFileSync(join(root, 'notas.mp4'), 'esto no es un medio');

let services: CoreServices;
let app: FastifyInstance;

async function boot(config: Record<string, unknown> = {}): Promise<void> {
  services = buildServices({
    db: openDatabase({ path: join(root, 'core.db') }), index: new FakeSessionIndex([indexRow()]) as never,
    config: {
      database: join(root, 'core.db'), hosts: ['bastion', 'studio'], bastionHost: 'bastion', aiHost: 'bastion', sshCommand: fakeSshPath(), knownHostsFile: '',
      spoolRoot: join(root, 'spool'), attachmentRoot: join(root, 'attachments'), pollIntervalMs: 150, interruptGraceMs: 800, ...config,
    },
  });
  app = buildApp({ services, trustAllIdentities: true });
  await app.ready();
  await services.supervisor.start();
}
async function shutdown(): Promise<void> {
  services.supervisor.stop();
  await app.close();
  services.close();
}
afterEach(shutdown);
afterAll(async () => {
  await sshExec({ host: 'bastion', command: 'tmux kill-server 2>/dev/null || true', config: defaultSshConfig({ sshCommand: fakeSshPath(), hosts: ['bastion'], knownHostsFile: '' }) }).catch(() => undefined);
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

let sessions = 0;
async function start(prompt: string, extra: Record<string, unknown> = {}, host = 'bastion'): Promise<Run> {
  sessions += 1;
  const opened = await app.inject({ method: 'POST', url: '/api/workspaces', payload: { ref: { host, provider: 'claude', sessionId: `sid-m${sessions}` }, cwd: null } });
  const workspaceId = (opened.json() as { workspace: { id: string } }).workspace.id;
  const created = await app.inject({ method: 'POST', url: '/api/runs', payload: { workspaceId, prompt, ...extra } });
  expect(created.statusCode).toBe(202);
  return (created.json() as { run: Run }).run;
}
const finished = (id: string): Promise<Run> => waitFor(async () => services.runs.require(id), (run) => ['completed', 'failed', 'cancelled'].includes(run.status), { what: 'el trabajo', timeoutMs: 40_000 });
const toolOutput = (id: string): string => services.runs.events(id, -1)
  .flatMap((event: RunEvent) => { const tool = (event.payload as { tool?: { id?: string; output?: string } }).tool; return tool?.id?.startsWith('tu_medio') && tool.output ? [tool.output] : []; }).join('');
const seen = async (id: string): Promise<MediaView> => (await app.inject({ method: 'GET', url: `/api/media/${id}` })).json<{ media: MediaView }>().media;
const firstJob = (runId: string): Promise<{ id: string; status: string } | undefined> => waitFor(
  async () => services.db.prepare('SELECT id, status FROM media_jobs WHERE run_id = ?').get(runId) as { id: string; status: string } | undefined, Boolean, { what: 'la petición', timeoutMs: 20_000 });
const leftovers = (host: string): string[] => { const dir = join(root, 'fake-ssh', host, 'home/.cache/jarvis/media'); return existsSync(dir) ? readdirSync(dir) : []; };

describe('ver un vídeo por encargo', () => {
  it('el agente recibe el informe y la carpeta, y la web puede enseñarlos', async () => {
    await boot();
    const run = await start(`@@medio ${clip} qué se decidió`);
    expect((await finished(run.id)).status).toBe('completed');
    const told = toolOutput(run.id);
    expect(told).toContain('el pedido sale el martes');
    expect(told).toContain('transcripcion.md');
    const id = mediaIdIn(told)!;
    const view = await seen(id);
    expect(view).toMatchObject({ runId: run.id, name: 'reunion.mp4', wanted: 'qué se decidió', status: 'completed', seconds: 12, model: 'gpt-6.3-astra', transcript: true, error: null });
    expect(view.frames).toEqual([{ file: 'fotogramas/00-02-rotulo-azul.jpg', at: 2, what: 'Un rótulo azul que dice «Pedidos»' }]);
    expect(view.report).toContain('](fotogramas/00-02-rotulo-azul.jpg)');
    expect(view.report).not.toMatch(/^# /);

    const folder = join(root, 'spool', run.id, 'media', id);
    expect(readdirSync(folder).sort()).toEqual(['datos.json', 'fotogramas', 'informe.md', 'transcripcion.md']);
    expect(readFileSync(join(folder, 'transcripcion.md'), 'utf8')).toContain('**00:04** El pedido sale el martes.');

    const frame = await app.inject({ method: 'GET', url: `/api/media/${id}/files/${view.frames[0]!.file}` });
    expect([frame.statusCode, frame.headers['content-type'], frame.rawPayload.subarray(0, 2).toString('hex')]).toEqual([200, 'image/jpeg', 'ffd8']);
    for (const wrong of ['fotogramas/otro.jpg', '..%2F..%2Fmeta.json', '../../meta.json']) {
      expect((await app.inject({ method: 'GET', url: `/api/media/${id}/files/${wrong}` })).statusCode).toBe(404);
    }
    rmSync(folder, { recursive: true });
    expect((await app.inject({ method: 'GET', url: `/api/media/${id}/files/informe.md` })).statusCode).toBe(404);
    await waitFor(async () => leftovers('bastion'), (left) => left.length === 0, { what: 'que se limpie', timeoutMs: 5000 });
  });

  it('desde otra máquina, el fichero va hasta quien lo ve y la carpeta vuelve', async () => {
    await boot({ aiHost: 'studio' });
    const run = await start(`@@medio ${clip}`);
    await finished(run.id);
    const id = mediaIdIn(toolOutput(run.id))!;
    expect((await seen(id)).status).toBe('completed');
    expect(existsSync(join(root, 'spool', run.id, 'media', id, 'fotogramas/00-02-rotulo-azul.jpg'))).toBe(true);
    await waitFor(async () => leftovers('studio'), (left) => left.length === 0, { what: 'que se limpie', timeoutMs: 5000 });
  });

  it('si el agente trabaja sobre otra máquina, el fichero se busca allí', async () => {
    await boot();
    const home = join(root, 'fake-ssh/studio/home');
    mkdirSync(home, { recursive: true });
    copyFileSync(clip, join(home, 'allí mismo.mp4'));
    const [there, here, nowhere] = await Promise.all([start('@@usa ver_medio {"ruta":"~/allí mismo.mp4","que":"qué se dice"}', {}, 'studio'), start(`@@medio ${clip}`, {}, 'studio'), start('@@medio nada.mp4', {}, 'studio')]);
    expect([there.executionHost, there.workHost, there.strategy]).toEqual(['bastion', 'studio', 'A']);
    await Promise.all([there, here, nowhere].map((run) => finished(run.id)));
    const id = mediaIdIn(toolOutput(there.id))!;
    expect(await seen(id)).toMatchObject({ name: 'allí mismo.mp4', status: 'completed' });
    expect(existsSync(join(root, 'spool', there.id, 'media', id, 'informe.md'))).toBe(true);
    expect((await seen(mediaIdIn(toolOutput(here.id))!)).status).toBe('completed');
    expect(toolOutput(nowhere.id)).toContain('busqué en studio y en bastion');
  });

  it('un adjunto se ve con su nombre, y marcarlo en el mensaje se lo dice al agente', async () => {
    await boot();
    const opened = await app.inject({ method: 'POST', url: '/api/workspaces', payload: { ref: { host: 'bastion', provider: 'claude', sessionId: 'sid-adj' }, cwd: null } });
    const workspaceId = (opened.json() as { workspace: { id: string } }).workspace.id;
    const body = Buffer.alloc(21 * 1024 * 1024, 'v');
    const upload = (name: string, type: string) => app.inject({ method: 'POST', url: `/api/attachments?workspaceId=${workspaceId}&name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`, headers: { 'content-type': 'application/octet-stream', 'content-length': String(body.length) }, payload: body });
    expect((await upload('volcado.sql', 'text/plain')).statusCode).toBe(413);
    const staged = await upload('Reunión del lunes.mov', '');
    expect(staged.statusCode).toBe(201);
    const { attachment } = staged.json() as { attachment: Attachment };
    const created = await app.inject({ method: 'POST', url: '/api/runs', payload: { workspaceId, prompt: '@@medio adjunto', media: true, attachmentIds: [attachment.id] } });
    const run = (created.json() as { run: Run }).run;
    await finished(run.id);
    expect((await seen(mediaIdIn(toolOutput(run.id))!)).name).toBe('Reunión del lunes.mov');
    const spool = join(root, 'spool', run.id);
    const asked = JSON.parse(readFileSync(join(spool, 'request.json'), 'utf8')) as { prompt: string };
    expect(asked.prompt).toContain('la persona ha pedido que veas o escuches');
    expect(services.runs.promptOf(run.id)).toBe('@@medio adjunto');
  });

  it('lo que falla se le cuenta al agente, y el trabajo sigue', async () => {
    await boot();
    const [noQuota, noMedia] = await Promise.all([start(`@@medio ${clip} @@sin-cuota`), start(`@@medio ${join(root, 'notas.mp4')}`)]);
    expect((await finished(noQuota.id)).status).toBe('completed');
    expect(toolOutput(noQuota.id)).toContain('Usage limit reached');
    await finished(noMedia.id);
    expect(toolOutput(noMedia.id)).toContain('No parece un vídeo ni un audio');
    expect(services.db.prepare('SELECT status FROM media_jobs WHERE run_id = ?').get(noQuota.id)).toEqual({ status: 'failed' });
  });

  it('un reinicio del core a mitad no pierde la petición', async () => {
    await boot();
    const run = await start(`@@medio ${clip} @@lento`);
    const job = await firstJob(run.id);
    await shutdown();
    await boot();
    expect((await finished(run.id)).status).toBe('completed');
    expect((await seen(job!.id)).status).toBe('completed');
    expect(toolOutput(run.id)).toContain('el pedido sale el martes');
  });

  it('parar el trabajo para también lo que se estaba viendo', async () => {
    await boot();
    const run = await start(`@@medio ${clip} @@lento`);
    const job = await firstJob(run.id);
    await app.inject({ method: 'POST', url: `/api/runs/${run.id}/cancel` });
    expect((await finished(run.id)).status).toBe('cancelled');
    expect((await seen(job!.id)).status).toBe('cancelled');
    await waitFor(async () => leftovers('bastion'), (left) => left.length === 0, { what: 'que se limpie', timeoutMs: 8000 });
  });

  it('sin nadie que pueda verlo, se dice al pedirlo; y si se pidió con el botón, desde el principio', async () => {
    mkdirSync(join(root, 'fake-ssh'), { recursive: true });
    await boot({ aiHost: 'deadhost', hosts: ['bastion', 'deadhost'] });
    const [plain, asked] = await Promise.all([start(`@@medio ${clip}`), start('mira el vídeo', { media: true })]);
    await Promise.all([finished(plain.id), finished(asked.id)]);
    expect(toolOutput(plain.id)).toContain('no hay quien vea vídeos');
    const prompt = (id: string): string => (JSON.parse(readFileSync(join(root, 'spool', id, 'request.json'), 'utf8')) as { prompt: string }).prompt;
    expect(prompt(plain.id)).toBe(`@@medio ${clip}`);
    expect(prompt(asked.id)).toContain('no está disponible');
  });
});
