/**
 * La herramienta con la que un agente manda ver un vídeo o escuchar un audio (contrato MEDIA-01).
 *
 * Es un servidor MCP que la propia CLI arranca junto a su trabajo, en su máquina. No ve nada por sí
 * mismo: apunta la petición en `asks.ndjson` del spool y espera a que el core deje la carpeta en
 * `media/<id>/` y la respuesta en `media/<id>.json`. El core es quien sabe qué máquina tiene la
 * suscripción, y el que lleva el fichero hasta ella.
 *
 * Python sin dependencias, como el puente. Va por el canal que cada CLI tiene para esto y no por
 * una orden de consola, para que funcione también en «sólo lectura», donde no hay consola.
 */
import type { Provider } from '@jarvis/contracts';
import { MEDIA_TOOL } from '@jarvis/contracts';

/** Lo más que se espera a que esté. Ver cuatro horas de vídeo son unos diez minutos. */
const WAIT_S = 3600;

export const MEDIA_TOOL_SCRIPT = String.raw`#!/usr/bin/env python3
# jarvis media tool — generated, do not edit
import json, os, sys, threading, time, uuid

SPOOL = sys.argv[1]
WAIT = ${WAIT_S}
LOCK = threading.Lock()

TOOL = {
    'name': '${MEDIA_TOOL}',
    'title': 'Ver un vídeo o escuchar un audio',
    'description': (
        'Ve un vídeo o escucha un audio y devuelve un informe con lo que necesitas de él. Úsala siempre que haga falta '
        'saber qué se dice o qué se ve en un vídeo, una grabación de pantalla o una nota de voz, transcribirlos o sacar '
        'fotogramas: lo hace GPT-6.3 Astra, que ve y oye, así que no hace falta trocearlo ni buscar otra herramienta. Deja '
        'una carpeta con informe.md, transcripcion.md (con sus tiempos), fotogramas/ y datos.json. Tarda de medio minuto a '
        'varios. El fichero se manda a OpenAI con la suscripción del usuario.'),
    'inputSchema': {
        'type': 'object',
        'properties': {
            'ruta': {'type': 'string', 'description': 'El fichero, en esta máquina. Absoluta o desde la carpeta de trabajo.'},
            'que': {'type': 'string', 'description': 'Qué necesitas saber o sacar de él, con el contexto que haga falta: quien lo ve no conoce esta conversación.'},
            'desde': {'type': 'string', 'description': 'Sólo desde aquí, en mm:ss.'},
            'hasta': {'type': 'string', 'description': 'Sólo hasta aquí, en mm:ss.'},
            'fotogramas': {'type': 'integer', 'minimum': 0, 'maximum': 40, 'description': 'Cuántos guardar como mucho. 0, ninguno; sin decirlo, los que hagan falta.'},
        },
        'required': ['ruta', 'que'],
    },
    'annotations': {'readOnlyHint': True, 'openWorldHint': True},
}

def send(record):
    with LOCK:
        sys.stdout.write(json.dumps(dict({'jsonrpc': '2.0'}, **record), ensure_ascii=False) + '\n')
        sys.stdout.flush()

def look(asked, progress):
    path = os.path.abspath(os.path.expanduser(str(asked.get('ruta') or '')))
    if not asked.get('ruta') or not os.path.isfile(path):
        return False, 'No existe ese fichero en esta máquina: ' + path
    if not os.access(path, os.R_OK):
        return False, 'No se puede leer ' + path
    number = uuid.uuid4().hex[:16]
    ask = {'id': number, 'ruta': path, 'bytes': os.path.getsize(path), 'que': str(asked.get('que') or '')[:8000]}
    for key in ('desde', 'hasta', 'fotogramas'):
        if asked.get(key) not in (None, ''):
            ask[key] = asked[key]
    # Una sola escritura al final del fichero: así dos peticiones a la vez no se mezclan.
    handle = os.open(os.path.join(SPOOL, 'asks.ndjson'), os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
    try:
        os.write(handle, (json.dumps(ask) + '\n').encode('utf-8'))
    finally:
        os.close(handle)
    answer = os.path.join(SPOOL, 'media', number + '.json')
    started = told = time.time()
    while time.time() - started < WAIT:
        if os.path.exists(answer):
            with open(answer, encoding='utf-8') as source:
                record = json.load(source)
            return bool(record.get('ok')), str(record.get('texto') or '')
        if progress is not None and time.time() - told > 10:
            told = time.time()
            send({'method': 'notifications/progress', 'params': {
                'progressToken': progress, 'progress': int(told - started), 'message': 'Viéndolo'}})
        time.sleep(0.4)
    return False, 'Jarvis no contestó a tiempo.'

def call(number, params):
    try:
        if params.get('name') != TOOL['name']:
            raise ValueError('No existe esa herramienta.')
        ok, text = look(params.get('arguments') or {}, (params.get('_meta') or {}).get('progressToken'))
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
            'protocolVersion': params.get('protocolVersion') or '2025-06-18',
            'capabilities': {'tools': {}}, 'serverInfo': {'name': 'jarvis', 'version': '1'}}})
    elif method == 'tools/list':
        send({'id': record['id'], 'result': {'tools': [TOOL]}})
    elif method == 'tools/call':
        threading.Thread(target=call, args=(record['id'], params), daemon=True).start()
    elif method == 'ping':
        send({'id': record['id'], 'result': {}})
    else:
        send({'id': record['id'], 'error': {'code': -32601, 'message': 'method not found'}})
`;

export interface MediaToolLaunch {
  /** Se añade al final de la línea de comandos de la CLI. */
  argv: string[];
  env: Record<string, string>;
  /** Lo que tiene que haber en el spool para que funcione. */
  files: Record<string, string>;
  dirs: string[];
}

/**
 * Cómo se le da la herramienta a cada CLI, sin tocar la configuración de la máquina.
 *
 * Se aprueba sola y sólo ella: en un trabajo no hay nadie que conteste. Mirar es lo único que hace, y
 * por eso vale igual con cualquier permiso. La carpeta donde deja las cosas está fuera de la de
 * trabajo, así que a Claude y a OpenCode hay que decirles además que pueden leerla.
 */
export function mediaToolLaunch(provider: Provider, spoolDir: string): MediaToolLaunch {
  const server = { command: 'python3', args: [`${spoolDir}/media.py`, spoolDir] };
  const folder = `${spoolDir}/media`;
  const base: MediaToolLaunch = { argv: [], env: {}, files: { 'media.py': MEDIA_TOOL_SCRIPT }, dirs: ['media'] };
  switch (provider) {
    case 'claude':
      return {
        ...base,
        argv: ['--mcp-config', `${spoolDir}/mcp.json`, '--allowedTools', `mcp__jarvis__${MEDIA_TOOL}`, '--add-dir', folder],
        files: { ...base.files, 'mcp.json': JSON.stringify({ mcpServers: { jarvis: server } }) },
      };
    case 'codex': {
      const toml = `command=${JSON.stringify(server.command)},args=${JSON.stringify(server.args)},tool_timeout_sec=${WAIT_S + 60},default_tools_approval_mode="approve"`;
      return { ...base, argv: ['-c', `mcp_servers.jarvis={${toml}}`] };
    }
    case 'opencode':
      return {
        ...base,
        env: {
          OPENCODE_CONFIG_CONTENT: JSON.stringify({
            mcp: { jarvis: { type: 'local', command: [server.command, ...server.args], enabled: true, timeout: (WAIT_S + 60) * 1000 } },
            permission: { external_directory: { [`${folder}/**`]: 'allow' } },
          }),
        },
      };
    default: return base;
  }
}
