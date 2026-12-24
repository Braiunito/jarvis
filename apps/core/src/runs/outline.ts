/**
 * El esqueleto de un trabajo: qué pasos dio y cuándo, sin lo que leyó ni lo que escribió.
 *
 * La conversación dibuja el recorrido de cada turno, también el de los antiguos. Para eso hacen
 * falta el nombre de cada herramienta, sobre qué actuó y a qué hora empezó y acabó; las salidas,
 * que son casi todo el peso, no. Un trabajo de quinientos eventos pasa de megas a unas decenas de
 * kilobytes, que es la diferencia entre poder pintarlos todos en un teléfono o ninguno.
 *
 * Los tipos y los `seq` son los mismos que los del registro completo: es el mismo evento con menos
 * dentro, así que quien lo lee no necesita otro lector.
 */
import { mediaIdIn, type RunEvent } from '@jarvis/contracts';

const INPUT_KEYS = ['description', 'command', 'file_path', 'filePath', 'notebook_path', 'path', 'pattern', 'query', 'url', 'subject', 'skill', 'name', 'ruta', 'que',
  'subagent_type', 'agent', 'model', 'agente', 'titulo'] as const;
const RAW_KEYS = [
  'subtype', 'task_id', 'tool_use_id', 'is_backgrounded', 'status', 'duration_ms', 'last_tool_name',
  'attempt', 'max_retries', 'error_status', 'tool_name', 'compact_result',
  // De un agente encargado por Jarvis: para unirlo con la herramienta que lo pidió.
  'title', 'agent', 'host', 'model',
] as const;
const MAX = 160;

const record = (value: unknown): Record<string, unknown> =>
  (value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {});
const clip = (value: unknown): unknown =>
  (typeof value === 'string' && value.length > MAX ? `${value.slice(0, MAX)}…` : value);
const pick = (source: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> =>
  Object.fromEntries(keys.flatMap((key) => {
    const value = clip(source[key]);
    return value === undefined || value === null || typeof value === 'object' ? [] : [[key, value]];
  }));

function toolInput(input: unknown): unknown {
  // Codex manda la orden como lista de argumentos: la última es la que dice algo.
  if (Array.isArray(input)) {
    // Y lo que editó, como lista de cambios: de cada uno basta el fichero.
    const files = input.flatMap((part) => (typeof record(part)['path'] === 'string' ? [{ path: clip(record(part)['path']) }] : []));
    return files.length ? files.slice(0, 20) : input.filter((part) => typeof part === 'string').map(clip);
  }
  if (typeof input === 'string') return clip(input);
  const source = record(input);
  if (source['truncated'] === true) return { truncated: true, preview: typeof source['preview'] === 'string' ? source['preview'].slice(0, 400) : '' };
  return { ...pick(source, INPUT_KEYS), ...(source['run_in_background'] === true ? { run_in_background: true } : {}) };
}

function outlinePayload(type: string, value: unknown): unknown {
  const payload = record(value);
  if (payload['compacted'] === true) return payload['tool'] ? { tool: payload['tool'] } : payload['task'] ? { payload: payload['task'] } : {};
  switch (type) {
    case 'agent.tool': {
      const tool = record(payload['tool']);
      // De lo que contestó sólo hace falta saber si dejó un informe que se pueda abrir.
      const media = typeof tool['output'] === 'string' ? mediaIdIn(tool['output']) : null;
      return {
        tool: {
          ...pick(tool, ['id', 'name', 'status', 'hint', 'parent']),
          ...(media ? { media } : {}),
          ...(tool['input'] === undefined ? {} : { input: toolInput(tool['input']) }),
        },
      };
    }
    case 'agent.raw': {
      const raw = record(payload['payload'] ?? payload);
      return { payload: { ...pick(raw, RAW_KEYS), ...(raw['compact_metadata'] ? { compact_metadata: true } : {}) } };
    }
    case 'agent.result': return pick(payload, ['ok', 'turns', 'costUsd', 'durationMs']);
    case 'agent.started': return pick(payload, ['model']);
    case 'run.status': return pick(payload, ['from', 'to']);
    default: return {};
  }
}

export const outline = (events: RunEvent[]): RunEvent[] =>
  events.map((event) => ({ ...event, payload: outlinePayload(event.type, event.payload) }));
