/**
 * Qué escribió la persona y qué puso alrededor la herramienta.
 *
 * El fichero de una sesión guarda con `role: "user"` cosas que nadie tecleó: los avisos del arnés
 * (`<system-reminder>`), el entorno que arrastra Codex, el resumen con el que Claude compacta una
 * conversación, los avisos de tareas en segundo plano, lo que llega de una sala, los comandos de la
 * CLI y su salida. Enseñarlo como si lo hubiera escrito alguien llena el hilo de etiquetas en
 * inglés; borrarlo a ojo se lleva por delante lo que sí escribió, porque a veces va en el mismo
 * mensaje.
 *
 * Aquí se separa una sola vez y para todos: el hilo, los títulos, las vistas previas, las listas de
 * trabajos y las alertas leen lo mismo. Antes había cuatro copias de estas reglas, cada una con sus
 * huecos, y cada fuga se arreglaba en una y seguía saliendo en las otras tres.
 *
 * Dos reglas:
 *   · sólo se quita lo que se reconoce por su nombre. Una persona pega HTML y escribe `<hash>` en
 *     sus mensajes, y eso es texto suyo;
 *   · lo que se quita y significa algo se cuenta en `notes`, que es lo que la interfaz enseña en
 *     una línea en vez del bloque.
 *
 * Sin dependencias a propósito: lo importan el core y el bundle del navegador
 * (`@jarvis/contracts/human-text`), y el navegador no debe cargar TypeBox por esto.
 */

export type HumanPart =
  | { kind: 'text'; text: string }
  /** Texto que la persona pegó de otro sitio: es suyo, pero se lee aparte. */
  | { kind: 'paste'; text: string };

export interface HumanAttachment {
  name: string;
  mime: string;
  size: number | null;
}

export type HumanNote =
  /** Un `/comando` de la CLI. */
  | { kind: 'command'; label: string }
  /** Lo que contestó la CLI a un comando, o la salida de un `!comando`. */
  | { kind: 'output'; label: string }
  /** Un comando de terminal tecleado con `!` dentro del agente. */
  | { kind: 'shell'; label: string }
  /** Una tarea en segundo plano que terminó, falló o avisó. */
  | { kind: 'task'; label: string; status: string | null }
  /** La conversación se resumió para seguir: lo anterior ya no está en el contexto del agente. */
  | { kind: 'compacted'; label: string }
  | { kind: 'interrupted'; label: string }
  /** Un mensaje que llegó desde una sala de Jarvis. */
  | { kind: 'room'; label: string; from: string; seq: number | null; important: boolean; direct: boolean; text: string }
  /** Contexto que la herramienta le da al agente. No hay nada que contarle a la persona. */
  | { kind: 'context'; label: string };

export interface HumanMessage {
  /** Lo que escribió la persona, sin lo que pegó. */
  text: string;
  /** Lo escrito y lo pegado, en su orden. */
  parts: HumanPart[];
  attachments: HumanAttachment[];
  notes: HumanNote[];
}

export interface ReadOptions {
  /**
   * El texto puede venir recortado y con los saltos de línea aplanados: es una vista previa. Un
   * bloque que se abre y no se cierra se quita entonces hasta el final, aunque no vaya al principio.
   */
  preview?: boolean;
}

/** Los bloques que inyecta el arnés de un agente, por su etiqueta. Se quitan enteros. */
const HARNESS = [
  'system-reminder', 'environment_context', 'recommended_plugins', 'user_instructions',
  'user-prompt-submit-hook', 'session-start-hook', 'local-command-caveat', 'turn_aborted', 'teammate-message',
  'cross-session-message', 'agent-message', 'ide_opened_file', 'ide_selection', 'ide_diagnostics', 'new-diagnostics',
  'permissions instructions', 'app-context', 'apps_instructions', 'skills_instructions', 'plugins_instructions',
  'collaboration_mode', 'model_switch', 'personality_spec', 'subagent_notification', 'realtime_conversation',
  'post-tool-use-hook', 'mcp-resource-update', 'fork-boilerplate', 'conversation_summary',
];
const HARNESS_NAMES = HARNESS.map((name) => name.replace(/[-_ ]/g, '[-_ ]')).join('|');

/** Los avisos que Jarvis añade al final de cada petición. */
const JARVIS_NAMES = 'jarvis_(?:(?:canvas|room)_instructions|instrucciones|medios|whatsapp|agentes|sala|aviso)';

/** Todas las que se conocen: una vista previa puede cortar cualquiera por cualquier letra. */
const KNOWN_TAGS = [
  ...HARNESS, 'jarvis_canvas_instructions', 'jarvis_room_instructions', 'jarvis_medios', 'jarvis_whatsapp', 'jarvis_agentes', 'jarvis_sala', 'jarvis_aviso', 'jarvis_instrucciones', 'task-notification', 'pasted-content', 'pasted_content',
  'command-name', 'command-message', 'command-args', 'bash-input', 'bash-stdout', 'bash-stderr', 'local-command-stdout', 'local-command-stderr',
];

const squash = (text: string, max = 160): string => {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
};

const inner = (text: string, name: string): string | null =>
  new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}\\b[^>]*>`, 'i').exec(text)?.[1]?.trim() ?? null;

// ---- el contexto de una bifurcación -------------------------------------------

export const FORK_PROMPT_PREFIX = '[jarvis-fork-context-v1 length=';

/** El texto queda registrado en la sesión del agente, pero se oculta en la conversación de Jarvis. */
export function stripForkContext(value: string): string {
  const marker = `\n\n${FORK_PROMPT_PREFIX}`;
  let from = 0;
  for (;;) {
    const index = value.indexOf(marker, from);
    if (index < 0) return value;
    const header = value.slice(index + 2).match(/^\[jarvis-fork-context-v1 length=(\d+)\]\n/);
    if (header) {
      const start = index + 2 + header[0].length;
      if (value.length - start === Number(header[1])) return value.slice(0, index);
    }
    from = index + marker.length;
  }
}

/** El core aplana y recorta la vista previa; puede quedar sin el contenido completo. */
export function stripForkPreview(value: string): string {
  const marker = value.search(/\s\[jarvis-fork-context-v1 length=/);
  return marker < 0 ? value : value.slice(0, marker).trimEnd();
}

// ---- las piezas ----------------------------------------------------------------

const COMPACTED = /^\s*This session is being continued from a previous conversation/i;

/** Mensajes enteros que no escribió nadie, reconocibles por cómo empiezan. */
const WHOLE: Array<[RegExp, HumanNote]> = [
  [COMPACTED, { kind: 'compacted', label: 'La conversación se resumió para poder seguir' }],
  [/^\s*Caveat: The messages below/i, { kind: 'context', label: 'Aviso de la CLI' }],
  [/^\s*Base directory for this skill:/i, { kind: 'context', label: 'Instrucciones de una skill' }],
  [/^\s*# AGENTS\.md instructions\b/i, { kind: 'context', label: 'Instrucciones del proyecto' }],
  [/^\s*\[SYSTEM NOTIFICATION\b/i, { kind: 'context', label: 'Aviso del sistema' }],
  [/^\s*(?:Stop|SubagentStop|PreToolUse|PostToolUse) hook feedback:?/i, { kind: 'context', label: 'Aviso de un hook' }],
  [/^\s*<(?:skill|instructions)>/i, { kind: 'context', label: 'Instrucciones para el agente' }],
  [/^\s*Continue from where you left off\.\s*$/i, { kind: 'context', label: 'El agente retomó el trabajo' }],
];

const ROOM = /\[Sala de Jarvis:[^\]]*\]/;
const ROOM_HEAD = /^\[Sala de Jarvis:[^\]]*\]\s*(?:Rol de trabajo de este acceso[\s\S]*?)??(\[IMPORTANTE[^\]]*\]\s*)?De:\s+([\s\S]*?)\s+Mensaje #(\d+)([^:\n]*):\s*([\s\S]*)$/;
/** Lo que el receptor de la sala le explica al agente detrás del mensaje. */
const ROOM_TAIL = /\s+(?:Las reglas cambiaron \(versión|Tu rol cambió \(revisión|Cliente: python3|Para responder, lee las reglas con|Tablero: )[\s\S]*$/;

function readRoom(chunk: string): HumanNote {
  const match = ROOM_HEAD.exec(chunk);
  if (!match) return { kind: 'room', label: 'Mensaje de la Sala', from: 'la Sala', seq: null, important: false, direct: false, text: '' };
  const from = (match[2] ?? '').replace(/\s*\(ID:[^)]*\)\s*$/, '').trim() || 'la Sala';
  const text = (match[5] ?? '').replace(ROOM_TAIL, '').trim();
  return {
    kind: 'room', from: from === 'la propia sala' ? 'la Sala' : from, seq: Number(match[3]), text,
    important: Boolean(match[1]), direct: /dirigido a ti/.test(match[4] ?? ''),
    label: squash(`${from}: ${text}`),
  };
}

const TASK_STATUS: Record<string, string> = {
  completed: 'terminó', failed: 'falló', killed: 'se paró', stopped: 'se paró', running: 'sigue en marcha',
};

function readTask(block: string): HumanNote {
  const status = inner(block, 'status');
  const summary = inner(block, 'summary') ?? inner(block, 'event');
  const label = summary
    ? squash(summary
      .replace(/^Background command "([\s\S]*?)" completed(?: \(exit code (\d+)\))?\.?$/i, (_all, name: string, code?: string) => `${name}: terminó${code && code !== '0' ? ` con código ${code}` : ''}`)
      .replace(/^Background command "([\s\S]*?)" failed(?: with exit code (\d+))?\.?$/i, (_all, name: string, code?: string) => `${name}: falló${code ? ` con código ${code}` : ''}`)
      .replace(/^Agent "([\s\S]*?)" (?:completed|finished|came to rest)\.?$/i, (_all, name: string) => `${name}: terminó`))
    : `Una tarea en segundo plano ${TASK_STATUS[status ?? ''] ?? 'avisó'}`;
  return { kind: 'task', label, status };
}

/** El preámbulo con los ficheros que Jarvis dejó en la máquina para el agente. */
const ATTACHMENTS = /^\s*\[jarvis attachments\] The core staged these user-provided files on this execution host\.\r?\n(?:[^\n]*\n)*?(?=\s*\n|$)/i;

/**
 * Lee un mensaje guardado como «de la persona».
 *
 * Nunca lanza y nunca devuelve etiquetas de herramienta en `text`: lo que no se reconoce se queda
 * como texto, porque puede ser suyo.
 */
export function readMessage(input: string | null | undefined, { preview = false }: ReadOptions = {}): HumanMessage {
  const notes: HumanNote[] = [];
  const attachments: HumanAttachment[] = [];
  const empty = (): HumanMessage => ({ text: '', parts: [], attachments, notes });
  let rest = input ?? '';
  if (!rest.trim()) return empty();

  // Lo que no lleva ni un `<` ni un `[` ni empieza como un aviso conocido es texto, y es lo normal.
  rest = preview ? stripForkPreview(stripForkContext(rest)) : stripForkContext(rest);

  // 1. Lo pegado se aparta antes de limpiar: dentro puede haber de todo y es de la persona.
  const pastes: string[] = [];
  const hold = (text: string): string => { pastes.push(text.trim()); return `\n\u0000${pastes.length - 1}\u0000\n`; };
  rest = rest.replace(/<pasted[_-]content\b([^>]*)>([\s\S]*?)<\/pasted[_-]content\b[^>]*>/gi, (_all, _attrs, body: string) => hold(body));
  rest = rest.replace(/<pasted[_-]content\b[^>]*>([\s\S]*)$/i, (all, body: string, offset: number) =>
    (preview || offset === 0 || /\n\s*$/.test(rest.slice(0, offset)) ? hold(body) : all));
  rest = rest.replace(/<\/pasted[_-]content\b[^>]*(?:>|$)/gi, '');
  if (preview) rest = rest.replace(/<pasted[_-]?(?:content)?\b[^>]*$/i, '');

  // 2. Lo que se reconoce por su etiqueta y significa algo.
  rest = rest.replace(/(?:\[SYSTEM NOTIFICATION[^\]]*\]\s*)?<task-notification\b[^>]*>([\s\S]*?)(?:<\/task-notification\b[^>]*>|$)/gi, (_all, body: string) => {
    notes.push(readTask(body));
    return '';
  });
  rest = rest.replace(/<bash-input\b[^>]*>([\s\S]*?)(?:<\/bash-input>|$)/gi, (_all, body: string) => {
    notes.push({ kind: 'shell', label: squash(body) });
    return '';
  });
  rest = rest.replace(/(?:<bash-std(?:out|err)\b[^>]*>[\s\S]*?(?:<\/bash-std(?:out|err)>|$)\s*)+/gi, (block) => {
    notes.push({ kind: 'output', label: squash(block.replace(/<\/?bash-std(?:out|err)\b[^>]*>/gi, ' ')) || 'sin salida' });
    return '';
  });
  rest = rest.replace(/<local-command-std(?:out|err)\b[^>]*>([\s\S]*?)(?:<\/local-command-std(?:out|err)>|$)/gi, (_all, body: string) => {
    // eslint-disable-next-line no-control-regex -- los colores de la terminal empiezan justo por ese carácter
    notes.push({ kind: 'output', label: squash(body.replace(/\u001b\[[0-9;]*m/g, '')) || 'sin salida' });
    return '';
  });
  if (/<command-(?:name|message)\b/i.test(rest)) {
    const name = inner(rest, 'command-name') ?? inner(rest, 'command-message') ?? '';
    const args = inner(rest, 'command-args') ?? '';
    rest = rest.replace(/<command-(name|message|args)\b[^>]*>[\s\S]*?(?:<\/command-\1>|$)/gi, '');
    // `/model opus` es un ajuste; `/skill` con una frase detrás es una petición, y es de la persona.
    if (args.length >= 24) rest = `${name} ${args}\n${rest}`;
    else if (name) notes.push({ kind: 'command', label: squash(args ? `${name} ${args}` : name, 80) });
  }

  // 3. El arnés: bloques cerrados en cualquier parte; sin cerrar, sólo si abren el mensaje.
  rest = rest.replace(new RegExp(`<(${HARNESS_NAMES})\\b[^>]*>[\\s\\S]*?</\\1\\b[^>]*>`, 'gi'), (_all, name: string) => {
    if (/^environment/i.test(name)) notes.push({ kind: 'context', label: 'Entorno del agente' });
    return '';
  });
  // Restos: un cierre suelto o una etiqueta escapada. Una apertura suelta no se toca, que puede ser
  // alguien preguntando por ella.
  rest = rest.replace(new RegExp(`(?:&lt;/?|</)(?:${HARNESS_NAMES}|tools-used-before-summary)(?:&gt;|>)`, 'gi'), '');
  rest = rest.replace(/^\s*<environment_context>[\s\S]*?\n\s*\n/i, '');
  rest = rest.replace(new RegExp(`${preview ? '' : '^\\s*'}<(?:${HARNESS_NAMES})\\b[\\s\\S]*$`, 'i'), '');
  // La vista previa puede acabar en mitad de una etiqueta.
  if (preview) {
    const cut = /\s*<\/?([a-z_-]*)$/i.exec(rest);
    if (cut && KNOWN_TAGS.some((name) => name.startsWith(cut[1]!.toLowerCase()))) rest = rest.slice(0, cut.index);
  }
  // Los avisos de Jarvis van detrás de lo pedido: primero el que quedó cortado, luego los enteros.
  // En medio de una frase no se tocan, que ahí alguien habla de ellos.
  rest = rest.replace(new RegExp(`(?:^|\\s+)<(${JARVIS_NAMES})>(?![\\s\\S]*</\\1>)[\\s\\S]*$`, 'i'), '');
  rest = rest.replace(new RegExp(`(?:\\s*<(${JARVIS_NAMES})>[\\s\\S]*?</\\1>)+\\s*$`, 'i'), '');

  // El preámbulo de cuando el agente corre en el bastión y trabaja sobre otra máquina.
  rest = rest.replace(/^\s*\[jarvis\] You are running on the bastion[\s\S]*?it is not the target\.(?: This is a fresh session:[\s\S]*?need its history\.)?\s*/i, '')
    .replace(/^\s*\[jarvis\][^\n]*(?:\n|$)/i, '');

  // 4. Los adjuntos, que Jarvis anuncia delante.
  rest = rest.replace(/^\s+/, '').replace(ATTACHMENTS, (block) => {
    for (const line of block.split('\n')) {
      const match = /^\s*- "([^"]+)" \(([^,()]+),\s*(\d+) bytes\):/.exec(line);
      if (match) attachments.push({ name: match[1]!, mime: match[2]!, size: Number(match[3]) });
    }
    return '';
  });
  if (preview) {
    // Aplanado en una línea por el índice: el mismo preámbulo sin saltos, y quizá cortado.
    rest = rest.replace(/^\s*\[jarvis attachments\][\s\S]*?lost when the run ends\.\s*((?:- "[^"]+" \([^)]*\): \S+\s*)+)/i, (_all, list: string) => {
      for (const file of list.matchAll(/- "([^"]+)" \(([^,()]+),\s*(\d+) bytes\)/g)) {
        attachments.push({ name: file[1]!, mime: file[2]!, size: Number(file[3]) });
      }
      return '';
    }).replace(/^\s*\[jarvis attachments\][\s\S]*$/i, '');
  }
  // Las imágenes pegadas en la CLI dejan su marca en el texto; la imagen no viaja en el transcript.
  rest = rest.replace(/\[Image: (?:original|source)[^\]]*\]\s*/gi, '');
  rest = rest.replace(/\[Image #(\d+)\]\s*/gi, (_all, index: string) => {
    attachments.push({ name: `Imagen ${index}`, mime: 'image/*', size: null });
    return '';
  });

  rest = rest.replace(/^\s*\[Request interrupted by user[^\]]*\]\s*/i, () => {
    notes.push({ kind: 'interrupted', label: 'Interrumpiste al agente' });
    return '';
  });

  // 5. Lo que llega de una sala, que pueden ser varios mensajes seguidos.
  const room = ROOM.exec(rest);
  if (room && !rest.slice(0, room.index).replace(/^\s*(?:Stop hook feedback:|- |\[[^\]]*\]:?)\s*/i, '').trim()) {
    for (const chunk of rest.slice(room.index).split(/(?=\[Sala de Jarvis:)/)) notes.push(readRoom(chunk.trim()));
    return empty();
  }

  // 6. Mensajes enteros que no escribió nadie.
  for (const [pattern, note] of WHOLE) {
    if (!pattern.test(rest)) continue;
    notes.push(note);
    return empty();
  }
  // Una etiqueta compuesta que envuelve el mensaje entero es de una herramienta que aún no
  // conocemos: nadie escribe `<algo-asi>…</algo-asi>` a mano como mensaje.
  const unknown = /^\s*<([a-z]+(?:[-_][a-z]+)+)\b[^>]*>([\s\S]*)<\/\1\b[^>]*>\s*$/i.exec(rest);
  if (unknown) {
    notes.push({ kind: 'context', label: squash((unknown[2] ?? '').replace(/<[^>]*>/g, ' ')) || 'Aviso de la herramienta' });
    return empty();
  }

  const parts: HumanPart[] = [];
  // eslint-disable-next-line no-control-regex -- la marca con la que se apartó lo pegado
  rest.split(/\u0000(\d+)\u0000/).forEach((piece, index) => {
    const text = index % 2 ? pastes[Number(piece)] ?? '' : piece.replace(/\n{3,}/g, '\n\n').trim();
    if (text) parts.push({ kind: index % 2 ? 'paste' : 'text', text });
  });
  return {
    text: parts.filter((part) => part.kind === 'text').map((part) => part.text).join('\n\n'),
    parts, attachments, notes,
  };
}

/** ¿Este mensaje lo escribió —o lo pegó— una persona? */
export const isHuman = (message: HumanMessage): boolean => message.parts.length > 0 || message.attachments.length > 0;

/**
 * Lo escrito por la persona en una línea: títulos, listas y vistas previas.
 *
 * Si sólo pegó, vale lo pegado; si sólo adjuntó, el nombre de lo adjunto. `null` cuando no
 * escribió nada: mejor sin título que con una etiqueta de herramienta.
 */
export function humanLine(input: string | null | undefined, max = Number.POSITIVE_INFINITY): string | null {
  const message = readMessage(input, { preview: true });
  const flat = (message.text || message.parts.map((part) => part.text).join(' ')).replace(/\s+/g, ' ').trim();
  if (flat) return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
  const names = message.attachments.map((file) => file.name).join(', ');
  return names || null;
}

/**
 * Lo que un agente «dice» sin decir nada, o lo que dice la CLI por él.
 *
 * `silent` no se enseña; lo demás es un aviso y no una respuesta: pintarlo como si lo hubiera
 * contestado el agente hace creer que terminó.
 */
export function assistantNotice(text: string | null | undefined): { kind: 'silent' | 'limit' | 'api-error'; label: string } | null {
  const clean = (text ?? '').trim();
  if (!clean) return null;
  if (/^No response requested\.?$/i.test(clean) || /^\(no content\)$/i.test(clean)) return { kind: 'silent', label: '' };
  if (clean.length > 600) return null;
  const limit = /^You(?:'|’)ve hit your ([\w-]+(?: [\w-]+)?) limit(?:\s*[·∙•|-]\s*resets? (.+))?/i.exec(clean);
  if (limit || /^Claude (?:AI )?usage limit reached/i.test(clean)) {
    const when = limit?.[2]?.split('\n')[0]?.trim();
    return { kind: 'limit', label: `La cuenta llegó a su límite de uso${when ? `; se renueva ${when}` : ''}` };
  }
  if (/^API Error\b/i.test(clean)) return { kind: 'api-error', label: squash(clean, 240) };
  return null;
}
