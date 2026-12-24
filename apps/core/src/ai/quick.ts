/**
 * El modo efímero: una charla rápida que no deja nada.
 *
 * Aquí no hay conversación. La tiene el navegador, en memoria, y la manda entera con cada pregunta; el core
 * la pasa por la entrada de la CLI y no la escribe en la base, ni en un registro, ni en un fichero. La
 * respuesta espera en memoria a que la recojan, y entonces se borra.
 */
import { JarvisError, QUICK_MAX_CHARS, type AiEngineChoice, type AiQuickMessage } from '@jarvis/contracts';
import type { AiService } from './service.js';

/** Lo que se manda de lo ya hablado. De una charla larga se olvida el principio. */
const MAX_HISTORY = 40_000;
const MAX_MESSAGES = 200;
/** Si nadie viene a por la respuesta, tampoco se queda. */
export const QUICK_TTL = 10 * 60_000;

/** Qué día y hora es donde está la persona. Una zona que no existe se queda en la del servidor. */
export function nowIn(timeZone: unknown, date = new Date()): string {
  const format = (zone?: string): string => date.toLocaleString('es-ES', { dateStyle: 'full', timeStyle: 'short', ...(zone ? { timeZone: zone } : {}) });
  try { return format(typeof timeZone === 'string' ? timeZone : undefined); } catch { return format(); }
}

export const quickSystem = (now: string): string => `Eres Jarvis en modo efímero: una charla rápida y casual que no se guarda.
Contesta en el idioma de la persona, directo y breve; alárgate sólo si te lo piden. Usa Markdown cuando ayude.
Ahora es ${now}. Si puedes buscar en internet, hazlo sólo cuando la respuesta dependa de algo actual, y di de dónde sale. Si no puedes, dilo en vez de adivinar.
No tienes acceso a máquinas, ficheros, sesiones ni chats: si te piden trabajar sobre algo así, di que para eso hay que abrir una sesión.`;

export function readQuick(value: unknown): AiQuickMessage[] {
  if (!Array.isArray(value) || !value.length || value.length > MAX_MESSAGES) throw new JarvisError('BAD_REQUEST', 'No hay ninguna pregunta.');
  const messages = value.map((entry: unknown): AiQuickMessage => {
    const { role, text } = (entry ?? {}) as Partial<AiQuickMessage>;
    if ((role !== 'user' && role !== 'assistant') || typeof text !== 'string' || !text.trim()) throw new JarvisError('BAD_REQUEST', 'La conversación no se entiende.');
    return { role, text: text.trim() };
  });
  const last = messages.at(-1)!;
  if (last.role !== 'user') throw new JarvisError('BAD_REQUEST', 'No hay ninguna pregunta.');
  if (last.text.length > QUICK_MAX_CHARS) throw new JarvisError('BAD_REQUEST', `La pregunta es demasiado larga: ${QUICK_MAX_CHARS} caracteres como mucho.`);
  return messages;
}

export function quickPrompt(messages: AiQuickMessage[]): string {
  const question = messages.at(-1)!.text;
  const said: string[] = [];
  let size = 0;
  for (const message of messages.slice(0, -1).reverse()) {
    const line = `${message.role === 'user' ? 'Persona' : 'Tú'}: ${message.text}`;
    size += line.length;
    if (size > MAX_HISTORY) break;
    said.unshift(line);
  }
  return said.length ? `<conversacion>\n${said.join('\n\n')}\n</conversacion>\n\nSigue la conversación contestando a esto:\n${question}` : question;
}

export function startQuick(ai: AiService, owner: string, { engine, messages, timeZone }: { engine: AiEngineChoice; messages: unknown; timeZone: unknown }): string {
  const prompt = quickPrompt(readQuick(messages));
  return ai.start(owner, 'quick', async (job) => {
    job.total = 1;
    job.text = (await ai.ask(prompt, engine, { chat: quickSystem(nowIn(timeZone)), onEngine: (id) => { job.engine = id; } })).trim();
    job.done = 1;
  }, QUICK_TTL);
}
