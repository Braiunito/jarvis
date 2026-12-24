/**
 * WhatsApp por HTTP: leer y bajar ficheros. No hay ninguna ruta que envíe, por ley (ADR-0011).
 *
 * Aquí sólo entra quien inició sesión con su cuenta. El modo de pruebas deja pasar a cualquiera de la
 * red de casa, y eso vale para mirar trabajos pero no para leer las conversaciones de una persona.
 */
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { JarvisError, type WhatsappExtractRequest } from '@jarvis/contracts';
import { isChoice } from '../ai/service.js';
import { identityOf } from '../app.js';
import type { CoreServices } from '../services.js';

/** Lo que el navegador puede enseñar sin riesgo. Lo demás se descarga, diga lo que diga quien lo mandó. */
const SHOWN = /^(?:image\/(?:jpeg|png|webp|gif)|video\/(?:mp4|webm|3gpp)|audio\/(?:ogg|mpeg|mp4|aac|amr|wav))$/;

export function registerWhatsappRoutes(app: FastifyInstance, { ai, whatsapp, whatsappReader: reader }: CoreServices): void {
  const who = (request: FastifyRequest): string => {
    const { username, signedIn } = identityOf(request);
    if (!signedIn) throw new JarvisError('LOGIN_REQUIRED', 'Para ver WhatsApp hay que entrar con tu cuenta en este dispositivo.', { retryable: false });
    return username;
  };
  const params = (request: FastifyRequest): Record<string, string> => request.params as Record<string, string>;
  const query = (request: FastifyRequest): Record<string, string | undefined> => (request.query ?? {}) as Record<string, string | undefined>;
  const body = (request: FastifyRequest): Record<string, unknown> => (request.body ?? {}) as Record<string, unknown>;
  const offset = (request: FastifyRequest): number => Math.max(0, Math.trunc(Number(query(request)['offset']) || 0));
  const base = '/api/whatsapp/accounts/:id';

  // Son conversaciones: que no se queden en ninguna caché por el camino.
  const send = (reply: FastifyReply, value: unknown): FastifyReply => reply.header('cache-control', 'no-store').send(value);

  app.get('/api/whatsapp', async (request, reply) => send(reply, await whatsapp.state(who(request))));
  app.post('/api/whatsapp/accounts', async (request, reply) => send(reply.code(201), { account: whatsapp.create(who(request), body(request)['name']) }));
  app.patch(base, async (request, reply) => { whatsapp.rename(who(request), params(request)['id']!, body(request)['name']); return reply.code(204).send(); });
  app.delete(base, async (request, reply) => { await whatsapp.remove(who(request), params(request)['id']!); return reply.code(204).send(); });
  app.post(`${base}/link`, async (request, reply) => send(reply, await whatsapp.link(who(request), params(request)['id']!, body(request)['phone'])));
  app.post(`${base}/reconnect`, async (request, reply) => { await whatsapp.reconnect(who(request), params(request)['id']!); return reply.code(204).send(); });

  app.get(`${base}/chats`, async (request, reply) => send(reply, await whatsapp.chats(who(request), params(request)['id']!, {
    q: query(request)['q'] ?? '', offset: offset(request), archived: query(request)['archived'] === '1',
  })));
  app.get(`${base}/chats/:jid/messages`, async (request, reply) => send(reply, await whatsapp.messages(who(request), params(request)['id']!, params(request)['jid']!, {
    offset: offset(request), files: query(request)['files'] === '1',
  })));
  app.get(`${base}/chats/:jid/text`, async (request, reply) => {
    const text = await reader.text(who(request), params(request)['id']!, params(request)['jid']!, query(request)['timeZone']);
    return send(reply.type('text/plain; charset=utf-8').header('content-disposition', disposition('conversación de WhatsApp.txt')), text);
  });

  app.post(`${base}/file`, async (request, reply) => {
    const { chat, message, name } = body(request);
    return send(reply, await whatsapp.file(who(request), params(request)['id']!, String(chat), String(message), name));
  });
  app.get(`${base}/file`, async (request, reply) => {
    const { chat = '', message = '', name = 'fichero', view } = query(request);
    const range = request.headers.range;
    const file = await whatsapp.open(who(request), params(request)['id']!, chat, message, typeof range === 'string' ? range : undefined);
    const type = (file.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    const shown = view === '1' && SHOWN.test(type);
    reply.code(file.status)
      .header('content-type', shown || type === 'application/pdf' ? type : 'application/octet-stream')
      .header('content-disposition', shown ? 'inline' : disposition(name))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, no-store');
    for (const header of ['content-length', 'content-range', 'accept-ranges']) {
      const value = file.headers.get(header);
      if (value) reply.header(header, value);
    }
    return reply.send(file.body ? Readable.fromWeb(file.body as ReadableStream) : null);
  });

  app.post(`${base}/extract`, async (request, reply) => {
    const wanted = body(request) as Partial<WhatsappExtractRequest>;
    const engine = wanted.engine ?? ai.settings().engine;
    if (!isChoice(engine)) throw new JarvisError('BAD_REQUEST', 'No hay ninguna IA con ese nombre.');
    return reply.code(202).send({ id: reader.start(who(request), params(request)['id']!, wanted, engine) });
  });
  app.get('/api/whatsapp/jobs/:id', async (request, reply) => {
    const job = ai.job(params(request)['id']!, who(request));
    if (job.kind !== 'whatsapp') throw new JarvisError('NOT_FOUND', 'Eso ya no está disponible.');
    return send(reply, { job });
  });
}

/** El nombre que trae el fichero lo puso quien lo mandó: sin rutas ni saltos, y entero en UTF-8. */
function disposition(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069/\\]/g, ' ').trim().slice(0, 150) || 'fichero';
  const plain = clean.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["%]/g, '') || 'fichero';
  return `attachment; filename="${plain}"; filename*=UTF-8''${encodeURIComponent(clean).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`;
}
