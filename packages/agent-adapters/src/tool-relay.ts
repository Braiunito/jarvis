/**
 * El servidor MCP `jarvis`: lo que le da a un agente las herramientas de Jarvis (contrato TOOLS-01).
 *
 * La CLI lo arranca junto a su trabajo, en su máquina, y él no sabe hacer nada: enseña el catálogo
 * que el core le dejó en `tools.json`, apunta cada llamada en `asks.ndjson` del spool y espera la
 * respuesta en `answers/<id>.json`. Quien la atiende es el core. Así una herramienta nueva se escribe
 * en un solo sitio, vale en todas las máquinas y no deja allí ni puertos ni claves.
 *
 * Python sin dependencias, como el puente. Va por el canal que cada CLI tiene para esto y no por
 * una orden de consola, para que funcione también en «sólo lectura», donde no hay consola.
 */
import type { Provider } from '@jarvis/contracts';
import { TOOL_SERVER } from '@jarvis/contracts';

/** Lo más que se espera una respuesta. Ver cuatro horas de vídeo son unos diez minutos. */
const WAIT_S = 3600;
/** Lo que cabe en una petición: el sondeo se lleva 64 KiB de una vez, y tiene que caber entera. */
const ASK_BYTES = 48 * 1024;

export const TOOL_RELAY_SCRIPT = String.raw`#!/usr/bin/env python3
# jarvis tools — generated, do not edit
import json, os, sys, threading, time, uuid

SPOOL = sys.argv[1]
WAIT = ${WAIT_S}
LOCK = threading.Lock()

with open(os.path.join(SPOOL, 'tools.json'), encoding='utf-8') as source:
    CATALOG = json.load(source)
# 'ficheros' es nuestro: qué argumentos son rutas de esta máquina. La CLI no tiene por qué verlo.
FILES = dict((tool['name'], tool.pop('ficheros', [])) for tool in CATALOG['tools'])

def send(record):
    with LOCK:
        sys.stdout.write(json.dumps(dict({'jsonrpc': '2.0'}, **record), ensure_ascii=False) + '\n')
        sys.stdout.flush()

def look(value):
    path = os.path.abspath(os.path.expanduser(value))
    readable = os.path.isfile(path) and os.access(path, os.R_OK)
    return {'ruta': path, 'bytes': os.path.getsize(path) if readable else None}

def ask(name, asked, progress):
    number = uuid.uuid4().hex[:16]
    files = dict((key, look(asked[key])) for key in FILES[name] if isinstance(asked.get(key), str) and asked[key])
    line = (json.dumps({'id': number, 'herramienta': name, 'args': asked, 'ficheros': files}) + '\n').encode('utf-8')
    if len(line) > ${ASK_BYTES}:
        return False, 'Es demasiado largo para mandarlo de una vez.'
    # Una sola escritura al final del fichero: así dos peticiones a la vez no se mezclan.
    handle = os.open(os.path.join(SPOOL, 'asks.ndjson'), os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(handle, line)
    finally:
        os.close(handle)
    answer = os.path.join(SPOOL, 'answers', number + '.json')
    started = told = time.time()
    while time.time() - started < WAIT:
        if os.path.exists(answer):
            with open(answer, encoding='utf-8') as source:
                record = json.load(source)
            # Ya la tiene quien la pidió: no hace falta que se quede en el disco.
            os.remove(answer)
            return bool(record.get('ok')), str(record.get('texto') or '')
        if progress is not None and time.time() - told > 10:
            told = time.time()
            send({'method': 'notifications/progress', 'params': {
                'progressToken': progress, 'progress': int(told - started), 'message': 'Jarvis está en ello'}})
        time.sleep(0.2)
    return False, 'Jarvis no contestó a tiempo.'

def call(number, params):
    try:
        if params.get('name') not in FILES:
            raise ValueError('No existe esa herramienta.')
        ok, text = ask(params['name'], params.get('arguments') or {}, (params.get('_meta') or {}).get('progressToken'))
    except Exception as error:
        ok, text = False, str(error)
    send({'id': number, 'result': {'content': [{'type': 'text', 'text': text}], 'isError': not ok}})

for line in sys.stdin:
    try:
        record = json.loads(line)
    except ValueError:
        continue
    if not isinstance(record, dict) or 'id' not in record or 'method' not in record:
        continue
    method, params = record['method'], record.get('params') or {}
    if method == 'initialize':
        send({'id': record['id'], 'result': {
            'protocolVersion': params.get('protocolVersion') or '2025-06-18', 'instructions': CATALOG['instructions'],
            'capabilities': {'tools': {}}, 'serverInfo': {'name': '${TOOL_SERVER}', 'version': '2'}}})
    elif method == 'tools/list':
        send({'id': record['id'], 'result': {'tools': CATALOG['tools']}})
    elif method == 'tools/call':
        threading.Thread(target=call, args=(record['id'], params), daemon=True).start()
    elif method == 'ping':
        send({'id': record['id'], 'result': {}})
    else:
        send({'id': record['id'], 'error': {'code': -32601, 'message': 'method not found'}})
`;

/** Una herramienta tal como se le enseña al agente. */
export interface ToolDefinition {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: { readOnlyHint: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
  /** Qué argumentos son ficheros de su máquina: viajan ya resueltos y con lo que pesan. */
  ficheros?: string[];
}

export interface ToolCatalog {
  /** Lo que el agente sabe sin preguntar. La CLI lo pone en su contexto una vez, no en cada mensaje. */
  instructions: string;
  tools: ToolDefinition[];
}

export interface ToolLaunch {
  /** Se añade al final de la línea de comandos de la CLI. */
  argv: string[];
  env: Record<string, string>;
  /** Lo que tiene que haber en el spool para que funcione. */
  files: Record<string, string>;
  dirs: string[];
}

/** Las CLI que ponen las instrucciones del servidor en el contexto del agente. OpenCode no lo hace. */
export const readsServerInstructions = (provider: Provider): boolean => provider === 'claude' || provider === 'codex';

/**
 * Cómo se le da el servidor a cada CLI, sin tocar la configuración de la máquina.
 *
 * Se aprueba solo y sólo él: en un trabajo no hay nadie que conteste. En «sólo lectura» la CLI sigue
 * mandando y no deja usar las que escriben. La carpeta donde el core deja ficheros está fuera de la de
 * trabajo, así que a Claude y a OpenCode hay que decirles además que pueden leerla.
 */
export function toolLaunch(provider: Provider, spoolDir: string, catalog: ToolCatalog): ToolLaunch {
  const server = { command: 'python3', args: [`${spoolDir}/tools.py`, spoolDir] };
  const folder = `${spoolDir}/media`;
  const base: ToolLaunch = { argv: [], env: {}, files: { 'tools.py': TOOL_RELAY_SCRIPT, 'tools.json': JSON.stringify(catalog) }, dirs: ['media', 'answers'] };
  switch (provider) {
    case 'claude':
      return {
        ...base,
        argv: ['--mcp-config', `${spoolDir}/mcp.json`, '--allowedTools', `mcp__${TOOL_SERVER}`, '--add-dir', folder],
        files: { ...base.files, 'mcp.json': JSON.stringify({ mcpServers: { [TOOL_SERVER]: server } }) },
      };
    case 'codex': {
      const toml = `command=${JSON.stringify(server.command)},args=${JSON.stringify(server.args)},tool_timeout_sec=${WAIT_S + 60},default_tools_approval_mode="approve"`;
      return { ...base, argv: ['-c', `mcp_servers.${TOOL_SERVER}={${toml}}`] };
    }
    case 'opencode':
      return {
        ...base,
        env: {
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            mcp: { [TOOL_SERVER]: { type: 'local', command: [server.command, ...server.args], enabled: true, timeout: (WAIT_S + 60) * 1000 } },
            permission: { external_directory: { [`${folder}/**`]: 'allow' } },
          }),
        },
      };
    default: return base;
  }
}
