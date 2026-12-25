import { registerMachineRoomRoutes } from './machine-room/routes.js';
/**
 * El core: API, casos de uso y vigilancia de runs.
 *
 * Nada entra sin una identidad firmada por el gateway (ADR-001). Las rutas son delgadas a
 * propósito: validar, llamar a un caso de uso, serializar.
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import type { UserIdentity } from '@jarvis/contracts';
import { toJarvisError } from './platform/errors.js';
import { IDENTITY_HEADER, internalSecret, REQUEST_ID_HEADER, verifyIdentityHeader } from './auth-boundary/identity.js';
import { newRequestId } from './platform/ids.js';
import { registerFleetRoutes } from './fleet/routes.js';
import { registerAiRoutes } from './ai/routes.js';
import { registerSessionRoutes } from './sessions/routes.js';
import { registerWorkspaceRoutes } from './workspaces/routes.js';
import { registerRunRoutes } from './runs/routes.js';
import { registerAttachmentRoutes } from './attachments/routes.js';
import { registerFileRoutes } from './files/routes.js';
import { registerMediaRoutes } from './media/routes.js';
import { registerUsageRoutes } from './usage/routes.js';
import { registerHealthRoutes } from './health/routes.js';
import { registerTerminalRoutes } from './terminal/routes.js';
import { registerImportRoutes } from './import/routes.js';
import { registerMetricsRoutes } from './metrics/routes.js';
import { registerAlertRoutes } from './alerts/routes.js';
import { registerWhatsappRoutes } from './whatsapp/routes.js';
import { registerDictationRoutes } from './dictation/routes.js';
import { closeAllTerminals, handleTerminalUpgrade } from './terminal/gateway-upgrade.js';
import type { CoreServices } from './services.js';

declare module 'fastify' {
  interface FastifyRequest {
    identity: UserIdentity;
  }
}

export interface BuildAppOptions {
  services: CoreServices;
  logger?: boolean;
  /** Sólo para tests: saltarse la verificación de firma exige decirlo explícitamente. */
  trustAllIdentities?: boolean;
}

export function buildApp({ services, logger = false, trustAllIdentities = false }: BuildAppOptions): FastifyInstance {
  const app = Fastify({
    logger,
    genReqId: () => newRequestId(),
    bodyLimit: 2 * 1024 * 1024,
    // Apagar no puede depender de que todos los clientes se despidan: un socket de terminal
    // abierto dejaría el contenedor colgado hasta que Docker lo matara por timeout.
    forceCloseConnections: true,
  });

  /**
   * El límite de confianza.
   *
   * `/internal/health` queda fuera para que el healthcheck de Docker no necesite la clave; no
   * revela nada más que si el proceso está en pie.
   */
  app.addHook('onRequest', async (request, reply) => {
    if (request.url.startsWith('/internal/')) return;
    if (trustAllIdentities) {
      request.identity = { userId: 'test-user', username: 'test', signedIn: true };
      return;
    }
    const identity = verifyIdentityHeader(request.headers[IDENTITY_HEADER] as string | undefined, internalSecret());
    if (!identity) {
      await reply.code(401).send({
        error: {
          code: 'UNAUTHENTICATED',
          message: 'this endpoint only accepts requests signed by the gateway',
          retryable: false,
          requestId: String(request.id),
        },
      });
      return;
    }
    request.identity = { userId: identity.userId, username: identity.username, signedIn: identity.signedIn === true };
    const forwarded = request.headers[REQUEST_ID_HEADER];
    if (typeof forwarded === 'string' && forwarded) request.id = forwarded;
  });

  app.setErrorHandler((error, request, reply) => {
    // Los errores del transporte —host inalcanzable, proveedor ausente, estrategia imposible—
    // tienen nombre propio en el contrato y su código HTTP. Sin traducirlos aquí salían como
    // «error interno», y una pantalla que recibe un 500 sin código no puede ofrecer nada mejor
    // que «vuelve a intentarlo».
    const known = toJarvisError(error);
    if (known) {
      void reply.code(known.statusCode).send(known.toBody(String(request.id)));
      return;
    }
    if ((error as { validation?: unknown }).validation) {
      void reply.code(400).send({
        error: {
          code: 'VALIDATION_FAILED',
          message: (error as Error).message,
          retryable: false,
          requestId: String(request.id),
        },
      });
      return;
    }
    request.log.error({ err: error }, 'unhandled error');
    void reply.code(500).send({
      error: { code: 'INTERNAL', message: 'internal error', retryable: false, requestId: String(request.id) },
    });
  });

  /**
   * Los adjuntos viajan como bytes y no se parsean: el stream se pasa tal cual al servicio, que
   * lo empuja por SSH sin acumularlo en memoria.
   */
  /**
   * El cuerpo de un adjunto son **bytes**, y Fastify no puede decidir eso por su cuenta.
   *
   * Con los parsers por defecto, un `Content-Type: text/plain` se convierte en una cadena antes de
   * llegar a la ruta. Entonces el adjunto se sube contando **caracteres**, y basta una tilde para
   * que el total no cuadre con el `Content-Length`: la subida se rechaza con «body length did not
   * match» y quien la hizo no tiene forma de entender por qué. Sólo se libraba lo que fuera ASCII
   * puro, que es justamente lo que probaban los tests.
   *
   * Así que se quitan todos y se registran dos: JSON para las peticiones normales de la API, y
   * cualquier otra cosa como el stream tal cual, sin tocar un byte.
   */
  app.removeAllContentTypeParsers();
  app.addContentTypeParser('application/json', { parseAs: 'string' },
    app.getDefaultJsonParser('ignore', 'ignore'));
  app.addContentTypeParser('*', (_request, payload, done) => {
    done(null, payload);
  });

  app.get('/internal/health', async (_request, reply) => reply.send({ ok: true, service: 'jarvis-core' }));

  registerHealthRoutes(app, services);
  registerFleetRoutes(app, services);
  registerSessionRoutes(app, services);
  registerAiRoutes(app, services);
  registerWorkspaceRoutes(app, services);
  registerRunRoutes(app, services);
  registerAttachmentRoutes(app, services);
  registerMediaRoutes(app, services);
  registerFileRoutes(app, services);
  registerMachineRoomRoutes(app, services);
  registerUsageRoutes(app, services);
  registerTerminalRoutes(app, services);
  registerImportRoutes(app, services);
  registerMetricsRoutes(app, services);
  registerAlertRoutes(app, services);
  registerWhatsappRoutes(app, services);
  registerDictationRoutes(app, services);

  /**
   * La terminal es lo único bidireccional del producto, y por eso lo único que usa WebSocket.
   * El upgrade se atiende sobre el servidor crudo: a partir del 101 esto ya no es HTTP.
   */
  app.server.on('upgrade', (request, socket, head) => {
    handleTerminalUpgrade(request, socket, head, {
      sshConfig: services.sshConfig,
      audit: services.audit,
      allowedHosts: services.config.hosts,
      ...(trustAllIdentities ? { trustAllIdentities: true } : {}),
    });
  });

  // Apagar es apagar: los sockets de terminal se cierran a propósito en vez de dejar que el
  // proceso muera por timeout con ellos abiertos.
  app.addHook('onClose', async () => {
    closeAllTerminals();
  });

  return app;
}

export const identityOf = (request: FastifyRequest): UserIdentity => request.identity;
