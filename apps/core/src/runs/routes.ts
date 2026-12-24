import type { FastifyInstance } from 'fastify';
import { JarvisError, type CreateRunRequest } from '@jarvis/contracts';
import { identityOf } from '../app.js';
import type { CoreServices } from '../services.js';
import { streamRunEvents } from './sse.js';
import { outline } from './outline.js';

export function registerRunRoutes(app: FastifyInstance, services: CoreServices): void {
  /**
   * Devuelve 202 con el `runId` antes de que empiece nada largo: el trabajo no cuelga de esta
   * petición, y por eso cerrar la pestaña no lo cancela.
   */
  app.post('/api/runs', async (request, reply) => {
    const body = (request.body ?? {}) as CreateRunRequest;
    const headerKey = request.headers['idempotency-key'];
    const created = await services.runs.create(
      {
        ...body,
        ...(body.idempotencyKey || typeof headerKey === 'string'
          ? { idempotencyKey: body.idempotencyKey ?? (headerKey as string) }
          : {}),
      },
      identityOf(request),
      String(request.id),
    );
    return reply.code(created.replayed ? 200 : 202).send(created);
  });

  app.get('/api/runs', async (request, reply) => {
    const asked = Number((request.query as { limit?: string } | undefined)?.limit ?? 50) || 50;
    // Un límite negativo en SQLite significa «todos», y uno enorme hace lo mismo más despacio.
    const limit = Math.min(Math.max(Math.trunc(asked), 1), 1000);
    return reply.send({ runs: services.runs.listRecent(limit) });
  });

  /**
   * Un trabajo, con lo que se pidió entero.
   *
   * `promptPreview` sale recortado a 500 caracteres para que las listas no pesen; quien abre un
   * mensaje largo lo quiere completo, y aquí es donde lo pide.
   */
  app.get('/api/runs/:id', async (request, reply) => {
    const { id } = request.params as { id: string };
    return reply.send({ run: services.runs.require(id), prompt: services.runs.promptOf(id) });
  });

  /** El registro de un trabajo; con `view=outline`, sólo sus pasos y sus horas (ver `outline.ts`). */
  app.get('/api/runs/:id/events', async (request, reply) => {
    const { id } = request.params as { id: string };
    const query = (request.query ?? {}) as { afterSeq?: string; view?: string };
    const afterSeq = Number(query.afterSeq ?? -1);
    services.runs.require(id);
    const events = services.runs.events(id, Number.isFinite(afterSeq) ? afterSeq : -1);
    return reply.send({ events: query.view === 'outline' ? outline(events) : events });
  });

  app.post('/api/runs/:id/cancel', async (request, reply) => {
    const { id } = request.params as { id: string };
    return reply.send({ run: await services.runs.cancel(id, identityOf(request), String(request.id)) });
  });

  /** Un mensaje en cola, ya: dentro del turno en marcha o interrumpiéndolo, según se pida. */
  app.post('/api/runs/:id/send-now', async (request, reply) => {
    const { id } = request.params as { id: string };
    const mode = ((request.body ?? {}) as { mode?: unknown }).mode ?? 'inject';
    if (mode !== 'inject' && mode !== 'interrupt') throw new JarvisError('BAD_REQUEST', 'mode must be inject or interrupt');
    const run = await services.runs.sendNow(id, mode, identityOf(request), String(request.id));
    return reply.code(202).send({ run, mode });
  });

  /**
   * Dar por visto lo que pedía atención.
   *
   * No cambia el trabajo ni su estado: sólo deja de reclamar en la navegación. Sin `:id` se dan
   * por vistos todos los que reclaman, que es lo que hace falta cuando la lista arrastra fallos de
   * hace días ya resueltos.
   */
  app.post('/api/runs/ack', async (request, reply) => {
    const user = identityOf(request);
    const changed = services.runRepository.acknowledge(user.username, services.clock.nowIso());
    return reply.send({ acknowledged: changed });
  });

  app.post('/api/runs/:id/ack', async (request, reply) => {
    const { id } = request.params as { id: string };
    const user = identityOf(request);
    services.runs.require(id);
    const changed = services.runRepository.acknowledge(user.username, services.clock.nowIso(), id);
    return reply.send({ acknowledged: changed, run: services.runs.require(id) });
  });

  /** Reintentar crea otro run enlazado al anterior: el original no se rebobina jamás. */
  app.post('/api/runs/:id/retry', async (request, reply) => {
    const { id } = request.params as { id: string };
    const created = await services.runs.retry(id, identityOf(request), String(request.id));
    return reply.code(202).send(created);
  });

  /**
   * SSE. Se sirve sobre la respuesta cruda porque el stream lo gestiona el propio handler, y no
   * puede quedarse en ningún búfer intermedio.
   */
  app.get('/events/runs/:id', (request, reply) => {
    const { id } = request.params as { id: string };
    try {
      services.runs.require(id);
    } catch (error) {
      throw error instanceof JarvisError ? error : new JarvisError('NOT_FOUND', 'unknown run');
    }
    reply.hijack();
    streamRunEvents(request, reply, services.runs, id);
  });
}
