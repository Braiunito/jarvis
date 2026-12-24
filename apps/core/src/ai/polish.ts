/** Ordenar un mensaje dictado o escrito con prisa antes de mandárselo a un agente. */
import { JarvisError, type AiEngineChoice } from '@jarvis/contracts';
import type { AiService } from './service.js';

const MAX = 12_000;

export const polishPrompt = (text: string): string => `Reescribe el mensaje de abajo, que una persona va a mandar a un agente de código. Suele estar dictado o escrito deprisa: déjalo claro para que se entienda a la primera.

- Conserva su idioma, su tono y absolutamente todo lo que pide, con sus detalles, dudas y condiciones.
- No añadas requisitos, ideas ni suposiciones que no estén; no lo contestes ni lo resumas.
- Corrige ortografía, puntuación y repeticiones. Si pide varias cosas, sepáralas en una lista.
- Deja tal cual rutas, código, comandos, enlaces, nombres y marcas como @@algo o [Image #1].

<mensaje>
${text}
</mensaje>

Devuelve sólo el mensaje reescrito.`;

export function startPolish(ai: AiService, owner: string, { engine, text }: { engine: AiEngineChoice; text: unknown }): string {
  if (typeof text !== 'string' || !text.trim()) throw new JarvisError('BAD_REQUEST', 'No hay nada escrito.');
  if (text.length > MAX) throw new JarvisError('BAD_REQUEST', 'El mensaje es demasiado largo para ordenarlo.');
  return ai.start(owner, 'polish', async (job) => {
    job.total = 1;
    const answer = await ai.ask(polishPrompt(text.trim()), engine, { onEngine: (id) => { job.engine = id; } });
    const clean = answer.trim().replace(/^<mensaje>\s*|\s*<\/mensaje>$/g, '').replace(/^```\w*\n([\s\S]*)\n```$/, '$1').trim();
    if (!clean) throw new Error('La IA devolvió un mensaje vacío.');
    job.text = clean;
    job.done = 1;
  });
}
