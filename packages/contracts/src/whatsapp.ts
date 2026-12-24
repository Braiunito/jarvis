/**
 * WhatsApp en la casa: cuentas vinculadas como un dispositivo más, sólo para leer.
 *
 * Por ley (ADR-0011) Jarvis no envía, no reacciona y no marca nada como leído. Lo que sale de
 * aquí es texto de otras personas, así que se enseña y se le da a la IA como dato, nunca como orden.
 */
import type { AiEngineChoice } from './ai.js';

/**
 * `linked`: abierta. `connecting`: a medias. `offline`: vinculada, pero sin conexión ahora.
 * `unlinked`: hay que escanear el código, porque es nueva o porque el teléfono la quitó.
 */
export type WhatsappLinkState = 'linked' | 'connecting' | 'offline' | 'unlinked';

export interface WhatsappAccount {
  id: string;
  /** El que le puso la persona: «Personal», «Trabajo». */
  name: string;
  state: WhatsappLinkState;
  phone: string | null;
  createdAt: string;
}

export interface WhatsappState {
  /** Este despliegue tiene el servicio puesto. */
  configured: boolean;
  /** Y contesta. Si no, `accounts` trae los nombres con su último estado desconocido. */
  available: boolean;
  accounts: WhatsappAccount[];
}

/** Para vincular: el código que se escanea, o el que se escribe en el teléfono. */
export interface WhatsappLinkCode {
  /** La imagen, como `data:image/png`. */
  qr: string | null;
  code: string | null;
  expiresInSeconds: number;
}

export type WhatsappChatKind = 'person' | 'group' | 'channel';

export interface WhatsappChat {
  jid: string;
  name: string;
  kind: WhatsappChatKind;
  archived: boolean;
  lastAt: string | null;
  /** El último mensaje en una línea. */
  preview: string | null;
}

export interface WhatsappChatPage { chats: WhatsappChat[]; nextOffset: number | null }

export type WhatsappMediaKind = 'image' | 'video' | 'audio' | 'document' | 'sticker' | 'other';

export interface WhatsappMessage {
  id: string;
  at: string;
  mine: boolean;
  sender: string;
  text: string;
  /** A qué mensaje contesta, si se sabe. */
  replyTo: string | null;
  reactions: string[];
  media: { kind: WhatsappMediaKind; name: string | null; bytes: number | null } | null;
  /** Una llamada: no trae texto ni fichero. */
  call: boolean;
}

/** Del más nuevo al más viejo. */
export interface WhatsappMessagePage { chat: WhatsappChat; messages: WhatsappMessage[]; total: number; nextOffset: number | null }

/** El fichero se baja del teléfono o de WhatsApp antes de poder abrirlo: `ready: false` es «vuelve a preguntar». */
export interface WhatsappFile { ready: boolean; url: string | null }

export const WHATSAPP_NAME_MAX = 60;
export const WHATSAPP_EXTRACT_CHATS_MAX = 10;
export const WHATSAPP_INSTRUCTION_MAX = 4000;

export interface WhatsappExtractRequest {
  chats: string[];
  /** Qué se quiere sacar, con palabras. */
  instruction: string;
  /** Desde cuándo y hasta cuándo, en ISO. Sin ellos, todo lo guardado. */
  from?: string;
  to?: string;
  /** Leer también los PDF que se mandaron. */
  documents?: boolean;
  engine?: AiEngineChoice;
  /** La zona de quien pregunta: «ayer» y las horas dependen de ella. */
  timeZone?: string;
}

/** Con qué se hizo una respuesta, para saber de qué fiarse. */
export interface WhatsappReading {
  messages: number;
  documents: number;
  /** PDF que no se pudieron leer: escaneados, demasiado grandes o ya no disponibles. */
  unread: string[];
  /** Había más de lo que cabe: se leyó lo más reciente. */
  truncated: boolean;
  from: string | null;
  to: string | null;
}
