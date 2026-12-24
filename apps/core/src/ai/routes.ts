import type { FastifyInstance } from 'fastify';
import { JarvisError, type AiEngineChoice, type AiNamesRequest, type AiPolishRequest, type AiQuickRequest, type AiSearchRequest, type AiSettings, type SessionRef } from '@jarvis/contracts';
import { identityOf } from '../app.js';
import type { CoreServices } from '../services.js';
import { startPolish } from './polish.js';
import { startQuick } from './quick.js';
import { isChoice } from './service.js';

export function registerAiRoutes(app: FastifyInstance, { ai, naming, finder }: CoreServices): void {
  const engineOf = (value: unknown): AiEngineChoice => {
    if (value === undefined) return ai.settings().engine;
    if (!isChoice(value)) throw new JarvisError('BAD_REQUEST', 'No hay ninguna IA con ese nombre.');
    return value;
  };

  app.get('/api/ai', async (_request, reply) => reply.send(await ai.state()));

  app.put('/api/ai/settings', async (request, reply) => reply.send({ settings: ai.saveSettings((request.body ?? {}) as Partial<AiSettings>) }));

  app.post('/api/ai/names', async (request, reply) => {
    const body = (request.body ?? {}) as AiNamesRequest;
    const sessions = (Array.isArray(body.sessions) ? body.sessions : []).filter((ref): ref is SessionRef => Boolean(ref?.host && ref.provider && ref.sessionId));
    const runs = (Array.isArray(body.runs) ? body.runs : []).filter((id): id is string => typeof id === 'string');
    return reply.code(202).send({ id: naming.start(identityOf(request).username, { engine: engineOf(body.engine), sessions, runs }) });
  });

  app.post('/api/ai/search', async (request, reply) => {
    const body = (request.body ?? {}) as Partial<AiSearchRequest>;
    return reply.code(202).send({ id: finder.start(identityOf(request).username, { engine: engineOf(body.engine), query: body.query, scope: body.scope }) });
  });

  app.post('/api/ai/polish', async (request, reply) => {
    const body = (request.body ?? {}) as Partial<AiPolishRequest>;
    return reply.code(202).send({ id: startPolish(ai, identityOf(request).username, { engine: engineOf(body.engine), text: body.text }) });
  });

  app.post('/api/ai/quick', async (request, reply) => {
    const body = (request.body ?? {}) as Partial<AiQuickRequest>;
    return reply.code(202).send({ id: startQuick(ai, identityOf(request).username, { engine: engineOf(body.engine), messages: body.messages, timeZone: body.timeZone }) });
  });

  app.get('/api/ai/jobs/:id', async (request, reply) => {
    const job = ai.job((request.params as { id: string }).id, identityOf(request).username);
    // Lo de WhatsApp se recoge en su ruta, que exige haber entrado con la cuenta.
    if (job.kind === 'whatsapp') throw new JarvisError('NOT_FOUND', 'Eso ya no está disponible.');
    return reply.header('cache-control', 'no-store').send({ job });
  });

  app.delete('/api/ai/jobs/:id', async (request, reply) => {
    ai.forget((request.params as { id: string }).id, identityOf(request).username);
    return reply.code(204).send();
  });

  app.post('/api/ai/jobs/:id/undo', async (request, reply) => reply.send({ job: naming.undo((request.params as { id: string }).id, identityOf(request).username) }));
}
