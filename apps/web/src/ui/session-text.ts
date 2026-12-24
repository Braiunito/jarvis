/**
 * El texto de una sesión para una lista: una línea, y sólo si la escribió alguien.
 *
 * Las vistas previas del índice llegan aplanadas y a veces cortadas en mitad de un bloque
 * inyectado. Quien sabe leerlas es `human-text`, el mismo que usa el core; aquí sólo se añade lo
 * que es propio de las listas: el texto con el que se conecta una sesión a una sala no titula nada.
 */
import type { TranscriptMessage } from '@jarvis/contracts';
import { assistantNotice, humanLine } from '@jarvis/contracts/human-text';

const ROOM_SETUP = /^\s*quiero conectar esta sesi[oó]n a mi sala(?: de m[aá]quinas)?\b/i;

export function sessionText(value: string | null | undefined): string | null {
  const line = humanLine(value);
  return line && !ROOM_SETUP.test(line) ? line : null;
}

/** Prefer the most recent actual question, falling back to an assistant response. */
export function latestSessionText(messages: TranscriptMessage[]): string | null {
  for (const role of ['user', 'assistant'] as const) {
    for (const message of [...messages].reverse()) {
      if (message.role !== role || message.kind !== 'text') continue;
      if (role === 'assistant' && assistantNotice(message.text)) continue;
      const text = sessionText(message.text);
      if (text) return text;
    }
  }
  return null;
}
