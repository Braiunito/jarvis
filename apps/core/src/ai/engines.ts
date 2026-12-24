/**
 * Preguntar una cosa a una CLI con la suscripción que ya tiene abierta, sin dejar rastro.
 *
 * Cada una lo hace a su manera:
 *   · Claude y Codex saben no guardar la sesión (`--no-session-persistence`, `--ephemeral`);
 *   · OpenCode no: la guarda siempre, así que nace archivada, con un identificador que elegimos
 *     nosotros, y se borra al salir —también si falla o si se corta la conexión—. Se lanza desde la
 *     carpeta personal porque en cualquier otra apunta un proyecto nuevo que nadie borra.
 *
 * Ninguna tiene herramientas: la respuesta es texto y nada más. La excepción es una charla (`chat`), en la
 * que Claude y Codex pueden buscar en internet, y sólo eso.
 */
import { randomBytes } from 'node:crypto';
import { JarvisError, type AiEngineId } from '@jarvis/contracts';

/**
 * Borrar la sesión no basta para una charla: sqlite deja el texto en su fichero hasta que lo pisa otra cosa.
 * Así que trabaja sobre una copia en memoria (`/dev/shm`) que se tira al salir. Copia, y no una base vacía,
 * porque ahí guarda OpenCode sus credenciales; y sólo la lee, por si hay otro OpenCode abierto.
 */
const COPY_OPENCODE_DB = `import os, sqlite3, sys
source = os.path.join(os.environ.get('XDG_DATA_HOME') or os.path.expanduser('~/.local/share'), 'opencode', 'opencode.db')
if os.path.exists(source):
    origin = sqlite3.connect('file:' + source + '?mode=ro', uri=True)
    copy = sqlite3.connect(sys.argv[1])
    origin.backup(copy)
    copy.close()`;

export interface OneShot { argv: string[]; env: Record<string, string> }

const SYSTEM = 'Eres una función dentro de una herramienta. Devuelves lo que se te pide, sin preámbulos ni despedidas, y no usas herramientas.';
/** El corte de verdad lo pone quien llama; éste evita que un proceso se quede en la máquina si se cae la red. */
const REMOTE_TIMEOUT_S = 150;

/** `chat` son las instrucciones de una charla. Codex y OpenCode no tienen dónde ponerlas: van con el mensaje (`withChat`). */
export function oneShot(engine: AiEngineId, model = '', chat = ''): OneShot {
  // Una sesión de éstas no es trabajo de nadie: que los hooks de la máquina no avisen por ella.
  const env = { JARVIS_ALERTS_HOOK: 'off' };
  switch (engine) {
    case 'claude':
      return { env, argv: ['claude', '--print', '--no-session-persistence', '--tools', ...(chat ? ['WebSearch', '--allowedTools', 'WebSearch'] : ['']), '--strict-mcp-config',
        // Sin ajustes, hooks ni CLAUDE.md: responde antes y gasta diez veces menos.
        '--setting-sources', '', '--system-prompt', chat || SYSTEM, '--output-format', 'json', ...(model ? ['--model', model] : [])] };
    case 'codex':
      return { env, argv: ['codex', 'exec', '--ephemeral', '--ignore-user-config', '--ignore-rules',
        ...['shell_tool', 'unified_exec', 'apps', 'hooks', 'plugins'].flatMap((feature) => ['--disable', feature]),
        '--sandbox', 'read-only', '--skip-git-repo-check', '-c', 'model_reasoning_effort="low"', '-c', `web_search="${chat ? 'live' : 'disabled'}"`,
        '--json', ...(model ? ['--model', model] : []), '-'] };
    case 'opencode': {
      const session = `ses_jarvis${randomBytes(10).toString('hex')}`;
      const run = `opencode run --standalone --archived --session ${session} --format json${model ? ' --model "$1"' : ''}`;
      if (chat) return {
        env: { ...env, OPENCODE_CONFIG_CONTENT: '{"permission":{"*":"deny"}}' },
        argv: ['sh', '-c', `umask 077; box=$(mktemp -d /dev/shm/jarvis-quick.XXXXXX) || exit 1; trap 'rm -rf "$box"' EXIT; trap 'exit 129' HUP INT TERM; cd && python3 -c "$2" "$box/opencode.db" && OPENCODE_DB="$box/opencode.db" timeout ${REMOTE_TIMEOUT_S} ${run}`, 'sh', model, COPY_OPENCODE_DB],
      };
      return {
        env: { ...env, OPENCODE_CONFIG_CONTENT: '{"permission":{"*":"deny"}}' },
        argv: ['sh', '-c', `trap 'opencode session delete --standalone ${session} >/dev/null 2>&1' EXIT; trap 'exit 129' HUP INT TERM; cd && timeout ${REMOTE_TIMEOUT_S} ${run}`, 'sh', model],
      };
    }
    default: throw new JarvisError('BAD_REQUEST', `No hay ninguna IA que se llame ${String(engine)}.`);
  }
}

export const withChat = (engine: AiEngineId, prompt: string, chat = ''): string =>
  (chat && engine !== 'claude' ? `<instrucciones>\n${chat}\n</instrucciones>\n\n${prompt}` : prompt);

/** La respuesta de una CLI, o el motivo que dio para no contestar. */
export class NoAnswer extends Error {}

export function readAnswer(engine: AiEngineId, output: string): string {
  if (engine === 'claude') {
    let result: { result?: unknown; is_error?: boolean };
    try { result = JSON.parse(output) as typeof result; } catch { throw new NoAnswer('El agente no devolvió una respuesta.'); }
    if (typeof result.result !== 'string' || !result.result.trim()) throw new NoAnswer('El agente no devolvió una respuesta.');
    if (result.is_error) throw new Error(result.result);
    return result.result;
  }
  let text = '';
  for (const line of output.split('\n')) {
    let event: { type?: string; message?: string; item?: { type?: string; text?: string }; part?: { type?: string; text?: string }; error?: { message?: string } };
    try { event = JSON.parse(line) as typeof event; } catch { continue; }
    if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text) text = event.item.text;
    // OpenCode manda la respuesta por partes.
    if (event.type === 'text' && event.part?.text) text += event.part.text;
    if (event.type === 'turn.failed' || (engine === 'opencode' && event.type === 'error')) throw new Error(event.error?.message ?? 'El agente no pudo responder.');
  }
  if (!text.trim()) throw new NoAnswer('El agente no devolvió una respuesta.');
  return text;
}

/** El JSON que venga en una respuesta, aunque lo envuelva en una frase o en un bloque de código. */
export function readJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('La IA no contestó con el formato pedido.');
  try { return JSON.parse(text.slice(start, end + 1)); } catch { throw new Error('La IA no contestó con el formato pedido.'); }
}
