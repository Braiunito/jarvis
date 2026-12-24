/**
 * De mensajes a texto que se puede leer, y ese texto en trozos que caben en una pregunta.
 *
 * El formato separa lo que dijo cada quien de lo que alguien quiera colar: las líneas de un mensaje
 * largo van sangradas, así que un mensaje que imite «10:23 Marta: acepto» no pasa por uno de Marta.
 */
import type { WhatsappChat, WhatsappMediaKind, WhatsappMessage } from '@jarvis/contracts';

const MEDIA: Record<WhatsappMediaKind, string> = { image: 'foto', video: 'vídeo', audio: 'audio', document: 'documento', sticker: 'sticker', other: 'fichero' };
const QUOTE = 80;

const oneLine = (text: string, max: number): string => {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/** El mensaje en pocas palabras, para la lista de chats. */
export function preview(message: WhatsappMessage, kind: WhatsappChat['kind']): string {
  const what = message.call ? 'Llamada' : message.media ? [capital(MEDIA[message.media.kind]), message.text || message.media.name].filter(Boolean).join(': ') : message.text;
  const who = message.mine ? 'Tú: ' : kind === 'group' ? `${message.sender}: ` : '';
  return oneLine(who + (what || 'Mensaje'), 120);
}
const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

export interface Line { day: string; text: string }

export interface TranscriptOptions {
  timeZone: string;
  /** El texto de los documentos que se pudieron leer, por identificador de mensaje. */
  documents?: ReadonlyMap<string, string>;
  /** Con qué se pide cada fichero, si quien lee puede pedirlos. */
  file?: (message: WhatsappMessage) => string;
}

/** Una línea por mensaje, del más viejo al más nuevo. */
export function lines(messages: readonly WhatsappMessage[], { timeZone, documents, file }: TranscriptOptions): Line[] {
  const day = new Intl.DateTimeFormat('es', { timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  const time = new Intl.DateTimeFormat('es', { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const byId = new Map(messages.map((message) => [message.id, message]));
  return messages.map((message) => {
    const at = new Date(message.at);
    const quoted = message.replyTo ? byId.get(message.replyTo) : undefined;
    const parts = [
      quoted ? `(responde a «${oneLine(quoted.text || (quoted.media ? MEDIA[quoted.media.kind] : ''), QUOTE)}»)` : '',
      message.call ? '[llamada]' : '',
      message.media ? `[${MEDIA[message.media.kind]}${message.media.name ? `: ${oneLine(message.media.name, 120)}` : ''}${file ? `; fichero ${file(message)}` : ''}]` : '',
      message.text.trim(),
    ].filter(Boolean).join(' ');
    const read = documents?.get(message.id);
    const body = read ? `${parts}\nTexto del documento:\n${read}` : parts;
    return { day: day.format(at), text: `${time.format(at)} ${message.mine ? 'Yo' : oneLine(message.sender, 60)}: ${body.replace(/\r?\n/g, '\n    ')}` };
  });
}

export const heading = (chat: Pick<WhatsappChat, 'name' | 'kind'>): string =>
  `### ${{ person: 'Chat con', group: 'Grupo', channel: 'Canal' }[chat.kind]} ${oneLine(chat.name, 100)}`;

/** Una conversación entera, con el día delante cada vez que cambia. */
export function conversation(chat: Pick<WhatsappChat, 'name' | 'kind'>, all: readonly Line[]): string {
  return pack([{ chat, lines: all }], Infinity)[0] ?? heading(chat);
}

/**
 * Reparte conversaciones en trozos de hasta `max` caracteres sin partir un mensaje, salvo que uno solo
 * no quepa. Cada trozo repite de qué chat y de qué día es, porque se lee sin los demás.
 */
export function pack(chats: ReadonlyArray<{ chat: Pick<WhatsappChat, 'name' | 'kind'>; lines: readonly Line[] }>, max: number): string[] {
  const chunks: string[] = [];
  let current = '';
  for (const { chat, lines: all } of chats) {
    let title = `${heading(chat)}\n`;
    let day = '';
    for (const line of all) {
      const text = line.text.length > max / 2 ? `${line.text.slice(0, max / 2)}… [recortado]` : line.text;
      const piece = (): string => `${title ? `${current ? '\n' : ''}${title}` : ''}${line.day === day ? '' : `\n${line.day}\n`}${text}\n`;
      if (current && current.length + piece().length > max) {
        chunks.push(current);
        current = '';
        title = `${heading(chat)}\n`;
        day = '';
      }
      current += piece();
      title = '';
      day = line.day;
    }
  }
  if (current) chunks.push(current);
  return chunks;
}
