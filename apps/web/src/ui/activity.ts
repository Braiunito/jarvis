/**
 * Qué hizo el agente, contado.
 *
 * Entra la lista de eventos de un trabajo y sale lo que una persona quiere saber: qué dijo, qué
 * pasos dio entre una frase y la siguiente, cuánto duró cada uno, cuál falló y qué está haciendo
 * ahora mismo. Es una función de datos a datos: se prueba sin navegador y la usan igual el hilo,
 * la pantalla de Trabajo y la lista de sesiones.
 *
 * Tres cosas de los eventos que hay que saber para leerlos:
 *   · Claude manda dos por herramienta —empieza, con nombre y entrada; termina, sólo con el id—, y
 *     Codex uno solo ya terminado;
 *   · a los siete días el core compacta los que pesan y deja `{ id, name, status, hint }`;
 *   · lo que llega como `agent.raw` es de todo: tareas en segundo plano, reintentos de la API,
 *     compactaciones, cuotas. Lo que importa se cuenta; lo demás queda en el registro.
 */
import type { RunEvent } from '@jarvis/contracts';
import { assistantNotice, readMessage } from '@jarvis/contracts/human-text';
import { mediaIdIn } from '@jarvis/contracts/media';
import { jarvisTool, type JarvisTool } from '@jarvis/contracts/tools';

/** La clase de un paso decide su color y su forma en la cinta. */
export type StepClass = 'read' | 'edit' | 'run' | 'web' | 'agent' | 'other' | 'think';
export type StepStatus = 'running' | 'ok' | 'error';

export interface Step {
  key: string;
  seq: number;
  cls: StepClass;
  /** «Leyó», y mientras lo hace «Leyendo». */
  done: string;
  doing: string;
  /** Sobre qué: el fichero, la orden, la búsqueda. */
  target: string;
  status: StepStatus;
  from: number;
  to: number | null;
  /** Lo que se mandó y lo que volvió, si el evento todavía lo guarda. */
  input: string | null;
  output: string | null;
  truncated: boolean;
  /** Sigue por su cuenta mientras el agente hace otra cosa. */
  background: boolean;
  /** Lo último que contó un agente encargado o una tarea larga. */
  progress: string | null;
  /** Mandó ver un vídeo o un audio: `''` mientras lo ven, y después el informe que se puede abrir. */
  media?: string;
}

export type FlowItem =
  | { kind: 'say'; key: string; seq: number; at: string; text: string }
  | { kind: 'steps'; key: string; steps: Step[] }
  /** Un mensaje de la persona que entró a mitad de turno. */
  | { kind: 'steer'; key: string; at: string; text: string }
  | { kind: 'notice'; key: string; tone: 'info' | 'warn' | 'danger'; text: string; detail?: string };

export interface Outcome {
  ok: boolean;
  turns: number | null;
  costUsd: number | null;
  durationMs: number | null;
}

export interface Segment {
  cls: StepClass;
  from: number;
  to: number;
  failed: boolean;
  label: string;
}

export interface Activity {
  items: FlowItem[];
  steps: Step[];
  from: number | null;
  /** Cuándo pasó lo último que se sabe. */
  last: number | null;
  outcome: Outcome | null;
  model: string | null;
}

type Bag = Record<string, unknown>;
const bag = (value: unknown): Bag => (value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Bag : {});
const str = (value: unknown): string => (typeof value === 'string' ? value : '');
const num = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const flat = (text: string, max = 160): string => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/** Las dos últimas partes de una ruta: bastan para reconocer el fichero y caben en un teléfono. */
export function shortPath(path: string): string {
  const parts = path.replace(/\/+$/, '').split('/').filter(Boolean);
  return parts.length > 2 ? parts.slice(-2).join('/') : path;
}

/** Órdenes que sólo miran: contarlas como «ejecutó» esconde que el agente estaba leyendo. */
const LOOKS = /^(?:cat|bat|head|tail|less|ls|tree|rg|grep|egrep|find|fd|wc|stat|file|du|df|ps|which|pwd|jq|sed -n|nl|git (?:status|diff|log|show|blame|branch|remote)|docker (?:ps|logs|inspect)|systemctl status|journalctl)\b/;

/** La orden que importa: sin el `cd` de delante ni el envoltorio de la shell. */
export function commandOf(input: unknown): string {
  const raw = Array.isArray(input)
    ? str(input.filter((part) => typeof part === 'string').at(-1))
    : typeof input === 'string' ? input : str(bag(input)['command']) || (Array.isArray(bag(input)['command']) ? commandOf(bag(input)['command']) : '');
  return raw.trim().replace(/^(?:cd\s+(?:"[^"]*"|'[^']*'|\S+)\s*(?:&&|;)\s*)+/, '').trim();
}

interface Told { cls: StepClass; done: string; doing: string; target: string }
const told = (cls: StepClass, done: string, doing: string, target = ''): Told => ({ cls, done, doing, target: flat(target) });

function shell(input: unknown, hint: string): Told {
  const command = commandOf(input);
  const said = str(bag(input)['description']);
  const looks = LOOKS.test(command);
  // El agente ya lo contó con su verbo («Pasar las pruebas»): ponerle otro delante lo estropea.
  if (said) return told(looks ? 'read' : 'run', flat(said), flat(said));
  const target = command.split('\n')[0] || hint;
  return looks ? told('read', 'Consultó', 'Consultando', target) : told('run', 'Ejecutó', 'Ejecutando', target);
}

/** Las de Jarvis. De WhatsApp no se dice qué chat: el agente sólo lo conoce por un número. */
const OURS: Record<JarvisTool, (data: Record<string, unknown>, hint: string) => Told> = {
  ver_medio: (data, hint) => told('read', 'Vio y escuchó', 'Viendo y escuchando', str(data['que']) || str(data['ruta']) || hint),
  whatsapp_leer: () => told('read', 'Leyó WhatsApp', 'Leyendo WhatsApp'),
  whatsapp_fichero: () => told('read', 'Bajó un fichero de WhatsApp', 'Bajando un fichero de WhatsApp'),
  sala_leer: (data) => (data['esperar'] ? told('read', 'Esperó respuesta en la Sala', 'Esperando respuesta en la Sala', str(data['sala'])) : told('read', 'Leyó la Sala', 'Leyendo la Sala', str(data['sala']))),
  sala_escribir: (data) => told('agent', 'Escribió en la Sala', 'Escribiendo en la Sala', str(data['mensaje'])),
  avisar: (data) => told('run', 'Te avisó', 'Avisándote', str(data['titulo'])),
};

/** Qué hizo una herramienta, en palabras. Lo que no se conoce se cuenta por su nombre. */
export function tellTool(name: string, input: unknown, hint = ''): Told {
  const data = bag(input);
  const ours = jarvisTool(name);
  if (ours) return OURS[ours](data, hint);
  const path = shortPath(str(data['file_path']) || str(data['notebook_path']) || str(data['path']) || (hint.includes('/') && !hint.includes(' ') ? hint : ''));
  switch (name) {
    case 'Read': case 'NotebookRead': return told('read', 'Leyó', 'Leyendo', path || hint);
    case 'Grep': case 'Glob': case 'LS': return told('read', 'Buscó', 'Buscando', str(data['pattern']) || path || hint);
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return told('edit', 'Editó', 'Editando', path || hint);
    case 'Write': return told('edit', 'Escribió', 'Escribiendo', path || hint);
    case 'edit': case 'apply_patch': case 'patch': return told('edit', 'Editó', 'Editando', patchTargets(input) || path || hint);
    case 'Bash': case 'shell': case 'bash': case 'exec': return shell(input, hint);
    case 'BashOutput': case 'TaskOutput': case 'Monitor': return told('run', 'Esperó', 'Esperando', str(data['description']) || hint || 'una tarea en segundo plano');
    case 'KillShell': case 'KillBash': case 'TaskStop': return told('run', 'Paró', 'Parando', 'una tarea en segundo plano');
    case 'WebSearch': return told('web', 'Buscó en la web', 'Buscando en la web', str(data['query']) || hint);
    case 'WebFetch': return told('web', 'Abrió', 'Abriendo', str(data['url']).replace(/^https?:\/\/(?:www\.)?/, '') || hint);
    case 'Agent': case 'Task': return told('agent', 'Encargó a otro agente', 'Otro agente está con', str(data['description']) || hint);
    case 'SendMessage': return told('agent', 'Escribió a otro agente', 'Escribiendo a otro agente', str(data['summary']) || str(data['to']) || hint);
    case 'Workflow': return told('agent', 'Lanzó un flujo de agentes', 'Con un flujo de agentes', str(data['name']) || hint);
    case 'Skill': return told('other', 'Usó la skill', 'Usando la skill', str(data['skill']) || hint);
    case 'TodoWrite': case 'TaskCreate': case 'TaskUpdate': case 'TaskList': case 'TaskGet':
      return told('other', 'Ordenó sus tareas', 'Ordenando sus tareas', str(data['subject']));
    case 'ToolSearch': return told('other', 'Buscó herramientas', 'Buscando herramientas', str(data['query']) || hint);
    case 'AskUserQuestion': return told('other', 'Preguntó', 'Preguntando', '');
    default: break;
  }
  const mcp = /^mcp__(.+?)__(.+)$/.exec(name);
  if (mcp) {
    const [, server = '', tool = ''] = mcp;
    const words = tool.replace(/[_-]+/g, ' ');
    return /browser|chrome|playwright|devtools/i.test(server)
      ? told('web', 'Usó el navegador', 'Usando el navegador', words)
      : told('other', `Usó ${server.replace(/^(?:claude_ai|plugin)_/, '').replace(/[_-]+/g, ' ')}`, `Usando ${server.replace(/[_-]+/g, ' ')}`, words);
  }
  return told('other', `Usó ${name || 'una herramienta'}`, `Usando ${name || 'una herramienta'}`, hint);
}

function patchTargets(input: unknown): string {
  const data = bag(input);
  const direct = Array.isArray(input) ? input.map((change) => str(bag(change)['path'])).filter(Boolean) : [];
  const listed = direct.length ? direct : Array.isArray(data['changes']) ? data['changes'].map((change) => str(bag(change)['path'])) : Object.keys(bag(data['changes']));
  const text = Array.isArray(input) ? input.filter((part) => typeof part === 'string').join('\n') : str(input);
  const files = listed.length ? listed : [...text.matchAll(/\*\*\* (?:Update|Add|Delete) File: (.+)/g)].map((match) => match[1] ?? '');
  const names = [...new Set(files.filter(Boolean).map(shortPath))];
  return names.length > 1 ? `${names[0]} y ${names.length - 1} más` : names[0] ?? '';
}

/** La entrada de una herramienta, para leerla: la orden tal cual, o cada campo en su línea. */
function inputText(input: unknown): string | null {
  if (input === null || input === undefined) return null;
  if (typeof input === 'string') return input;
  const command = commandOf(input);
  if (Array.isArray(input)) return command || null;
  const lines = Object.entries(bag(input))
    .filter(([key, value]) => key !== 'description' && value !== null && value !== undefined && value !== '')
    .map(([key, value]) => (key === 'command' ? str(value) || command : `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`));
  return lines.length ? lines.join('\n') : null;
}

const outputText = (output: unknown): string | null => {
  if (output === null || output === undefined || output === '') return null;
  return typeof output === 'string' ? output : JSON.stringify(output, null, 2);
};

const FINISHED: Record<string, StepStatus> = { completed: 'ok', success: 'ok', ok: 'ok', error: 'error', failed: 'error', declined: 'error' };

/** Lee los eventos de un trabajo. `items` va en orden; `steps`, los pasos sueltos para la cinta. */
export function readActivity(events: readonly RunEvent[]): Activity {
  const items: FlowItem[] = [];
  const steps: Step[] = [];
  const byTool = new Map<string, Step>();
  const byTask = new Map<string, Step>();
  let outcome: Outcome | null = null;
  let model: string | null = null;
  let from: number | null = null;
  let last: number | null = null;
  let said = '';

  const addStep = (step: Step): void => {
    steps.push(step);
    const tail = items.at(-1);
    if (tail?.kind === 'steps') tail.steps.push(step);
    else items.push({ kind: 'steps', key: `p${step.seq}`, steps: [step] });
  };
  const notice = (event: RunEvent, tone: 'info' | 'warn' | 'danger', text: string, detail?: string, group?: string): void => {
    const key = group ?? `n${event.seq}`;
    // Diez reintentos seguidos son un aviso que se va actualizando, no diez.
    const tail = items.at(-1);
    if (group && tail?.kind === 'notice' && tail.key.startsWith(`${group}:`)) { tail.text = text; tail.tone = tone; return; }
    items.push({ kind: 'notice', key: group ? `${group}:${event.seq}` : key, tone, text, ...(detail ? { detail } : {}) });
  };
  const say = (event: RunEvent, text: string): void => {
    const clean = text.trim();
    if (!clean || clean === said) return;
    const aside = assistantNotice(clean);
    if (aside?.kind === 'silent') return;
    said = clean;
    if (aside) { notice(event, aside.kind === 'limit' ? 'warn' : 'danger', aside.label); return; }
    items.push({ kind: 'say', key: `s${event.seq}`, seq: event.seq, at: event.at, text: clean });
  };

  for (const event of events) {
    const payload = bag(event.payload);
    const at = Date.parse(event.at);
    if (Number.isFinite(at)) { from ??= at; last = Math.max(last ?? at, at); }

    switch (event.type as string) {
      case 'agent.started':
        model = str(payload['model']) || model;
        break;
      case 'agent.text':
        say(event, str(payload['text']));
        break;
      case 'agent.reasoning': {
        const text = str(payload['text']).trim();
        if (text) addStep({ key: `t${event.seq}`, seq: event.seq, cls: 'think', done: 'Pensó', doing: 'Pensando', target: flat(text), status: 'ok', from: at, to: at, input: null, output: text, truncated: false, background: false, progress: null });
        break;
      }
      case 'agent.tool':
        readTool(event, at, payload);
        break;
      case 'agent.result': {
        const text = str(payload['text']);
        const ok = payload['ok'] !== false;
        if (ok) say(event, text);
        else if (text.trim() && text.trim() !== said) notice(event, 'danger', assistantNotice(text)?.label ?? flat(text, 400));
        outcome = { ok, turns: num(payload['turns']), costUsd: num(payload['costUsd']), durationMs: num(payload['durationMs']) };
        break;
      }
      case 'agent.error':
        notice(event, 'danger', flat(str(payload['message']) || str(payload['text']) || 'El agente informó de un error', 600));
        break;
      case 'runner.stderr': {
        const text = (str(payload['text']) || str(payload['message']) || str(payload['summary'])).trim();
        if (text) notice(event, 'warn', 'La máquina escribió en su salida de error', text);
        break;
      }
      case 'run.steer': {
        if (payload['state'] === 'delivered') {
          const text = readMessage(str(payload['prompt'])).parts.map((part) => part.text).join('\n\n');
          if (text) items.push({ kind: 'steer', key: `m${event.seq}`, at: event.at, text });
        } else if (payload['state'] === 'rejected') notice(event, 'info', 'Un mensaje no pudo entrar en este turno y sigue en cola', str(payload['reason']) || undefined);
        break;
      }
      case 'run.cancel_requested':
        notice(event, 'info', 'Pediste parar');
        break;
      case 'run.status':
        if (payload['to'] === 'timed_out') notice(event, 'danger', 'Agotó su plazo y se detuvo');
        break;
      case 'agent.raw':
        readRaw(event, at, bag(payload['payload'] ?? payload));
        break;
      default: break;
    }
  }

  function readTool(event: RunEvent, at: number, payload: Bag): void {
    const tool = bag(payload['tool']);
    const id = str(tool['id']);
    const status = FINISHED[str(tool['status'])] ?? 'running';
    const known = id ? byTool.get(id) : undefined;
    if (known && !str(tool['name'])) { finish(known); return; }
    if (known) { finish(known); return; }
    // El final de una herramienta cuyo principio ya no está: no hay nada que contar de ella.
    if (!str(tool['name'])) return;
    const input = tool['input'];
    const words = tellTool(str(tool['name']), bag(input)['truncated'] === true ? parsePreview(bag(input)['preview']) : input, str(tool['hint']));
    const step: Step = {
      key: id || `e${event.seq}`, seq: event.seq, ...words, status, from: at, to: status === 'running' ? null : at,
      input: inputText(input), output: outputText(tool['output']), truncated: tool['truncated'] === true,
      background: bag(input)['run_in_background'] === true, progress: null,
      ...(jarvisTool(str(tool['name'])) === 'ver_medio' ? { media: reportOf(tool) } : {}),
    };
    if (id) byTool.set(id, step);
    addStep(step);

    function finish(target: Step): void {
      // Codex no dice qué busca hasta que ha buscado.
      if (!target.target && str(tool['name'])) target.target = tellTool(str(tool['name']), tool['input'], str(tool['hint'])).target;
      if (target.media === '') target.media = reportOf(tool);
      target.output = outputText(tool['output']) ?? target.output;
      target.truncated ||= tool['truncated'] === true;
      if (status === 'running') return;
      // Lanzar algo en segundo plano «termina» al instante: lo que dura es la tarea.
      if (target.background && status === 'ok') return;
      target.status = status;
      target.to = at;
    }
  }

  function readRaw(event: RunEvent, at: number, raw: Bag): void {
    const subtype = str(raw['subtype']);
    const step = byTool.get(str(raw['tool_use_id'])) ?? byTask.get(str(raw['task_id']));
    if (step && str(raw['task_id'])) byTask.set(str(raw['task_id']), step);
    if (num(raw['max_retries']) !== null && num(raw['attempt']) !== null) {
      const code = num(raw['error_status']);
      notice(event, 'warn', `La API del modelo no respondió${code ? ` (${code})` : ''}; reintento ${num(raw['attempt'])} de ${num(raw['max_retries'])}`, undefined, 'retry');
      return;
    }
    if ('compact_metadata' in raw || 'compact_result' in raw || /compact/.test(subtype) || raw['status'] === 'compacting') {
      notice(event, 'info', raw['status'] === 'compacting' ? 'Resumiendo la conversación para poder seguir' : 'La conversación se resumió para poder seguir', undefined, 'compact');
      return;
    }
    if (str(raw['tool_name']) && (raw['decision_reason'] !== undefined || /denied/.test(subtype))) {
      notice(event, 'warn', `Sin permiso para usar ${str(raw['tool_name'])}`, str(raw['message']) || str(raw['decision_reason']) || undefined);
      return;
    }
    const quota = bag(raw['rate_limit_info']);
    if (str(quota['status']) === 'rejected') { notice(event, 'warn', 'La cuenta llegó a su límite de uso', undefined, 'quota'); return; }
    if (!step) return;
    if (raw['is_backgrounded'] === true) step.background = true;
    const ended = FINISHED[str(raw['status'])] ?? (/^(?:killed|stopped)$/.test(str(raw['status'])) ? 'error' : null);
    if (ended && (subtype.includes('notification') || str(raw['summary']) || num(raw['duration_ms']) !== null)) {
      step.status = ended;
      step.to = at;
      step.progress = null;
    } else {
      const doing = str(raw['description']);
      const using = str(raw['last_tool_name']);
      if (using) step.progress = flat(doing && doing !== step.target ? doing : tellTool(using, null).doing);
    }
  }

  return { items, steps, from, last, outcome, model };
}

const reportOf = (tool: Bag): string => str(tool['media']) || (mediaIdIn(typeof tool['output'] === 'string' ? tool['output'] : '') ?? '');

function parsePreview(preview: unknown): unknown {
  // Una entrada recortada llega como el principio de su JSON: lo primero suele ser justo la ruta.
  const text = str(preview);
  const found: Bag = {};
  for (const match of text.matchAll(/"(file_path|path|command|description|query|url|pattern|subject|skill)"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) {
    try { found[match[1]!] = JSON.parse(`"${match[2]}"`); } catch { found[match[1]!] = match[2]; }
  }
  return found;
}

/** Los pasos que se quedaron abiertos cuando el trabajo acabó no siguen en marcha. */
export function settle(activity: Activity, live: boolean): Activity {
  if (live || !activity.steps.some((step) => step.status === 'running')) return activity;
  for (const step of activity.steps) if (step.status === 'running') { step.status = 'ok'; step.to ??= activity.last ?? step.from; }
  return activity;
}

// ---- la cinta ---------------------------------------------------------------------

/** Más tramos que esto no se distinguen en el ancho de un teléfono. */
export const MAX_SEGMENTS = 56;
/** Un hueco menor entre dos pasos es el sistema respirando, no el agente pensando. */
const THINK_MS = 400;

export const stepLabel = (step: Step): string =>
  [step.status === 'running' ? step.doing : step.done, step.target].filter(Boolean).join(' ');

/**
 * El tiempo del trabajo, partido en tramos: cada uno, una clase de paso; lo que queda entre medias,
 * el agente pensando. Los pasos que van en paralelo ocupan sólo lo que añaden, para que la suma sea
 * lo que de verdad se esperó.
 */
export function segmentsOf(activity: Activity, now: number, live: boolean): Segment[] {
  const { from, last } = activity;
  if (from === null || last === null) return [];
  const end = live ? Math.max(now, last) : last;
  const raw: Segment[] = [];
  let cursor = from;
  const push = (segment: Segment): void => { if (segment.to > segment.from) raw.push(segment); };
  for (const step of activity.steps) {
    if (step.cls === 'think') continue;
    const start = Math.max(cursor, step.from);
    const stop = step.background ? step.from : step.to ?? end;
    if (start - cursor >= THINK_MS) push({ cls: 'think', from: cursor, to: start, failed: false, label: 'Pensó' });
    else if (start > cursor && raw.length) raw.at(-1)!.to = start;
    // Lo que no llegó a durar también pasó: se ve como una marca fina.
    push({ cls: step.cls, from: start, to: Math.max(stop, start + 1), failed: step.status === 'error', label: stepLabel(step) });
    cursor = Math.max(cursor, start + 1, stop);
  }
  if (end - cursor >= THINK_MS) push({ cls: 'think', from: cursor, to: end, failed: false, label: live ? 'Pensando' : 'Pensó' });
  return raw.length > MAX_SEGMENTS ? squeeze(raw, from, end) : raw;
}

/** Cientos de pasos en cincuenta tramos: en cada uno manda lo que más tiempo se llevó; un fallo, siempre. */
function squeeze(raw: Segment[], from: number, end: number): Segment[] {
  const width = (end - from) / MAX_SEGMENTS;
  const out: Segment[] = [];
  for (let index = 0; index < MAX_SEGMENTS; index += 1) {
    const start = from + index * width;
    const stop = start + width;
    const inside = raw.filter((segment) => segment.from < stop && segment.to > start);
    if (!inside.length) continue;
    const weight = new Map<StepClass, number>();
    for (const segment of inside) {
      const share = Math.min(segment.to, stop) - Math.max(segment.from, start);
      weight.set(segment.cls, (weight.get(segment.cls) ?? 0) + share * (segment.cls === 'think' ? 0.5 : 1));
    }
    const cls = [...weight].sort((a, b) => b[1] - a[1])[0]![0];
    const failed = inside.find((segment) => segment.failed);
    const label = (failed ?? inside.filter((segment) => segment.cls === cls).sort((a, b) => (b.to - b.from) - (a.to - a.from))[0]!).label;
    const previous = out.at(-1);
    if (previous && previous.cls === cls && !previous.failed && !failed) previous.to = stop;
    else out.push({ cls: failed ? failed.cls : cls, from: start, to: stop, failed: Boolean(failed), label });
  }
  return out;
}

const COUNT_WORDS: Array<[StepClass, string, string]> = [
  ['read', 'lectura', 'lecturas'], ['edit', 'edición', 'ediciones'], ['run', 'comando', 'comandos'],
  ['web', 'consulta web', 'consultas web'], ['agent', 'agente', 'agentes'], ['other', 'otro paso', 'otros pasos'],
];

/** Cuántos pasos de cada clase, en palabras. Es la leyenda de la cinta y su versión sin colores. */
export function countSteps(steps: readonly Step[]): Array<{ cls: StepClass; count: number; text: string }> {
  return COUNT_WORDS.flatMap(([cls, one, many]) => {
    const count = steps.filter((step) => step.cls === cls).length;
    return count ? [{ cls, count, text: `${count} ${count === 1 ? one : many}` }] : [];
  });
}

export const failures = (steps: readonly Step[]): number => steps.filter((step) => step.status === 'error').length;

/** Qué está haciendo ahora mismo y desde cuándo. */
export function currentStep(activity: Activity): { label: string; since: number | null; cls: StepClass } {
  const running = [...activity.steps].reverse().find((step) => step.status === 'running' && !step.background);
  if (running) return { label: stepLabel(running), since: running.from, cls: running.cls };
  const waiting = [...activity.steps].reverse().find((step) => step.status === 'running');
  const started = activity.steps.length > 0 || activity.items.length > 0 || activity.model !== null;
  if (waiting) return { label: `Pensando; sigue en marcha: ${waiting.target || stepLabel(waiting)}`, since: activity.last, cls: 'think' };
  return { label: started ? 'Pensando' : 'Arrancando el agente', since: activity.last, cls: 'think' };
}

/** «42 s», «4 min 05 s», «1 h 12 min», «6 días». */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min${seconds < 600 ? ` ${String(seconds % 60).padStart(2, '0')} s` : ''}`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 48 * 60) return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
  return `${Math.floor(minutes / 1440)} días`;
}
