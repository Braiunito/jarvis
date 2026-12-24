/**
 * La IA de la casa: las suscripciones que ya están abiertas en el bastión, usadas para cosas pequeñas.
 *
 * Una tarea de éstas no es un trabajo ni una sesión: no se guarda, no sale en ninguna lista y vive en
 * memoria lo justo para recoger la respuesta.
 */
import type { Run } from './runs.js';
import type { SessionRef, SessionSummary } from './sessions.js';
import type { WhatsappReading } from './whatsapp.js';

export const AI_ENGINES = ['claude', 'codex', 'opencode'] as const;
export type AiEngineId = (typeof AI_ENGINES)[number];
/** `auto`: Claude o Codex, la que más cuota tenga, y si falla, la otra. OpenCode sólo si se elige. */
export type AiEngineChoice = AiEngineId | 'auto';

export interface AiEngine {
  id: AiEngineId;
  /** Está instalada donde se usa. Que tenga la sesión abierta sólo se sabe al preguntarle. */
  available: boolean;
  /** Lo que queda de su ventana más apretada; `null` si no se sabe. */
  remainingPercent: number | null;
}

export interface AiSettings {
  engine: AiEngineChoice;
  /** Poner nombre sin que nadie lo pida a cada trabajo que termina y a su sesión. */
  autoNames: boolean;
}

export interface AiState { host: string; engines: AiEngine[]; settings: AiSettings }

export interface AiNamesRequest { engine?: AiEngineChoice; sessions?: SessionRef[]; runs?: string[] }
export interface AiSearchRequest { engine?: AiEngineChoice; query: string; scope: 'sessions' | 'runs' }
export interface AiPolishRequest { engine?: AiEngineChoice; text: string }

/** El modo efímero. La conversación la tiene el navegador y viaja entera: el core no la recuerda. */
export interface AiQuickMessage { role: 'user' | 'assistant'; text: string }
export interface AiQuickRequest {
  engine?: AiEngineChoice;
  messages: AiQuickMessage[];
  /** La de quien pregunta: «hoy» y «ahora» son los suyos y no los del servidor. */
  timeZone?: string;
}
/** Lo más largo que puede ser una pregunta. */
export const QUICK_MAX_CHARS = 12_000;

/** Cuántas cosas se pueden nombrar de una vez. */
export const AI_NAMES_MAX = 300;

export interface AiNameChange {
  kind: 'session' | 'run';
  /** El trabajo, o `máquina|agente|sesión`. */
  key: string;
  before: string | null;
  after: string;
}

export interface AiMatch { why: string; session?: SessionSummary; run?: Run }

export interface AiJob {
  id: string;
  kind: 'names' | 'search' | 'polish' | 'whatsapp' | 'quick';
  status: 'running' | 'completed' | 'failed';
  /** Quién contestó; mientras tanto, a quién se le está preguntando. */
  engine: AiEngineId | null;
  done: number;
  total: number;
  error?: string;
  names?: {
    changes: AiNameChange[];
    /** Las que nombró una persona: no se tocan. */
    kept: number;
    /** Las que se quedaron igual: sin material para nombrarlas, o su tanda falló. */
    skipped: number;
    undone?: boolean;
  };
  matches?: AiMatch[];
  whatsapp?: WhatsappReading;
  text?: string;
}
