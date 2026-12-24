/**
 * Una conversación, en turnos.
 *
 * Un turno es lo que pidió la persona y todo lo que vino después hasta que volvió a pedir algo.
 * Es la unidad que se pliega: plegado se lee «lo que pedí → lo último que contestó», y desplegado
 * es el hilo entero como siempre.
 *
 * Hay dos fuentes y se funden en una sola lista:
 *
 *  · el **transcript** de la sesión, que es lo que guarda la máquina: incluye lo que se habló
 *    desde la terminal sin pasar por Jarvis, pero sólo texto;
 *  · los **trabajos** lanzados desde Jarvis, que traen además la línea de eventos con lo que hizo
 *    el agente paso a paso.
 *
 * Un trabajo de Jarvis acaba también en el transcript —escribe en la misma sesión—, así que
 * pintarlos los dos sería ver cada turno dos veces. Cuando un turno del transcript es el de un
 * trabajo, gana el trabajo: dice lo mismo y además enseña el proceso.
 *
 * Sin React a propósito: es una función de datos a datos y se prueba sin navegador.
 */
import type { Run, TranscriptMessage } from '@jarvis/contracts';
import {
  assistantNotice, humanLine, isHuman, readMessage,
  type HumanAttachment, type HumanNote, type HumanPart,
} from '@jarvis/contracts/human-text';

export type PromptAttachment = HumanAttachment;
export type RoomNote = Extract<HumanNote, { kind: 'room' }>;

/** Lo que escribió la persona —con lo que pegó— y lo que adjuntó. */
export function parsePrompt(input: string): { text: string; parts: HumanPart[]; attachments: PromptAttachment[] } {
  const message = readMessage(input);
  return { text: textOf(message.parts), parts: message.parts, attachments: message.attachments };
}

const textOf = (parts: HumanPart[]): string => parts.map((part) => part.text).join('\n\n');

interface TurnBase {
  key: string;
  prompt: string | null;
  /** Lo mismo que `prompt`, separando lo escrito de lo pegado: se pintan distinto. */
  parts: HumanPart[];
  answer: string | null;
  attachments: PromptAttachment[];
  /** Mensajes de una sala que abrieron el turno: no los escribió quien mira, y se dice de quién son. */
  room?: RoomNote[];
}

export type Turn =
  | TurnBase & {
    kind: 'run';
    at: string;
    /** Texto de la transcripción vinculado al trabajo, cuando el índice lo conoce. */
    messages?: TranscriptMessage[];
    run: Run;
  }
  | TurnBase & {
    kind: 'transcript';
    at: string | null;
    messages: TranscriptMessage[];
  };

type TranscriptTurn = Extract<Turn, { kind: 'transcript' }>;

const ACTIVE = new Set(['queued', 'preparing', 'running', 'cancelling', 'waiting']);

const normalize = (text: string): string => text.replace(/\s+/g, ' ').trim().toLowerCase();

const isAnswer = (message: TranscriptMessage): boolean =>
  message.role === 'assistant' && message.kind === 'text' && message.text.trim().length > 0
  && assistantNotice(message.text) === null;

/** Lo que abre turno: algo que escribió la persona, o un mensaje de una sala al que el agente contesta. */
function opening(message: TranscriptMessage): { human: ReturnType<typeof readMessage> | null; room: RoomNote[] } | null {
  if (message.role !== 'user') return null;
  const read = readMessage(message.text);
  if (message.kind === 'text' && isHuman(read)) return { human: read, room: [] };
  const room = read.notes.filter((note): note is RoomNote => note.kind === 'room');
  return room.length ? { human: null, room } : null;
}

/** Parte el transcript en turnos. Lo que hay antes del primer mensaje propio es un turno sin pregunta. */
export function transcriptTurns(messages: TranscriptMessage[]): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  let current: TranscriptMessage[] = [];
  let head: ReturnType<typeof opening> = null;

  const close = (): void => {
    if (current.length === 0) return;
    const parts = head?.human?.parts ?? [];
    const answer = [...current].reverse().find(isAnswer)?.text ?? null;
    const at = current.find((message) => message.at)?.at ?? null;
    turns.push({
      kind: 'transcript', key: `t${turns.length}:${at ?? ''}`, at, prompt: textOf(parts) || null, parts, answer,
      attachments: head?.human?.attachments ?? [], messages: current,
      ...(head?.room.length ? { room: head.room } : {}),
    });
    current = [];
    head = null;
  };

  for (const message of messages) {
    // «No response requested.» y compañía: el agente cerró sin decir nada, y nada es lo que se enseña.
    if (message.role === 'assistant' && assistantNotice(message.text)?.kind === 'silent') continue;
    const opened = opening(message);
    // Contexto que la herramienta le da al agente, o un mensaje que al limpiarlo se queda en nada.
    if (message.role === 'user' && !opened && message.kind !== 'command' && message.kind !== 'command-output'
      && readMessage(message.text).notes.every((note) => note.kind === 'context')) continue;
    if (opened) {
      // Varios mensajes de sala seguidos son una sola entrega: el agente los contesta juntos.
      if (opened.room.length && head?.room.length && !current.some(isAnswer)) {
        head.room.push(...opened.room);
        current.push(message);
        continue;
      }
      close();
      head = opened;
    }
    current.push(message);
  }
  close();
  return turns;
}

/**
 * ¿Este turno del transcript es el de este trabajo?
 *
 * Por el texto, que es lo que de verdad los une: el trabajo guarda el principio de lo que se pidió
 * y el transcript lo guarda entero. Se compara el principio normalizado —espacios y mayúsculas
 * fuera— y se exige que el turno no sea anterior al trabajo, para que dos peticiones iguales en
 * días distintos no se crucen.
 */
function matches(turn: TranscriptTurn, run: Run): boolean {
  const asked = turn.prompt ? humanLine(turn.parts.some((part) => part.kind === 'text')
    ? turn.parts.filter((part) => part.kind === 'text').map((part) => part.text).join(' ') : turn.prompt) : null;
  const wanted = humanLine(run.promptPreview);
  if (!wanted) {
    // Se mandaron ficheros sin una palabra: los une la hora, que es lo único que tienen en común.
    if (asked || turn.attachments.length === 0 || !turn.at) return false;
    const delta = Date.parse(turn.at) - Date.parse(run.startedAt ?? run.createdAt);
    return delta >= -60_000 && delta <= 120_000;
  }
  if (!asked) return false;
  const a = normalize(asked);
  const b = normalize(wanted.replace(/…$/, ''));
  const probe = Math.min(80, a.length, b.length);
  if (probe < Math.min(4, b.length) || a.slice(0, probe) !== b.slice(0, probe)) return false;
  // Dos peticiones cortas que empiezan igual («sigue» y «sigue con el móvil») no son la misma.
  if (probe < 80 && a.length !== b.length) return false;
  if (!turn.at) return true;
  // Un minuto de margen: el reloj de la máquina y el del core no son el mismo.
  return Date.parse(turn.at) >= Date.parse(run.createdAt) - 60_000;
}

/** Lo que se sabe de lo pedido cuando el trabajo aún no llegó al transcript: su vista previa. */
function previewOf(run: Run): { parts: HumanPart[]; attachments: PromptAttachment[] } {
  const read = readMessage(run.promptPreview, { preview: true });
  return { parts: read.parts, attachments: read.attachments };
}

const runAnswer = (run: Run): string | null =>
  run.resultSummary ?? run.errorMessage ?? (run.errorCode ? `Error ${run.errorCode}` : null);

/** El core guarda de la respuesta de un trabajo los primeros 4000 caracteres: `apps/core/src/runs/service.ts`. */
export const RESULT_SUMMARY_MAX = 4000;

/**
 * La respuesta del turno, sólo si está entera: es lo que copia la tarjeta plegada.
 *
 * La de un trabajo es su `resultSummary`, que llega cortado cuando la respuesta era larga. Copiar
 * media respuesta sin avisar es peor que no ofrecerlo: en ese caso se copia desde dentro del
 * turno, donde está el texto completo del evento.
 */
export function fullAnswer(turn: Turn): string | null {
  if (!turn.answer?.trim()) return null;
  if (turn.kind === 'run' && turn.answer.length >= RESULT_SUMMARY_MAX) return null;
  return turn.answer;
}

/**
 * Los turnos de una sesión, del más antiguo al más reciente.
 *
 * `runs` puede venir en cualquier orden; el transcript, en el suyo, que es el cronológico.
 */
export function buildTurns(messages: TranscriptMessage[], runs: Run[]): Turn[] {
  const fromTranscript = transcriptTurns(messages);
  const used = new Set<number>();
  const result: Array<{ turn: Turn; time: number; order: number }> = [];

  const ordered = [...runs].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  const runTurns = new Map<number, Run>();
  const loose: Run[] = [];
  for (const run of ordered) {
    const index = fromTranscript.findIndex((turn, position) => !used.has(position) && matches(turn, run));
    if (index >= 0) {
      used.add(index);
      runTurns.set(index, run);
    } else {
      loose.push(run);
    }
  }

  // El transcript marca el orden; un turno sin hora hereda la del anterior.
  let lastTime = 0;
  fromTranscript.forEach((turn, index) => {
    const time = turn.at ? Date.parse(turn.at) : lastTime;
    lastTime = time;
    const run = runTurns.get(index);
    const entry: Turn = run
      ? {
        kind: 'run', key: `r${run.id}`, at: run.createdAt, prompt: turn.prompt, parts: turn.parts,
        answer: runAnswer(run) ?? turn.answer, attachments: turn.attachments, messages: turn.messages, run,
      }
      : turn;
    result.push({ turn: entry, time, order: index });
  });

  for (const run of loose) {
    // Un trabajo en marcha es el turno actual: va al final aunque su hora sea anterior a la del
    // último mensaje del transcript, que es lo que lo dejaba arriba de lo que acababa de pedirse.
    const current = ACTIVE.has(run.status);
    const { parts, attachments } = previewOf(run);
    result.push({
      turn: { kind: 'run', key: `r${run.id}`, at: run.createdAt, prompt: textOf(parts) || null, parts, answer: runAnswer(run), attachments, run },
      time: current ? Number.MAX_SAFE_INTEGER : Date.parse(run.createdAt),
      order: Number.MAX_SAFE_INTEGER,
    });
  }

  return result
    .sort((a, b) => (a.time - b.time) || (a.order - b.order))
    .map((entry) => entry.turn);
}

/**
 * Una línea de texto, sin saltos ni espacios de más, para las tarjetas plegadas.
 *
 * Quita también lo más visible del markdown —comillas de código, negritas, almohadillas de
 * encabezado—: plegado se lee como frase, y los signos sueltos estorbaban más que ayudaban.
 */
export function oneLine(text: string | null | undefined, max = 220): string {
  const flat = (text ?? '')
    .replace(/```[a-z0-9+#._-]*\n?/gi, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
