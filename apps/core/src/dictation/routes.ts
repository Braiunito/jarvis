/**
 * El dictado, de paso: el audio entra, se le da al servicio de al lado y vuelve el texto.
 *
 * Ni uno ni otro se guardan ni se apuntan. Lo que se diga al micrófono sólo queda si quien habla lo manda.
 */
import type { FastifyInstance } from 'fastify';
import { DICTATION_MAX_SECONDS, DICTATION_RATE, JarvisError, type DictationState, type DictationText } from '@jarvis/contracts';
import type { CoreServices } from '../services.js';

const MAX_BYTES = DICTATION_MAX_SECONDS * DICTATION_RATE * 2;
/** Con el modelo apagado hay que cargarlo antes de escuchar: unos segundos, no un minuto. */
const ANSWER_MS = 60_000;

export function registerDictationRoutes(app: FastifyInstance, { config }: CoreServices): void {
  const base = config.dictationUrl.replace(/\/+$/, '');
  const off = (): never => { throw new JarvisError('UPSTREAM_UNAVAILABLE', 'Este Jarvis no tiene puesto el dictado.', { retryable: false }); };

  app.get('/api/dictation', async (_request, reply) => reply.send({ available: Boolean(base) } satisfies DictationState));

  /** Se llama al abrir el micrófono: el modelo se carga mientras se dice la primera frase. */
  app.post('/api/dictation/warm', async (_request, reply) => {
    if (!base) off();
    await ask(`${base}/warm`, { method: 'POST' }, 5_000);
    return reply.code(202).send({ ok: true });
  });

  app.post('/api/dictation', async (request, reply) => {
    if (!base) off();
    const audio = await readAudio(request.body);
    const response = await ask(`${base}/transcribe`, { method: 'POST', body: audio, headers: { 'content-type': 'application/octet-stream' } }, ANSWER_MS);
    const { text } = (await response.json()) as DictationText;
    return reply.send({ text } satisfies DictationText);
  });
}

async function readAudio(body: unknown): Promise<Uint8Array<ArrayBuffer>> {
  if (!body || typeof (body as { pipe?: unknown }).pipe !== 'function') {
    throw new JarvisError('BAD_REQUEST', 'El audio va como application/octet-stream.', { retryable: false });
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of body as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new JarvisError('PAYLOAD_TOO_LARGE', `Una frase no puede pasar de ${DICTATION_MAX_SECONDS} segundos.`, { retryable: false });
    chunks.push(chunk);
  }
  if (!size || size % 2) throw new JarvisError('BAD_REQUEST', 'Ese audio no se puede leer.', { retryable: false });
  return new Uint8Array(Buffer.concat(chunks));
}

async function ask(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  let response: Response;
  try { response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) }); }
  catch (error) {
    const slow = error instanceof Error && error.name === 'TimeoutError';
    throw new JarvisError('UPSTREAM_UNAVAILABLE', slow ? 'El dictado tardó demasiado en contestar.' : 'El dictado no contesta.', { retryable: true });
  }
  if (!response.ok) throw new JarvisError('UPSTREAM_UNAVAILABLE', 'El dictado no ha podido con ese audio.', { retryable: response.status >= 500 });
  return response;
}
