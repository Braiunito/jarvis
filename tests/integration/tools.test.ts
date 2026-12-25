/**
 * TOOLS-01 de punta a punta: un agente usa las herramientas de Jarvis desde su trabajo.
 *
 * El trabajo corre en su tmux y habla MCP de verdad; el WhatsApp es de mentira y con gente que no existe.
 */
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeSessionIndex, fakeSshPath, indexRow, startFakeWhatsapp, waitFor, type FakeWhatsapp } from '@jarvis/testkit';
import { defaultSshConfig, sshExec } from '@jarvis/agent-adapters';
import { PRIVATE_NOTE, type Alert, type Run, type RunEvent, type WhatsappAccount } from '@jarvis/contracts';
import { buildApp } from '../../apps/core/src/app.js';
import { openDatabase } from '../../apps/core/src/platform/db.js';
import { buildServices, type CoreServices } from '../../apps/core/src/services.js';
import { buildGate } from '../../apps/core/src/whatsapp/gate.js';

const root = mkdtempSync(join(tmpdir(), 'jarvis-herramientas-'));
process.env['JARVIS_FAKE_SSH_ROOT'] = join(root, 'fake-ssh');
const MARTA = '5490000000001@s.whatsapp.net';
const OBRA = '120363000000000001@g.us';

let services: CoreServices;
let app: FastifyInstance;
let fake: FakeWhatsapp;
let gate: Server;

async function boot(): Promise<void> {
  services = buildServices({
    db: openDatabase({ path: join(root, 'core.db') }), index: new FakeSessionIndex([indexRow()]) as never,
    config: {
      database: join(root, 'core.db'), hosts: ['bastion'], bastionHost: 'bastion', aiHost: 'bastion', sshCommand: fakeSshPath(), knownHostsFile: '',
      spoolRoot: join(root, 'spool'), filesRoot: join(root, 'files'), attachmentRoot: join(root, 'attachments'), pollIntervalMs: 100, interruptGraceMs: 800, whatsappUrl: `http://127.0.0.1:${(gate.address() as AddressInfo).port}`,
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
beforeEach(async () => {
  fake = await startFakeWhatsapp();
  gate = buildGate({ engineUrl: fake.url, password: 'fake' });
  await new Promise<void>((resolve) => { gate.listen(0, '127.0.0.1', resolve); });
  await boot();
});
afterEach(async () => { await shutdown(); gate.close(); gate.closeAllConnections(); await fake.close(); });
afterAll(async () => {
  await sshExec({ host: 'bastion', command: 'tmux kill-server 2>/dev/null || true', config: defaultSshConfig({ sshCommand: fakeSshPath(), hosts: ['bastion'], knownHostsFile: '' }) }).catch(() => undefined);
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 150 });
});

let sessions = 0;
async function workspace(title?: string): Promise<string> {
  sessions += 1;
  const opened = await app.inject({ method: 'POST', url: '/api/workspaces', payload: { ref: { host: 'bastion', provider: 'claude', sessionId: `sid-t${sessions}-${Date.now()}` }, cwd: null } });
  const { id } = (opened.json() as { workspace: { id: string } }).workspace;
  if (title) services.db.prepare('UPDATE workspaces SET title = ? WHERE id = ?').run(title, id);
  return id;
}
async function start(prompt: string, extra: Record<string, unknown> = {}, workspaceId?: string): Promise<Run> {
  const created = await app.inject({ method: 'POST', url: '/api/runs', payload: { workspaceId: workspaceId ?? await workspace(), prompt, permissionProfile: 'auto', ...extra } });
  expect(created.statusCode, created.body).toBe(202);
  return (created.json() as { run: Run }).run;
}
const finished = (id: string): Promise<Run> => waitFor(async () => services.runs.require(id), (run) => ['completed', 'failed', 'cancelled'].includes(run.status), { what: 'el trabajo', timeoutMs: 40_000 });
/** Lo que contestaron las herramientas, según lo que Jarvis guardó del trabajo. */
const outputs = (id: string): string[] => services.runs.events(id, -1).flatMap((event: RunEvent) => {
  const tool = (event.payload as { tool?: { id?: string; output?: string } }).tool;
  if (!/^tu_(?:medio|whatsapp|sala|avisar|encargar|entregar)/.test(tool?.id ?? '') || typeof tool?.output !== 'string') return [];
  try { return [(JSON.parse(tool.output) as Array<{ text: string }>)[0]!.text]; } catch { return [tool.output]; }
});
/** Lo que vio el agente de verdad, que sólo está en su máquina. */
const spooled = (id: string): string[] => readFileSync(join(root, 'spool', id, 'events.ndjson'), 'utf8').trim().split('\n').flatMap((line) => {
  const record = JSON.parse(line) as { type: string; message?: { content?: Array<{ type: string; content?: Array<{ text: string }> }> } };
  return record.type === 'user' && Array.isArray(record.message?.content) ? record.message.content.flatMap((part) => (part.type === 'tool_result' ? [part.content?.[0]?.text ?? ''] : [])) : [];
});
const promptOf = (id: string): string => (JSON.parse(readFileSync(join(root, 'spool', id, 'request.json'), 'utf8')) as { prompt: string }).prompt;
const everything = (): string => JSON.stringify([...services.db.prepare('SELECT payload_json FROM run_events').all(), ...services.db.prepare('SELECT * FROM audit_events').all(), ...services.db.prepare('SELECT * FROM tool_calls').all()]);

async function link(): Promise<string> {
  const { account } = (await app.inject({ method: 'POST', url: '/api/whatsapp/accounts', payload: { name: 'Personal' } })).json<{ account: WhatsappAccount }>();
  await app.inject({ method: 'POST', url: `/api/whatsapp/accounts/${account.id}/link`, payload: {} });
  fake.scan(account.id);
  return account.id;
}
const grants = (): unknown[] => services.db.prepare('SELECT * FROM whatsapp_grants').all();

describe('las instrucciones de Jarvis', () => {
  it('van una vez con las herramientas, y el mensaje llega tal como se escribió', async () => {
    const run = await start('hola');
    await finished(run.id);
    expect(promptOf(run.id)).toBe('hola');
    const catalog = JSON.parse(readFileSync(join(root, 'spool', run.id, 'tools.json'), 'utf8')) as { instructions: string; tools: Array<{ name: string }> };
    expect(catalog.instructions).toContain('jarvis-canvas');
    // Las CLI viejas cortan a los 2.048 caracteres.
    expect(catalog.instructions.length).toBeLessThan(2048);
    expect(catalog.tools.map((tool) => tool.name)).toEqual(['ver_medio', 'whatsapp_leer', 'whatsapp_fichero', 'sala_leer', 'sala_escribir', 'avisar', 'encargar', 'entregar']);
  });

  it('donde ese canal no existe, siguen yendo en el mensaje', () => {
    const run = { provider: 'opencode', strategy: 'B', permissionProfile: 'auto', workHost: 'bastion', executionHost: 'bastion', cwd: null, sessionId: 's', model: null, startsSession: false } as unknown as Run;
    expect(services.runs.buildAgent(run, 'hola', null, null, { toolsDir: '/x' }).command).toContain('jarvis_instrucciones');
    expect(services.runs.buildAgent({ ...run, provider: 'claude' }, 'hola', null, null, {}).command).toContain('jarvis-canvas');
  });
});

describe('WhatsApp para un agente', () => {
  /** La referencia de un chat, sacada de lo que el agente leyó en otro trabajo: no cambia. */
  const refIn = (text: string): string => /c\d{8}/.exec(text)![0];
  const refOf = async (name: string): Promise<string> => refIn(spooled((await finished((await start(`@@usa whatsapp_leer {"chat":"${name}"}`)).id)).id)[0]!);

  it('lee el chat que se le nombra sin que nadie señale nada, y no se guarda ni lo que dice ni cómo lo buscó', async () => {
    await link();
    const run = await start('@@usa whatsapp_leer {"chat":"MARTA"}\n@@usa whatsapp_leer {"chat":"obra falsa","cuantos":1}\n@@usa whatsapp_leer {"chat":"+549 0000000003"}\n@@usa whatsapp_leer {"chat":"ejemplo"}\n@@usa whatsapp_leer\n@@usa whatsapp_leer {"chat":"Zutano"}', { timeZone: 'America/Argentina/Buenos_Aires' });
    await finished(run.id);
    expect(promptOf(run.id)).not.toContain('jarvis_whatsapp');
    const [marta, obra, archived, several, recent, nobody] = spooled(run.id);
    expect(marta).toContain('Marta Ejemplo: Hola! Te paso el presupuesto del baño');
    expect(marta).toMatch(/las horas de America\/\S*Buenos_Aires/);
    expect(obra).toContain('Mensaje de obra número 130');
    expect(archived).toContain('De hace mucho');
    expect(several).toMatch(/Encajan varios[\s\S]*Marta Ejemplo \(persona\)[\s\S]*Archivo Ejemplo/);
    expect(several).not.toContain('Obra');
    expect(recent).toMatch(/Los más recientes[\s\S]*Marta Ejemplo[\s\S]*Obra calle Falsa \(grupo\)[\s\S]*Archivo Ejemplo/);
    expect(nobody).toContain('Ningún chat se llama así');
    const kept = JSON.stringify([...services.db.prepare("SELECT payload_json FROM run_events WHERE type = 'agent.tool'").all(), ...services.db.prepare('SELECT * FROM audit_events').all(), ...services.db.prepare('SELECT * FROM tool_calls').all()]);
    for (const secret of ['MARTA', 'Marta', 'obra falsa', 'Zutano', '0000000003', 'Te paso', MARTA]) expect(kept, secret).not.toContain(secret);
    expect(grants()).toEqual([]);
    expect(fake.requests.some((request) => /send|presence|react|\/read/i.test(request))).toBe(false);
  });

  it('quien no entró con su cuenta, o no tiene WhatsApp, no abre nada', async () => {
    await link();
    const workspaceId = await workspace();
    const as = async (username: string, signedIn: boolean): Promise<string> => {
      const { run } = await services.runs.create({ workspaceId, prompt: '@@usa whatsapp_leer {"chat":"Marta"}\n@@usa whatsapp_fichero {"fichero":"c12345678/A5"}' }, { userId: username, username, signedIn }, 'r');
      await finished(run.id);
      return outputs(run.id).join('\n');
    };
    expect(await as('test', false)).toMatch(/no puede abrir WhatsApp[\s\S]*no puede abrir WhatsApp/);
    expect(await as('otra', true)).toMatch(/no puede abrir WhatsApp/);
    expect(fake.requests.filter((request) => /messages|download/.test(request))).toEqual([]);
  });

  it('el chat señalado se abre sin nombrarlo, y ni Jarvis ni su registro guardan lo que decía', async () => {
    const account = await link();
    const ref = await refOf('Marta');
    fake.files.set('A5', Buffer.from('OggS una nota de voz'));
    const run = await start(`@@usa whatsapp_leer {}\n@@usa whatsapp_fichero {"fichero":"${ref}/A5"}\n@@usa whatsapp_leer {"chat":"c00000000"}`, { whatsapp: { account, chats: [MARTA], timeZone: 'America/Argentina/Buenos_Aires' } });
    expect(services.db.prepare('SELECT chats FROM whatsapp_grants WHERE run_id = ?').get(run.id)).toEqual({ chats: JSON.stringify([MARTA]) });
    await finished(run.id);
    const [read, file, other] = spooled(run.id);
    expect(promptOf(run.id)).toContain('la persona ha pedido que leas un chat de su WhatsApp');
    expect(promptOf(run.id)).not.toContain('Marta');
    expect(read).toContain('Marta Ejemplo: Hola! Te paso el presupuesto del baño');
    expect(read).toContain(`[audio; fichero ${ref}/A5]`);
    expect(read).toMatch(/Los mensajes 1 a 7 de 7.* No hay más\./);
    expect(read!.indexOf('Hola! Te paso')).toBeLessThan(read!.indexOf('Empezamos el lunes'));
    // El motor no supo decir qué era: se sabe por cómo empieza.
    expect(file).toContain('whatsapp.ogg (audio/ogg)');
    // Lo tuvo en su máquina mientras trabajaba, y no después.
    const path = /Está en (\/\S+\/whatsapp\.\w+)/.exec(file!)![1]!;
    expect(existsSync(path)).toBe(false);
    expect(existsSync(join(root, 'spool', run.id, 'media/privado'))).toBe(false);
    expect(other).toContain('no es de ningún chat');

    expect(outputs(run.id)[0]).toContain(PRIVATE_NOTE);
    const kept = everything().replaceAll('{\\"chat\\":\\"Marta\\"}', '');
    for (const secret of ['Te paso el presupuesto', 'Marta Ejemplo', '850.000', MARTA]) expect(kept, secret).not.toContain(secret);
    expect(grants()).toEqual([]);
    expect(fake.requests.some((request) => /send|presence|react|\/read/i.test(request))).toBe(false);
  });

  it('una nota de voz se escucha, y su transcripción tampoco se queda en Jarvis', async () => {
    await link();
    const ref = await refOf('Marta');
    fake.files.set('A5', Buffer.from('una nota de voz'));
    const run = await start(`@@usa whatsapp_fichero {"fichero":"${ref}/A5"}\n@@usa ver_medio {"ruta":"@anterior","que":"qué se dice"}`);
    await finished(run.id);
    expect(spooled(run.id)[1]).toContain('el pedido sale el martes');
    expect(spooled(run.id)[1]).toContain('Se borra al acabar este trabajo');
    expect(outputs(run.id)[1]).toContain(PRIVATE_NOTE);
    expect(everything()).not.toContain('el pedido sale el martes');
    expect(services.db.prepare('SELECT * FROM media_jobs').all()).toEqual([]);
    expect(existsSync(join(root, 'spool', run.id, 'media/privado'))).toBe(false);
  });

  it('si se señalan varios los enumera, y uno largo se lee por páginas', async () => {
    const account = await link();
    const run = await start('@@usa whatsapp_leer\n@@usa whatsapp_leer {"chat":"Obra calle Falsa","cuantos":50}\n@@usa whatsapp_leer {"chat":"Obra","saltar":50,"cuantos":500}\n@@usa whatsapp_leer {"chat":"Marta","desde":"2001-01-01","hasta":"2001-01-02"}\n@@usa whatsapp_leer {"chat":"Marta","desde":"ayer"}',
      { whatsapp: { account, chats: [MARTA, OBRA] } });
    await finished(run.id);
    const [list, first, rest, none, bad] = spooled(run.id);
    expect(list).toMatch(/Los que la persona ha señalado[\s\S]*Marta Ejemplo \(persona\)[\s\S]*Obra calle Falsa \(grupo\)/);
    expect(list).not.toContain('Archivo');
    expect(first).toContain('Los mensajes 1 a 50 de 130');
    expect(first).toContain('saltar: 50');
    expect(first).toContain('número 130');
    expect(first).not.toMatch(/número 80$/m);
    expect(rest).toContain('Los mensajes 51 a 130 de 130');
    expect(rest).toMatch(/número 1$/m);
    expect(none).toBe('No hay mensajes guardados en ese tramo.');
    expect(bad).toContain('No entiendo la fecha');
  });

  it('un trabajo baja muchos ficheros, y de uno en uno', async () => {
    await link();
    const ref = await refOf('Marta');
    const run = await finished((await start(Array.from({ length: 12 }, () => `@@usa whatsapp_fichero {"fichero":"${ref}/A2"}`).join('\n'))).id);
    expect(spooled(run.id).filter((text) => text.includes('whatsapp.pdf (application/pdf)'))).toHaveLength(12);
  });

  it('se señalan chats de una cuenta propia, y habiendo entrado', async () => {
    const account = await link();
    const workspaceId = await workspace();
    const create = (whatsapp: unknown, user = { userId: 'u', username: 'test', signedIn: true }): Promise<unknown> =>
      services.runs.create({ workspaceId, prompt: 'hola', whatsapp } as never, user, 'r');
    await expect(create({ account, chats: [MARTA] }, { userId: 'u', username: 'test', signedIn: false })).rejects.toMatchObject({ code: 'LOGIN_REQUIRED' });
    await expect(create({ account, chats: [MARTA] }, { userId: 'v', username: 'otra', signedIn: true })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(create({ account, chats: [] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(create({ account, chats: ['status@broadcast'] })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect([grants(), services.runs.listRecent(500).filter((run) => run.workspaceId === workspaceId)]).toEqual([[], []]);
  });

  it('un mensaje que entra en el turno en marcha trae su acceso con él, hasta que el turno acaba', async () => {
    const account = await link();
    const workspaceId = await workspace();
    const { run: live } = await services.runs.create({ workspaceId, prompt: '@@slow:25\n@@usa whatsapp_leer' }, { userId: 'u', username: 'test', signedIn: false }, 'r');
    await waitFor(async () => services.runs.require(live.id), (run) => run.status === 'running', { what: 'que arranque' });
    const extra = await start('mira el chat', { whatsapp: { account, chats: [MARTA] } }, workspaceId);
    expect((await app.inject({ method: 'POST', url: `/api/runs/${extra.id}/send-now`, payload: { mode: 'inject' } })).statusCode).toBe(202);
    await waitFor(async () => services.runs.require(extra.id), (run) => run.steeredIntoRunId === live.id, { what: 'que entre' });
    expect(grants()).toHaveLength(1);
    await finished(live.id);
    expect(spooled(live.id)[0]).toContain('Te paso el presupuesto');
    expect(grants()).toEqual([]);
  });
});

describe('entregar un fichero', () => {
  const give = (args: Record<string, unknown>): string => `@@usa entregar ${JSON.stringify(args)}`;

  it('se copia, y se baja con su nombre aunque el original cambie o desaparezca', async () => {
    const path = join(root, 'informe (v2).pdf');
    writeFileSync(path, '%PDF-1.4 de prueba');
    const run = await finished((await start([give({ ruta: path }), give({ ruta: path, nombre: '../Año nuevo.html' })].join('\n'))).id);
    rmSync(path);
    const [first, second] = outputs(run.id).map((text) => /\]\((\/api\/files\/\S+)\)/.exec(text)![1]!);
    expect(first).toMatch(/^\/api\/files\/[a-f0-9]{16}\/informe%20%28v2%29\.pdf$/);
    const got = await app.inject({ method: 'GET', url: first! });
    expect([got.statusCode, got.body, got.headers['content-type'], got.headers['content-disposition']]).toEqual([200, '%PDF-1.4 de prueba', 'application/pdf', expect.stringMatching(/^attachment; filename="informe \(v2\)\.pdf"/)]);
    // Una página nunca se sirve como página.
    const page = await app.inject({ method: 'GET', url: second! });
    expect([page.headers['content-type'], page.headers['x-content-type-options']]).toEqual(['application/octet-stream', 'nosniff']);
    expect(page.headers['content-disposition']).not.toContain('/');
    for (const wrong of ['/api/files/ffffffffffffffff/x', '/api/files/..%2F..%2Fcore.db/x', '/api/files/x/y']) expect((await app.inject({ method: 'GET', url: wrong })).statusCode).toBe(404);
  });

  it('lo que no está, una carpeta o algo de WhatsApp no se entrega', async () => {
    await link();
    fake.files.set('A5', Buffer.from('OggS una nota de voz'));
    const listed = await finished((await start('@@usa whatsapp_leer {"chat":"Marta"}')).id);
    const ref = /c\d{8}/.exec(spooled(listed.id)[0]!)![0];
    const run = await finished((await start([give({ ruta: '/no/existe.pdf' }), give({ ruta: root }), `@@usa whatsapp_fichero {"fichero":"${ref}/A5"}`, give({ ruta: '@anterior' })].join('\n'))).id);
    const said = outputs(run.id);
    expect(said[0]).toContain('No encuentro ese fichero');
    expect(said[1]).toContain('No encuentro ese fichero');
    expect(said.at(-1)).toContain('vino de WhatsApp y no se guarda');
  });
});

describe('la Sala para un agente', () => {
  const open = async (name: string): Promise<string> => {
    const { room } = (await app.inject({ method: 'POST', url: '/api/machine-room', payload: {} })).json<{ room: { id: string } }>();
    await app.inject({ method: 'PUT', url: `/api/machine-room/${room.id}/name`, payload: { name } });
    return room.id;
  };
  const say = async (room: string, body: string): Promise<void> => { expect((await app.inject({ method: 'POST', url: `/api/machine-room/${room}/messages`, payload: { body } })).statusCode).toBe(200); };
  type Detail = { members: Array<{ id: string; name: string; workspace_id: string | null; ack_version: number; attention: unknown[] }>; messages: Array<{ seq: number; sender: string; body: string; recipient: string | null; approval: string | null }>; receipts: Array<{ member_id: string; read_at: string | null }> };
  const detail = async (room: string): Promise<Detail> => (await app.inject({ method: 'GET', url: `/api/machine-room/${room}` })).json<Detail>();

  it('la encuentra, la lee y escribe con su nombre, sin credenciales ni voto', async () => {
    const room = await open('Migración de prueba');
    await say(room, 'La base se congela a las seis.');
    const workspaceId = await workspace('Arreglar el pool');
    const run = await start('@@usa sala_leer\n@@usa sala_leer {"sala":"migración"}\n@@usa sala_escribir {"sala":"Migración de prueba","mensaje":"Termino antes de las cinco."}\n@@usa sala_escribir {"sala":"Migración de prueba","mensaje":"¿Corto ya la réplica?","pedir_ok":true}', {}, workspaceId);
    await finished(run.id);
    const [list, read, sent, asked] = outputs(run.id);
    expect(list).toContain('- Migración de prueba');
    expect(read).toMatch(/la persona, .*:\n {4}La base se congela a las seis\./);
    expect(sent).toContain('como «Claude · Arreglar el pool»');
    expect(asked).toContain('La persona ha recibido un aviso para decidir');

    // Otro trabajo de la misma conversación es el mismo participante.
    await say(room, 'Perfecto.');
    const again = await start('@@usa sala_leer {"sala":"Migración de prueba","desde":1}', {}, workspaceId);
    await finished(again.id);
    expect(outputs(again.id)[0]).toContain('Perfecto.');
    const { members, messages, receipts } = await detail(room);
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ name: 'Claude · Arreglar el pool', workspace_id: workspaceId, ack_version: 0, attention: [] });
    expect(messages.map((message) => [message.sender === 'user' ? 'persona' : 'agente', message.body, message.recipient, message.approval])).toEqual([
      ['persona', 'La base se congela a las seis.', null, null], ['agente', 'Termino antes de las cinco.', null, null], ['agente', '¿Corto ya la réplica?', 'user', 'pending'], ['persona', 'Perfecto.', null, null]]);
    expect(receipts.every((receipt) => receipt.read_at !== null)).toBe(true);
  });

  it('se queda esperando a que alguien conteste, en vez de preguntar una y otra vez', async () => {
    const room = await open('Espera');
    await say(room, 'uno');
    const { messages: [first] } = await detail(room);
    const run = await start(`@@usa sala_leer {"sala":"Espera","desde":${first!.seq},"esperar":60}`);
    await waitFor(async () => services.db.prepare('SELECT status FROM tool_calls WHERE run_id = ?').get(run.id), Boolean, { what: 'la llamada', timeoutMs: 15_000 });
    await say(room, 'dos');
    await finished(run.id);
    expect(outputs(run.id)[0]).toContain('dos');
    expect(outputs(run.id)[0]).not.toContain('    uno');
  });

  it('en sólo lectura puede leerla, pero no escribir', async () => {
    const room = await open('Sólo mirar');
    const run = await start('@@usa sala_leer {"sala":"Sólo mirar"}\n@@usa sala_escribir {"sala":"Sólo mirar","mensaje":"hola"}', { permissionProfile: 'safe' });
    await finished(run.id);
    expect(outputs(run.id)[0]).toContain('# Sólo mirar');
    expect(outputs(run.id)[1]).toContain('read-only');
    expect((await detail(room)).messages).toEqual([]);
  });
});

describe('avisar', () => {
  it('llega como alerta que abre la conversación, con tope por trabajo', async () => {
    const run = await start(Array.from({ length: 6 }, (_, index) => `@@usa avisar {"titulo":"Disco lleno ${index}","detalle":"Queda **1 GB**.","importancia":"alta"}`).join('\n'));
    await finished(run.id);
    expect(outputs(run.id)).toEqual([...Array.from({ length: 5 }, () => 'Avisado.'), expect.stringContaining('5 veces, que es el tope')]);
    const { alerts } = (await app.inject({ method: 'GET', url: '/api/alerts?limit=50' })).json<{ alerts: Alert[] }>();
    expect(alerts.find((alert) => alert.title === 'Disco lleno 0')).toMatchObject({ importance: 'high', link: `/w/${run.workspaceId}`, body: 'Queda **1 GB**.', origin: { kind: 'jarvis' } });
  });
});

describe('encargar a otro agente', () => {
  const ask = (args: Record<string, unknown>): string => `@@usa encargar ${JSON.stringify({ agente: 'codex', titulo: 'Repasar los tests', encargo: 'Pásalos y di cuáles fallan', ...args })}`;
  const team = (id: string): Run[] => services.runs.delegatedTo(id).map((one) => one.run);
  const payloads = (id: string): Array<Record<string, never>> => services.runs.events(id, -1).map((event) => event.payload as Record<string, never>);

  it('otra CLI lo hace con lo mínimo, su informe vuelve, y lo que hizo se ve en el trabajo que lo pidió', async () => {
    const id = await workspace('Los pedidos');
    const run = await finished((await start(`en qué quedó\n${ask({ encargo: '@@agentes Pásalos y di cuáles fallan' })}`, {}, id)).id);
    expect(run.status).toBe('completed');
    const [child] = team(run.id);
    expect(child).toMatchObject({ provider: 'codex', status: 'completed', permissionProfile: 'safe', delegatedBy: run.id, sessionId: 'thread-1', title: 'Repasar los tests' });
    expect(outputs(run.id)[0]).toMatch(/^Informe de Codex en .+ \(sólo mirar\):\n\nlisto: [\s\S]*di cuáles fallan$/);

    // Ni sesión guardada, ni herramientas de Jarvis, ni las instrucciones de quien escribe en el chat.
    const request = JSON.parse(readFileSync(join(root, 'spool', child!.id, 'request.json'), 'utf8')) as { argv: string[]; prompt: string; codex: { ephemeral: boolean; threadId: null; sandbox: string } };
    expect(request.codex).toMatchObject({ ephemeral: true, threadId: null, sandbox: 'read-only' });
    expect(request.argv).toEqual(['codex', 'app-server']);
    expect(request.prompt).toMatch(/^\[jarvis\] Este encargo te lo hace otro agente/);
    expect(request.prompt).not.toContain('jarvis_instrucciones');
    expect(existsSync(join(root, 'spool', child!.id, 'tools.json'))).toBe(false);

    // Sus pasos cuelgan de él en el registro de quien lo encargó, y los de sus agentes, de ellos.
    const seen = payloads(run.id) as unknown as Array<{ tool?: { id: string; name?: string; parent?: string }; payload?: Record<string, unknown> }>;
    expect(seen.find((one) => one.payload?.['subtype'] === 'task_started')?.payload).toMatchObject({ task_id: child!.id, title: 'Repasar los tests', agent: 'codex' });
    expect([...new Set(seen.filter((one) => one.tool?.name === 'shell' && one.tool.parent).map((one) => one.tool!.parent))]).toEqual([child!.id, `${child!.id}:call_tests`, `${child!.id}:call_indices`]);
    expect(seen.filter((one) => one.payload?.['subtype'] === 'task_notification').map((one) => [one.payload!['task_id'] ?? one.payload!['tool_use_id'], one.payload!['status']]))
      .toEqual([[`${child!.id}:call_tests`, 'completed'], [`${child!.id}:call_indices`, 'completed'], [child!.id, 'completed']]);
    // Y su respuesta no pasa por la del trabajo.
    expect(run.resultSummary).toContain('respuesta a:');

    // No es una vuelta de la conversación: ni en las listas, ni en las cuentas, ni avisa, ni la renombra.
    expect(services.runs.listByWorkspace(id).map((one) => one.id)).toEqual([run.id]);
    expect(services.runs.listRecent().map((one) => one.id)).not.toContain(child!.id);
    expect(services.metrics.snapshot({ hours: 24 }).runs.byProvider.map((one) => one.provider)).toEqual(['claude']);
    expect((services.db.prepare('SELECT session_id FROM workspaces WHERE id = ?').get(id) as { session_id: string }).session_id).toMatch(/^sid-t/);
    const again = await app.inject({ method: 'POST', url: `/api/runs/${child!.id}/retry`, payload: {} });
    expect(again.statusCode).toBe(409);
  });

  it('las tres CLI valen, varias a la vez y con tope; un fallo vuelve como fallo', async () => {
    const asks = [ask({ agente: 'claude', titulo: 'uno', encargo: '@@slow:3 uno' }), ask({ agente: 'codex', titulo: 'dos', encargo: '@@slow:3 dos' }), ask({ agente: 'opencode', titulo: 'tres', encargo: 'tres' }), ask({ agente: 'codex', titulo: 'cuatro', encargo: '@@fail' })];
    const run = await start(`@@juntas\n${asks.join('\n')}`);
    let most = 0;
    const done = await waitFor(async () => { most = Math.max(most, team(run.id).filter((one) => !one.finishedAt).length); return services.runs.require(run.id); }, (one) => Boolean(one.finishedAt), { what: 'el trabajo', timeoutMs: 40_000, intervalMs: 20 });
    expect(done.status).toBe('completed');
    expect(most).toBeGreaterThan(1);
    expect(most).toBeLessThanOrEqual(3);
    expect(team(run.id).map((one) => [one.provider, one.title, one.status]).sort()).toEqual([['claude', 'uno', 'completed'], ['codex', 'cuatro', 'failed'], ['codex', 'dos', 'completed'], ['opencode', 'tres', 'completed']]);
    const said = outputs(run.id).join('\n---\n');
    for (const text of ['Informe de Claude', 'Informe de Codex', 'Informe de OpenCode', 'Codex en', 'no lo consiguió', 'sandbox denied the write']) expect(said).toContain(text);
  });

  it('nunca puede más que quien lo lanza, ni él encarga a otros', async () => {
    const run = await finished((await start(ask({ agente: 'claude', permiso: 'todo', encargo: ask({}) }))).id);
    const [child] = team(run.id);
    expect(child!.permissionProfile).toBe('auto');
    expect(outputs(run.id)[0]).toContain('(puede editar, que es lo más que podías darle)');
    // Al encargado no se le dan herramientas: el intento de encargar no llega a Jarvis.
    expect(team(child!.id)).toEqual([]);

    // En sólo lectura también se puede encargar: el otro sólo mira.
    const plan = await finished((await start(ask({ agente: 'claude', permiso: 'editar' }), { permissionProfile: 'safe' })).id);
    expect(team(plan.id)[0]!.permissionProfile).toBe('safe');
  });

  it('parar el trabajo para a quien estaba trabajando para él', async () => {
    const run = await start(ask({ agente: 'claude', encargo: '@@hang' }));
    const [child] = await waitFor(async () => team(run.id), (all) => all[0]?.status === 'running', { what: 'el encargado', timeoutMs: 20_000 });
    await app.inject({ method: 'POST', url: `/api/runs/${run.id}/cancel`, payload: {} });
    expect((await finished(run.id)).status).toBe('cancelled');
    expect((await finished(child!.id)).status).toBe('cancelled');
  });

  it('un reinicio del core reencuentra al que ya estaba trabajando, en vez de lanzar otro', async () => {
    const run = await start(ask({ agente: 'claude', encargo: '@@slow:12 despacio' }));
    await waitFor(async () => team(run.id), (all) => all[0]?.status === 'running', { what: 'el encargado', timeoutMs: 20_000 });
    await shutdown();
    await boot();
    expect((await finished(run.id)).status).toBe('completed');
    expect(team(run.id)).toHaveLength(1);
    expect(outputs(run.id)[0]).toMatch(/^Informe de Claude/);
    expect(promptOf(team(run.id)[0]!.id)).toContain('@@slow:12 despacio');
  });

  it('lo leído en WhatsApp no sale de quien lo leyó', async () => {
    const account = await link();
    const id = await workspace();
    const both = await app.inject({ method: 'POST', url: '/api/runs', payload: { workspaceId: id, prompt: 'x', use: { agents: 'any' }, whatsapp: { account, chats: [MARTA] } } });
    expect(both.statusCode).toBe(400);
    // Poder leer no es haber leído: hasta entonces, encargar funciona.
    const before = await finished((await start(ask({}))).id);
    expect(team(before.id)).toHaveLength(1);
    const helper = team(before.id)[0]!.id;
    expect(services.db.prepare('SELECT * FROM whatsapp_grants WHERE run_id = ?').all(helper)).toEqual([]);
    const run = await finished((await start(`@@usa whatsapp_leer\n${ask({})}`, { whatsapp: { account, chats: [MARTA] } }, id)).id);
    expect(outputs(run.id)[1]).toContain('se han leído chats de WhatsApp');
    // Tampoco en el mensaje siguiente: lo que leyó sigue en la conversación.
    const next = await finished((await start(ask({}), {}, id)).id);
    expect(outputs(next.id)[0]).toContain('se han leído chats de WhatsApp');
    expect([...team(run.id), ...team(next.id)]).toEqual([]);
  });

  it('lo que no se entiende se contesta diciendo qué vale', async () => {
    const run = await finished((await start([ask({ agente: 'gemini' }), ask({ maquina: 'luna' }), ask({ carpeta: 'src' }), ask({ encargo: ' ' }), ask({ modelo: '--yolo' })].join('\n'))).id);
    const said = outputs(run.id);
    expect(said[0]).toContain('claude, codex, opencode');
    expect(said[1]).toContain('Las que hay:');
    expect(said[2]).toContain('ruta completa');
    expect(said[3]).toContain('Falta el encargo');
    expect(said[4]).toContain('modelo');
    expect(team(run.id)).toEqual([]);
  });
});

describe('usar sí o sí una herramienta', () => {
  it('va dicho en ese mensaje, se repite al reintentar y lo que no se conoce se ignora', async () => {
    const run = await finished((await start('hola', { use: { agents: 'codex', room: true, alert: true, otra: 'x' } })).id);
    const prompt = promptOf(run.id);
    expect(prompt).toContain('con agente «codex»');
    for (const tag of ['jarvis_agentes', 'jarvis_sala', 'jarvis_aviso']) expect(prompt).toContain(`<${tag}>`);
    // La persona no ve en su mensaje lo que se añadió.
    expect(services.runs.promptOf(run.id)).toBe('hola');
    const again = await app.inject({ method: 'POST', url: `/api/runs/${run.id}/retry`, payload: {} });
    expect(promptOf((await finished((again.json() as { run: Run }).run.id)).id)).toContain('jarvis_agentes');
    const plain = await finished((await start('hola', { use: { agents: 'gemini', room: 'sí' } })).id);
    expect(promptOf(plain.id)).toBe('hola');
  });
});

describe('un corte justo al contestar', () => {
  it('se vuelve a intentar: el agente no se queda esperando una respuesta que se perdió', async () => {
    const run = await start('@@slow:4\n@@usa sala_leer');
    const answers = join(root, 'spool', run.id, 'answers');
    await waitFor(async () => existsSync(answers), Boolean, { what: 'el spool', timeoutMs: 20_000 });
    chmodSync(answers, 0o500);
    const asked = () => services.db.prepare('SELECT status FROM tool_calls WHERE run_id = ?').get(run.id) as { status: string } | undefined;
    await waitFor(asked, Boolean, { what: 'la petición', timeoutMs: 20_000 });
    await new Promise((resolve) => { setTimeout(resolve, 400); });
    expect(asked()!.status).toBe('running');
    chmodSync(answers, 0o700);
    expect((await finished(run.id)).status).toBe('completed');
    expect(outputs(run.id)).toHaveLength(1);
    expect(asked()!.status).toBe('completed');
  });
});

describe('un reinicio del core a mitad', () => {
  it('no hace dos veces lo que ya estaba hecho', async () => {
    const run = await start('@@usa avisar {"titulo":"Una sola vez"}\n@@slow:15');
    await waitFor(async () => services.db.prepare("SELECT status FROM tool_calls WHERE run_id = ? AND status = 'completed'").get(run.id), Boolean, { what: 'el aviso', timeoutMs: 15_000 });
    await shutdown();
    await boot();
    expect((await finished(run.id)).status).toBe('completed');
    expect(services.db.prepare("SELECT revision, repeat_count FROM alerts WHERE title = 'Una sola vez'").all()).toEqual([{ revision: 1, repeat_count: 1 }]);
  });
});
