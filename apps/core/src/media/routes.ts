import type { FastifyInstance } from 'fastify';
import type { CoreServices } from '../services.js';

export function registerMediaRoutes(app: FastifyInstance, { media, runs }: CoreServices): void {
  app.get('/api/media/:id', async (request, reply) => {
    const view = media.view((request.params as { id: string }).id);
    runs.require(view.runId);
    return reply.send({ media: view });
  });

  app.get('/api/media/:id/files/*', async (request, reply) => {
    const { id, '*': file } = request.params as { id: string; '*': string };
    const { type, body } = await media.open(id, file);
    // La carpeta no cambia una vez hecha.
    return reply.type(type).header('x-content-type-options', 'nosniff').header('cache-control', 'private, max-age=86400').send(body);
  });
}
