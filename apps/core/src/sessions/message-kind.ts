/**
 * Qué es cada línea de un transcript.
 *
 * Una sesión de CLI no son sólo mensajes: dentro van los comandos que la persona teclea (`/model`,
 * `/clear`), su salida, y todo lo que el agente se inyecta a sí mismo. Llega con `role: "user"`
 * porque así lo guarda el fichero de sesión, y sin clasificarlo se lee `<command-name>/model…` como
 * si alguien lo hubiera escrito, y el titulador acaba llamando a la sesión «/model model».
 *
 * Quien sabe separar una cosa de otra es `human-text` (contracts), que es lo mismo que usa la
 * interfaz: aquí sólo se traduce a las clases del contrato.
 */
import { isHuman, readMessage } from '@jarvis/contracts';

export type MessageKind = 'text' | 'command' | 'command-output' | 'note';

export interface ClassifiedMessage {
  kind: MessageKind;
  /** Forma corta y legible para lo que no es texto de la persona. */
  label: string | null;
}

export function classifyMessage(text: string): ClassifiedMessage {
  const message = readMessage(text);
  if (isHuman(message)) return { kind: 'text', label: null };
  const note = message.notes[0];
  if (!note) return { kind: 'note', label: null };
  if (note.kind === 'command') return { kind: 'command', label: note.label };
  if (note.kind === 'output') return { kind: 'command-output', label: note.label };
  return { kind: 'note', label: note.label };
}

/** Lo que de verdad escribió una persona, que es lo único con lo que se puede titular. */
export const isSubstantive = (text: string): boolean => classifyMessage(text).kind === 'text';
