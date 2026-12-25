import type { FastifyInstance } from 'fastify';
import { disposition } from '../platform/disposition.js';
import type { CoreServices } from '../services.js';

export function registerFileRoutes(app: FastifyInstance, { files }: CoreServices): void {
  // El nombre del final es para quien lee el enlace: manda el identificador.
  app.get('/api/files/:id/*', async (request, reply) => {
    const { name, type, bytes, body } = await files.open((request.params as { id: string }).id);
    return reply.type(type)
      .header('content-length', bytes)
      .header('content-disposition', disposition(name))
      .header('x-content-type-options', 'nosniff')
      .header('content-security-policy', "default-src 'none'; sandbox")
      .header('cache-control', 'private, no-store')
      .send(body);
  });
}
