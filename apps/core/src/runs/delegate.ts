/**
 * Encargar una tarea a otro agente (TOOLS-01, docs/tools.md).
 *
 * Un agente de Jarvis le pide algo a otro, que puede ser otra CLI y estar en otra máquina, y espera su
 * informe. El encargado es de usar y tirar: un trabajo de verdad —con su spool, su plazo y su registro—
 * que no estrena conversación, no sale en las listas y no deja sesión en la máquina.
 *
 * Lo que lo acota: no puede más que quien lo lanza, no lanza a otros, se para con él y nunca ve WhatsApp.
 * Lo que hace se cuenta también en el trabajo que lo encargó, colgado de la herramienta (`mirrored`).
 */
import type { PermissionProfile, Provider } from '@jarvis/contracts';
import { isModelId, isTerminalStatus, PROVIDERS } from '@jarvis/contracts';
import type { Database as Db } from 'better-sqlite3';
import { STOPPING, words, type AgentTool, type ToolCall } from '../tools/service.js';
import type { EventInput } from './repository.js';
import type { RunService } from './service.js';

const NAME: Record<Provider, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };
const PERMISSION: Record<string, PermissionProfile> = { mirar: 'safe', editar: 'auto', todo: 'yolo' };
const LEVEL: Record<PermissionProfile, { rank: number; words: string }> = {
  safe: { rank: 0, words: 'sólo mirar' }, auto: { rank: 1, words: 'puede editar' }, yolo: { rank: 2, words: 'sin restricciones' },
};
const PER_RUN = 10;
const AT_ONCE = 3;
/** Menos que lo que la herramienta espera (`tool-relay.ts`): quien pregunta siempre recibe una respuesta. */
export const DELEGATE_TIMEOUT_MS = 45 * 60_000;
const REPORT_CHARS = 30_000;
const POLL_MS = 400;

const FRAME = `[jarvis] Este encargo te lo hace otro agente desde Jarvis, no una persona. Nadie puede contestarte preguntas: si falta algo, haz lo más razonable y dilo.
Acaba con un informe que se entienda solo, con lo que has averiguado o cambiado y en qué ficheros: es lo único que recibe quien te lo encargó.`;

export const delegatedPrompt = (task: string, folder: string | null): string =>
  [FRAME, folder ? `La carpeta de trabajo es ${folder}` : null, task].filter(Boolean).join('\n\n');

export interface Delegation {
  title: string;
  task: string;
  provider: Provider;
  host: string;
  cwd: string | null;
  model: string | null;
  permission: PermissionProfile;
}

export interface DelegateToolDeps {
  db: Db;
  runs: () => Pick<RunService, 'delegate' | 'delegatedTo' | 'require' | 'reportOf' | 'failureOf' | 'workFolder'>;
  hosts: string[];
  /** Una máquina con el nombre que reconoce la persona. */
  hostName: (host: string) => string;
}

export function delegateTool({ db, runs, hosts, hostName }: DelegateToolDeps): AgentTool {
  /** En una conversación que ha leído WhatsApp, lo leído sigue en la cabeza del agente. */
  const hasReadChats = (workspaceId: string): boolean => Boolean(db.prepare(`
    SELECT 1 FROM runs r WHERE r.workspace_id = @id AND (
      EXISTS (SELECT 1 FROM whatsapp_grants g WHERE g.run_id = r.id)
      OR EXISTS (SELECT 1 FROM tool_calls t WHERE t.run_id = r.id AND t.tool LIKE 'whatsapp%' AND t.status = 'completed')) LIMIT 1`).get({ id: workspaceId }));

  const read = (call: ToolCall): Delegation & { lowered: boolean } => {
    const { args, run } = call;
    const provider = PROVIDERS.find((one) => one === args['agente']);
    if (!provider) throw new Error(`Di a qué agente: ${PROVIDERS.join(', ')}.`);
    const task = words(args['encargo'], 40_000);
    if (!task) throw new Error('Falta el encargo.');
    const title = words(args['titulo'], 120).replace(/\s+/g, ' ') || task.replace(/\s+/g, ' ').slice(0, 80);
    const asked = words(args['maquina'], 100);
    const host = asked ? hosts.find((one) => one === asked || hostName(one).toLowerCase() === asked.toLowerCase()) : run.workHost;
    if (!host) throw new Error(`No conozco esa máquina. Las que hay: ${hosts.map(hostName).join(', ')}.`);
    const model = words(args['modelo'], 100) || null;
    if (model && !isModelId(model)) throw new Error('Eso no es el nombre de un modelo.');
    const folder = words(args['carpeta'], 1000);
    if (folder && !folder.startsWith('/')) throw new Error('La carpeta tiene que ser una ruta completa.');
    // Nunca más que quien lo lanza; y en otra máquina, donde la persona no ha dado permiso, sin barra libre.
    const wanted = PERMISSION[String(args['permiso'] ?? 'mirar')] ?? 'safe';
    const limit: PermissionProfile = host !== run.workHost && run.permissionProfile === 'yolo' ? 'auto' : run.permissionProfile;
    const permission = LEVEL[wanted].rank > LEVEL[limit].rank ? limit : wanted;
    return { title, task, provider, host, model, permission, lowered: permission !== wanted, cwd: folder || (host === run.workHost ? runs().workFolder(run) : null) };
  };

  const pause = (signal: AbortSignal): Promise<void> => new Promise((resolve, reject) => {
    const stop = (): void => { clearTimeout(timer); reject(new Error(signal.reason === STOPPING ? 'Jarvis se está reiniciando.' : 'El trabajo se paró.')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, POLL_MS);
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
  });

  /** Los que esperan sitio se atienden en orden y de uno en uno: mirar y ocupar no pueden cruzarse. */
  const lines = new Map<string, Promise<unknown>>();
  const inLine = <T>(key: string, work: () => Promise<T>): Promise<T> => {
    const mine = (lines.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
    lines.set(key, mine);
    void mine.catch(() => undefined).finally(() => { if (lines.get(key) === mine) lines.delete(key); });
    return mine;
  };

  return {
    name: 'encargar',
    title: 'Encargar a otro agente',
    description: `Lanza a otro agente (Claude, Codex u OpenCode) con una tarea y espera su informe. Es de usar y tirar: empieza de cero, no ve esta conversación ni puede preguntarte, así que dale todo lo que necesite. Sirve para repartir trabajo que se puede hacer por separado, para una segunda opinión de otro modelo o para mirar algo en otra máquina. Varias llamadas a la vez trabajan a la vez, hasta ${AT_ONCE}; las demás esperan su turno. Lo que cuente compruébalo antes de darlo por bueno.`,
    inputSchema: {
      type: 'object',
      properties: {
        agente: { type: 'string', enum: [...PROVIDERS], description: 'Quién lo hace.' },
        titulo: { type: 'string', maxLength: 120, description: 'De qué va, en tres a seis palabras. Es lo que ve la persona.' },
        encargo: { type: 'string', maxLength: 40_000, description: 'Qué tiene que hacer, con el contexto, las rutas y lo que quieres que te devuelva.' },
        permiso: { type: 'string', enum: Object.keys(PERMISSION), description: 'mirar (si no se dice): lee sin cambiar nada. editar: cambia ficheros. todo: sin restricciones. Nunca más que el tuyo. Si varios editan a la vez, que no toquen los mismos ficheros.' },
        carpeta: { type: 'string', description: 'Dónde trabaja, con la ruta completa. Si no se dice, donde tú.' },
        maquina: { type: 'string', description: `En qué máquina: ${hosts.map(hostName).join(', ')}. Si no se dice, en la tuya. En otra, di también la carpeta.` },
        modelo: { type: 'string', description: 'Un modelo concreto. Mejor no decirlo: usará el que tenga puesto.' },
      },
      required: ['agente', 'titulo', 'encargo'],
    },
    // De sólo lectura para que las CLI la dejen usar en paralelo y en modo plan: el core no le da al
    // encargado más permiso que a quien lo lanza, y en modo plan eso es mirar.
    annotations: { readOnlyHint: true, openWorldHint: true },
    perRun: PER_RUN,
    // Repetirla reencuentra al que ya estaba trabajando.
    repeatable: true,
    run: async (call) => {
      const parent = call.run;
      if (parent.delegatedBy) throw new Error('A ti ya te lo ha encargado otro agente: hazlo tú.');
      if (hasReadChats(parent.workspaceId)) throw new Error('En esta conversación se han leído chats de WhatsApp, y lo leído no puede acabar en otro agente. Hazlo tú, o dile a la persona que te lo pida en una conversación nueva.');
      const { lowered, ...asked } = read(call);
      const child = await inLine(parent.id, async () => {
        while (!runs().delegatedTo(parent.id).some((one) => one.call === call.id) && runs().delegatedTo(parent.id).filter((one) => !isTerminalStatus(one.run.status)).length >= AT_ONCE) await pause(call.signal);
        return runs().delegate(parent, call.id, asked);
      });
      let now = runs().require(child.id);
      while (!isTerminalStatus(now.status)) {
        await pause(call.signal);
        now = runs().require(child.id);
      }
      const who = `${NAME[now.provider]} en ${hostName(now.workHost)}`;
      const report = runs().reportOf(now.id)?.slice(0, REPORT_CHARS) ?? null;
      if (now.status === 'completed' && now.resultOk !== false && report) {
        return `Informe de ${who} (${LEVEL[now.permissionProfile].words}${lowered ? ', que es lo más que podías darle' : ''}):\n\n${report}`;
      }
      const why = now.status === 'timed_out' ? 'se quedó sin tiempo' : now.status === 'cancelled' ? 'lo pararon' : runs().failureOf(now.id) ?? (report ? 'terminó con un error' : 'terminó sin contestar nada');
      throw new Error([`${who} no lo consiguió: ${why}`, report && report !== why ? `Lo último que dijo: ${report}` : null].filter(Boolean).join('\n\n'));
    },
  };
}

// ---- lo que hace, contado en quien lo encargó ----

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Bag : {});
/** En su propio trabajo está entero; aquí basta para seguirlo. */
const MIRROR_CHARS = 4000;
const clip = (value: unknown): unknown => (typeof value === 'string' && value.length > MIRROR_CHARS ? `${value.slice(0, MIRROR_CHARS)}…` : value);

export const taskEvent = (at: string, payload: Bag): EventInput => ({ type: 'agent.raw', at, payload: { type: 'raw', payload } });

/** Un evento del encargado, dicho para el registro de quien lo encargó. Lo que allí no pinta nada no sale. */
export function mirrored(childId: string, event: EventInput): EventInput[] {
  const own = (id: unknown): string => (typeof id === 'string' && id ? `${childId}:${id}` : childId);
  const payload = bag(event.payload);
  if (event.type === 'agent.text') return [taskEvent(event.at, { subtype: 'subagent_text', task_id: childId, text: clip(payload['text']) })];
  if (event.type === 'agent.tool') {
    const tool = bag(payload['tool']);
    const input = tool['input'];
    return [{ type: 'agent.tool', at: event.at, payload: { type: 'tool', tool: {
      ...tool, ...(tool['id'] ? { id: own(tool['id']) } : {}), parent: own(tool['parent']), output: clip(tool['output']),
      ...(JSON.stringify(input ?? null).length > MIRROR_CHARS ? { input: Object.fromEntries(Object.entries(bag(input)).map(([key, value]) => [key, typeof value === 'string' ? value.slice(0, 400) : undefined])) } : {}),
    } } }];
  }
  if (event.type === 'agent.raw') {
    const raw = bag(payload['payload']);
    // Los agentes que lanza con lo suyo.
    if (typeof raw['tool_use_id'] !== 'string' || !/^(?:task_|subagent_)/.test(String(raw['subtype']))) return [];
    return [taskEvent(event.at, { ...raw, tool_use_id: own(raw['tool_use_id']), ...(raw['task_id'] ? { task_id: own(raw['task_id']) } : {}), text: clip(raw['text']), summary: clip(raw['summary']), prompt: undefined })];
  }
  return [];
}
