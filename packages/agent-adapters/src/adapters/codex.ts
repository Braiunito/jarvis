/**
 * Adapter de Codex.
 *
 * Invocación auto-mode (verificada contra codex-cli 0.149):
 *   codex exec resume <sid> <prompt> --json -c sandbox_mode=<modo>
 *
 * `codex exec resume` NO acepta `--sandbox` ni `-C`, a diferencia de `codex exec` a secas: el
 * sandbox viaja como override de configuración y el directorio de trabajo lo pone el shell antes
 * del comando. Equivocarse aquí da al agente permisos distintos de los que dice la etiqueta.
 *
 * Contrato: ADAPT-CODEX-01.
 */
import type { AgentEvent, PermissionProfile } from '@jarvis/contracts';
import { rawEvent, subagentSaid, type AgentAdapter, type BuildAttachOptions, type BuildRunOptions, type Invocation } from './types.js';

/** Una sola tabla para todos los transportes: dos copias de un mapeo de permisos es una de más. */
const SANDBOX_MODE: Record<PermissionProfile, string> = {
  safe: 'read-only',
  auto: 'workspace-write',
  yolo: 'danger-full-access',
};

const sandboxFor = (profile: PermissionProfile): string => SANDBOX_MODE[profile] ?? SANDBOX_MODE.safe;
const isDefaultCodexHome = (sourceRoot: string | null | undefined): boolean =>
  /\/(?:\.codex|\.config\/codex)\/?$/.test(String(sourceRoot ?? ''));

interface CodexItem {
  id?: string;
  type?: string;
  text?: string;
  summary?: string;
  command?: unknown;
  aggregated_output?: string;
  output?: string;
  exit_code?: number;
  changes?: unknown;
  path?: string;
  status?: string;
  query?: string;
  server?: string;
  tool?: string;
  arguments?: unknown;
  prompt?: string | null;
  error?: { message?: string } | null;
  /** De un agente lanzado por éste: qué le pasó y cómo se llama en su árbol (`/root/revisor`). */
  kind?: string;
  agentPath?: string;
  model?: string | null;
  /** Lo que contestó una herramienta MCP. */
  result?: { content?: unknown } | null;
}

const mcpText = (result: CodexItem['result']): string | undefined => {
  if (!Array.isArray(result?.content)) return undefined;
  return result.content.map((part) => (typeof part?.text === 'string' ? part.text : `[${String(part?.type ?? 'contenido')}]`)).join('\n');
};

/**
 * Qué herramienta es un ítem de Codex, con el mismo nombre que le da Claude cuando es la misma cosa:
 * quien enseña el trabajo no tiene por qué saber qué CLI lo hizo. `null` es que no es una herramienta.
 *
 * Los tipos llegan en dos formas, `web_search` en `codex exec --json` y `webSearch` en su app-server.
 */
function toolCall(item: CodexItem): { name: string; input: unknown } | null {
  switch (item.type) {
    case 'command_execution': case 'commandExecution': return { name: 'shell', input: item.command };
    case 'file_change': case 'fileChange': return { name: 'edit', input: item.changes ?? item.path };
    case 'web_search': case 'webSearch': return { name: 'WebSearch', input: { query: item.query ?? '' } };
    case 'mcp_tool_call': case 'mcpToolCall': return { name: `mcp__${item.server ?? 'mcp'}__${item.tool ?? 'tool'}`, input: item.arguments ?? {} };
    case 'dynamicToolCall': return { name: item.tool ?? 'herramienta', input: item.arguments ?? {} };
    case 'imageView': return { name: 'Read', input: { file_path: item.path ?? '' } };
    case 'collab_tool_call': case 'collabAgentToolCall': return collab(item);
    case 'subAgentActivity': return item.kind === 'started' ? { name: 'Agent', input: { description: agentName(item), ...(item.model ? { model: item.model } : {}), run_in_background: true } } : null;
    default: return null;
  }
}

const agentName = (item: CodexItem): string => (item.agentPath ?? '').split('/').filter(Boolean).at(-1) ?? '';

/**
 * Lo que Codex hace con otros agentes. Sólo lanzar uno es lanzar uno: esperarlos, cerrarlos o volver a
 * abrirlos no son pasos que contar. Lanzar «acaba» al instante, así que cuenta como en segundo plano.
 */
function collab(item: CodexItem): { name: string; input: unknown } | null {
  switch ((item.tool ?? '').replace(/_/g, '').toLowerCase()) {
    case '': case 'spawnagent': return { name: 'Agent', input: { description: item.prompt ?? '', run_in_background: true } };
    case 'sendinput': case 'sendmessage': return { name: 'SendMessage', input: { summary: item.prompt ?? '' } };
    default: return null;
  }
}
const isCollab = (item: CodexItem): boolean => item.type === 'collab_tool_call' || item.type === 'collabAgentToolCall' || item.type === 'subAgentActivity';

const failed = (item: CodexItem): boolean => item.status === 'failed' || item.status === 'declined' || Boolean(item.error)
  || (/^command_?execution$/i.test(item.type ?? '') && item.exit_code !== 0);

interface CodexRecord {
  type?: string;
  thread_id?: string;
  item?: CodexItem;
  /** Lo hizo un agente lanzado con ese ítem, no el principal. Lo pone el puente. */
  agent?: string;
  usage?: unknown;
  error?: { message?: string };
  message?: string;
}

export const codexAdapter: AgentAdapter = {
  id: 'codex',
  binary: 'codex',

  permissionMode(profile) {
    return sandboxFor(profile);
  },

  buildRun({ sessionId, prompt, permissionProfile, sourceRoot, model, effort, resume = true, ephemeral = false }: BuildRunOptions): Invocation {
    const argv = ['codex', 'exec'];
    if (resume && sessionId) argv.push('resume', sessionId);
    argv.push(prompt, '--json');
    // Codex se niega a correr fuera de un repositorio git salvo que se le diga otra cosa, y hay
    // sesiones reales en directorios que no son repos. Lo que nos protege es el sandbox, no esto.
    argv.push('--skip-git-repo-check');

    if (permissionProfile === 'yolo') {
      argv.push('--dangerously-bypass-approvals-and-sandbox');
    } else {
      argv.push('-c', `sandbox_mode=${sandboxFor(permissionProfile)}`);
    }
    if (model) argv.push('-m', model);
    if (effort) argv.push('-c', `model_reasoning_effort=${effort}`);
    if (ephemeral) argv.push('--ephemeral');

    const env: Record<string, string> = {};
    if (sourceRoot && !isDefaultCodexHome(sourceRoot)) env['CODEX_HOME'] = sourceRoot;
    return { argv, env };
  },

  /**
   * El sandbox viaja también aquí como override. Sin él, la CLI interactiva usa su propio
   * predeterminado —que puede escribir— mientras la UI seguiría diciendo «safe»: la etiqueta
   * tiene que ser la verdad, no una esperanza.
   */
  buildAttach({ sessionId, permissionProfile }: BuildAttachOptions): Invocation {
    const argv = ['codex'];
    if (sessionId) argv.push('resume', sessionId);
    argv.push('-c', `sandbox_mode=${sandboxFor(permissionProfile)}`);
    return { argv, env: {} };
  },

  normalize(input: unknown): AgentEvent | AgentEvent[] | null {
    const record = input as CodexRecord;
    const parent = record?.agent ? { parent: record.agent } : {};
    switch (record?.type) {
      case 'thread.started':
        return { type: 'started', ...(record.thread_id ? { sessionId: record.thread_id } : {}) };

      case 'turn.started':
        return { type: 'raw', payload: record, note: 'turn started' };

      /*
       * El principio de una herramienta, para verla mientras corre y saber cuánto tardó. Comparte `id`
       * con su final. Lo demás que empieza —un mensaje, un razonamiento— llega entero al completarse.
       */
      case 'item.started': {
        const item = record.item ?? {};
        const call = toolCall(item);
        return call && item.id ? { type: 'tool', tool: { id: item.id, ...call, status: 'started', ...parent } } : null;
      }

      case 'item.completed': {
        const item = record.item ?? {};
        if (record.agent && item.type === 'agent_message') return item.text ? subagentSaid(record.agent, item.text) : [];
        if (record.agent && item.type === 'reasoning') return [];
        if (item.type === 'agent_message') return { type: 'text', text: item.text ?? '' };
        if (item.type === 'reasoning') return { type: 'reasoning', text: item.text ?? item.summary ?? '' };
        if (item.type === 'contextCompaction') return { type: 'raw', payload: { subtype: 'compacted' }, note: 'context compacted' };
        // Un agente acabó: se cuenta igual que Claude cuenta el final de los suyos.
        if (item.type === 'subAgentActivity' && item.kind !== 'started') {
          const status = item.kind === 'completed' ? 'completed' : item.kind === 'failed' ? 'failed' : 'stopped';
          return item.id ? rawEvent({ subtype: 'task_notification', tool_use_id: item.id, status, summary: item.text ?? '' }) : [];
        }
        const call = toolCall(item);
        if (!call && isCollab(item)) return [];
        if (call) {
          const output = item.aggregated_output ?? item.output ?? item.error?.message ?? mcpText(item.result);
          return {
            type: 'tool',
            tool: { ...(item.id ? { id: item.id } : {}), ...call, ...(output === undefined ? {} : { output }), status: failed(item) ? 'error' : 'completed', ...parent },
          };
        }
        return rawEvent(record);
      }

      case 'turn.completed':
        return { type: 'result', ok: true, usage: record.usage };

      case 'turn.failed':
        return {
          type: 'error',
          message: record.error?.message ?? 'the Codex turn failed',
          payload: record.error,
        };

      case 'error':
        return { type: 'error', message: record.message ?? 'codex reported an error', payload: record };

      default:
        return rawEvent(record);
    }
  },
};
