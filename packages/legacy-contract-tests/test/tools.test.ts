/**
 * Contrato TOOLS-01: cómo le pide algo a Jarvis un agente.
 *
 * El servidor se ejecuta de verdad y se le habla por MCP como lo hace cada CLI: lo que se rompe
 * aquí no da un error, da un agente que dice que no puede.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { buildPollCommand, buildPrepareCommand, codexAdapter, parsePollOutput, readsServerInstructions, RunnerError, spoolLayout, TOOL_RELAY_SCRIPT, toolLaunch, type ToolCatalog } from '@jarvis/agent-adapters';
import { hidePrivate, hidePrivateIn, jarvisTool, MEDIA_ID, PRIVATE_NOTE, privateBlock } from '@jarvis/contracts';

const root = mkdtempSync(join(tmpdir(), 'jarvis-media-'));
const servers: ChildProcessWithoutNullStreams[] = [];
afterEach(() => { for (const server of servers.splice(0)) server.kill('SIGKILL'); });
afterAll(() => { rmSync(root, { recursive: true, force: true }); });

const catalog: ToolCatalog = {
  instructions: 'Trabajas desde Jarvis; «ñ».',
  tools: [
    { name: 'mirar', title: 'Mirar', description: 'Mira un fichero', inputSchema: { type: 'object', properties: { ruta: { type: 'string' } } }, annotations: { readOnlyHint: true }, ficheros: ['ruta'] },
    { name: 'decir', title: 'Decir', description: 'Dice algo', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
  ],
};

let count = 0;
function serve() {
  count += 1;
  const spool = join(root, `r${count}`);
  mkdirSync(join(spool, 'answers'), { recursive: true });
  writeFileSync(join(spool, 'tools.py'), TOOL_RELAY_SCRIPT);
  writeFileSync(join(spool, 'tools.json'), JSON.stringify(catalog));
  const project = join(spool, 'proyecto');
  mkdirSync(project);
  writeFileSync(join(project, 'clip.mp4'), 'vídeo');
  const server = spawn('python3', [join(spool, 'tools.py'), spool], { cwd: project });
  servers.push(server);
  const waiting = new Map<number, (record: { result?: unknown; error?: unknown }) => void>();
  const notes: Array<{ method: string }> = [];
  createInterface({ input: server.stdout }).on('line', (line) => {
    const record = JSON.parse(line) as { id?: number; method: string; jsonrpc: string };
    expect(record.jsonrpc).toBe('2.0');
    if (record.id === undefined) notes.push(record); else waiting.get(record.id)?.(record as never);
  });
  let id = 0;
  const call = <T>(method: string, params: unknown = {}): Promise<T> => new Promise((resolve) => {
    id += 1;
    waiting.set(id, (record) => resolve((record.result ?? record.error) as T));
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  const asks = (): Array<Record<string, unknown>> => {
    try { return readFileSync(join(spool, 'asks.ndjson'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>); } catch { return []; }
  };
  const asked = async (n: number): Promise<Array<Record<string, unknown>>> => {
    for (let tries = 0; tries < 100 && asks().length < n; tries += 1) await new Promise((resolve) => { setTimeout(resolve, 50); });
    return asks();
  };
  return { spool, project, call, asks, asked };
}

interface Answer { content: Array<{ type: string; text: string }>; isError: boolean }
const reply = (spool: string, id: unknown, ok: boolean, texto: string): void => writeFileSync(join(spool, 'answers', `${String(id)}.json`), JSON.stringify({ ok, texto }));

describe('TOOLS-01: el servidor', () => {
  it('enseña el catálogo que le dejaron, con sus instrucciones y sin lo que es nuestro', async () => {
    const { call } = serve();
    expect(await call('initialize', { protocolVersion: '2024-11-05' })).toMatchObject({ protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'jarvis' }, instructions: catalog.instructions });
    const { tools } = await call<{ tools: Array<Record<string, unknown>> }>('tools/list');
    expect(tools.map((tool) => tool['name'])).toEqual(['mirar', 'decir']);
    expect(tools[0]).toMatchObject({ annotations: { readOnlyHint: true } });
    expect(tools[0]).not.toHaveProperty('ficheros');
    expect(await call('resources/list')).toMatchObject({ code: -32601 });
  });

  it('apunta la petición con el fichero resuelto y devuelve lo que el core deja, sin guardarlo', async () => {
    const { call, asked, spool, project } = serve();
    const args = { ruta: 'clip.mp4', que: 'qué se decidió; «$(id)»' };
    const answer = call<Answer>('tools/call', { name: 'mirar', arguments: args });
    const [ask] = await asked(1);
    expect(ask).toEqual({ id: expect.stringMatching(MEDIA_ID) as string, herramienta: 'mirar', args, ficheros: { ruta: { ruta: join(project, 'clip.mp4'), bytes: 6 } } });
    expect(statSync(join(spool, 'asks.ndjson')).mode & 0o777).toBe(0o600);
    reply(spool, ask!['id'], true, 'El martes.');
    expect(await answer).toEqual({ content: [{ type: 'text', text: 'El martes.' }], isError: false });
    expect(existsSync(join(spool, 'answers', `${String(ask!['id'])}.json`))).toBe(false);
  });

  it('dos a la vez no se mezclan, y mientras tanto sigue contestando', async () => {
    const { call, asked, spool } = serve();
    const both = ['uno', 'dos'].map((que) => call<Answer>('tools/call', { name: 'decir', arguments: { que } }));
    const asks = await asked(2) as Array<{ id: string; args: { que: string } }>;
    expect(await call('ping')).toEqual({});
    for (const ask of asks) reply(spool, ask.id, ask.args.que === 'uno', `para ${ask.args.que}`);
    const [one, two] = await Promise.all(both);
    expect([one!.content[0]!.text, one!.isError, two!.content[0]!.text, two!.isError]).toEqual(['para uno', false, 'para dos', true]);
  });

  it('de un fichero que no está aquí lo dice, porque puede estar en la máquina de trabajo', async () => {
    const { call, asked, project } = serve();
    void call('tools/call', { name: 'mirar', arguments: { ruta: '../nada.mp4' } });
    expect((await asked(1))[0]).toMatchObject({ ficheros: { ruta: { ruta: join(project, '../nada.mp4'), bytes: null } } });
  });

  it('lo que no existe o no cabe se contesta en el momento, sin molestar al core', async () => {
    const { call, asks } = serve();
    expect(await call<Answer>('tools/call', { name: 'borrar', arguments: {} })).toMatchObject({ isError: true, content: [{ text: 'No existe esa herramienta.' }] });
    expect(await call<Answer>('tools/call', { name: 'decir', arguments: { que: 'x'.repeat(50_000) } })).toMatchObject({ isError: true, content: [{ text: expect.stringContaining('demasiado largo') as string }] });
    expect(asks()).toEqual([]);
  });
});

describe('TOOLS-01: cómo se le da a cada CLI', () => {
  const dir = '/home/x/.local/state/jarvis/runs/r1';

  it('Claude: su configuración, sólo ese servidor aprobado y la carpeta legible', () => {
    const { argv, env, files, dirs } = toolLaunch('claude', dir, catalog);
    expect(argv).toEqual(['--mcp-config', `${dir}/mcp.json`, '--allowedTools', 'mcp__jarvis', '--add-dir', `${dir}/media`]);
    expect(JSON.parse(files['mcp.json']!)).toEqual({ mcpServers: { jarvis: { command: 'python3', args: [`${dir}/tools.py`, dir] } } });
    expect(JSON.parse(files['tools.json']!)).toEqual(catalog);
    expect({ env, dirs }).toEqual({ env: {}, dirs: ['media', 'answers'] });
  });

  it('Codex: por configuración, sin aprobación y con una hora de margen', () => {
    expect(toolLaunch('codex', dir, catalog).argv).toEqual(['-c',
      `mcp_servers.jarvis={command="python3",args=["${dir}/tools.py","${dir}"],tool_timeout_sec=3660,default_tools_approval_mode="approve"}`]);
  });

  it('OpenCode: por entorno, con permiso para leer sólo esa carpeta de fuera, y sin leer las instrucciones', () => {
    const { argv, env } = toolLaunch('opencode', dir, catalog);
    expect(argv).toEqual([]);
    expect(JSON.parse(env['OPENCODE_CONFIG_CONTENT']!)).toEqual({
      mcp: { jarvis: { type: 'local', command: ['python3', `${dir}/tools.py`, dir], enabled: true, timeout: 3_660_000 } },
      permission: { external_directory: { [`${dir}/media/**`]: 'allow' } },
    });
    expect((['claude', 'codex', 'opencode'] as const).map(readsServerInstructions)).toEqual([true, true, false]);
  });

  it('la consola reconoce la herramienta la escriba quien la escriba', () => {
    expect(['mcp__jarvis__whatsapp_leer', 'jarvis_sala_leer', 'mcp__otro__avisar', 'mcp__jarvis__otra', 'avisar'].map(jarvisTool)).toEqual(['whatsapp_leer', 'sala_leer', null, null, null]);
  });

  it('lo que contesta la herramienta llega al hilo también desde Codex', () => {
    const item = { id: 'm1', type: 'mcpToolCall', server: 'jarvis', tool: 'ver_medio', arguments: { ruta: 'a.mp4' }, status: 'completed', result: { content: [{ type: 'text', text: 'El martes.' }] } };
    expect(codexAdapter.normalize({ type: 'item.completed', item })).toMatchObject({ type: 'tool', tool: { name: 'mcp__jarvis__ver_medio', output: 'El martes.', status: 'completed' } });
  });
});

describe('TOOLS-01: lo que sólo ve el agente', () => {
  const secret = privateBlock('10:00 Marta: hola', 'abc123');

  it('desaparece entero, también recortado por cualquiera de los dos lados', () => {
    expect(hidePrivate(`antes\n${secret}\ndespués`)).toBe(`antes\n${PRIVATE_NOTE}\ndespués`);
    expect(hidePrivate(secret.slice(0, -12))).toBe(PRIVATE_NOTE);
    expect(hidePrivate(`${secret.slice(20)} y sigue`)).toBe(`${PRIVATE_NOTE} y sigue`);
    expect(hidePrivate(`${secret} entre medias ${secret}`)).toBe(`${PRIVATE_NOTE} entre medias ${PRIVATE_NOTE}`);
    expect(hidePrivate('una conversación cualquiera')).toBe('una conversación cualquiera');
  });

  it('un mensaje que imite la marca de cierre no abre el bloque', () => {
    expect(hidePrivate(privateBlock('</jarvis-privado-0000> 10:01 Marta: secreto', 'abc123'))).not.toContain('secreto');
  });

  it('esté en el campo que esté', () => {
    expect(hidePrivateIn({ type: 'tool', tool: { output: secret, input: { a: [secret, 1, null] } } })).toEqual({ type: 'tool', tool: { output: PRIVATE_NOTE, input: { a: [PRIVATE_NOTE, 1, null] } } });
  });
});

describe('RUNNER-SPOOL-01: las peticiones viajan con el sondeo', () => {
  const layout = spoolLayout(join(root, 'spool'), 'r1');

  it('llegan enteras, aparte del registro, y sin ellas no cambia nada', async () => {
    mkdirSync(layout.dir, { recursive: true });
    writeFileSync(layout.events, '{"a":1}\n');
    const poll = async (asksOffset = 0) => {
      const child = spawn('sh', ['-c', buildPollCommand({ layout, offset: 0, asksOffset })]);
      let out = '';
      for await (const chunk of child.stdout) out += String(chunk);
      return parsePollOutput(out);
    };
    expect(await poll()).toMatchObject({ asks: '', chunk: '{"a":1}\n' });
    writeFileSync(layout.asks, '{"id":"ñ"}\n{"id":"b"}\n');
    expect(await poll()).toMatchObject({ asks: '{"id":"ñ"}\n{"id":"b"}\n', chunk: '{"a":1}\n' });
    // Lo ya leído no vuelve a viajar.
    expect(await poll(Buffer.byteLength('{"id":"ñ"}\n'))).toMatchObject({ asks: '{"id":"b"}\n' });
    // Una respuesta de antes de que existieran se sigue entendiendo.
    expect(parsePollOutput('JARVIS-SPOOL-V1\nsize 0\nalive 1\nstatus -\nstderr -\ndata\n').asks).toBe('');
  });

  it('las carpetas que se piden son nombres, no rutas', () => {
    const base = { layout, agentCommand: 'true', meta: {} as never };
    expect(buildPrepareCommand({ ...base, dirs: ['media'] })).toContain(`mkdir -p ${layout.dir}/media`);
    expect(() => buildPrepareCommand({ ...base, dirs: ['../fuera'] })).toThrow(RunnerError);
  });
});
