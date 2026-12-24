/**
 * El gateway: un solo origen para todo lo que toca el navegador.
 *
 * Sólo `/auth/*`, la SPA y `/healthz` son alcanzables sin sesión. Todo lo demás pasa por el core
 * con una identidad interna firmada, y la cookie no cruza esa frontera (ADR-001).
 */
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { config, isPrivateAddress } from './config.js';
import { audit } from './lib/audit.js';
import { ALERTS_API_USER, ALERTS_PATH, alertsKeyLimiter, alertsKeyMatches, bearerToken } from './lib/alerts-key.js';
import { clientIp } from './lib/ratelimit.js';
import { parseCookies, session, SESSION_COOKIE } from './lib/session.js';
import { users } from './lib/store.js';
import { proxyToCore, proxyUpgradeToCore } from './proxy.js';
import { registerAuthRoutes, type SessionUser } from './routes/auth.js';
import { serveStatic } from './static.js';

/** Prefijos que van al core. Cualquier otra cosa es la SPA. */
const CORE_PREFIXES = ['/api', '/events'];
const isCorePath = (pathname: string): boolean =>
  CORE_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));

/**
 * Quién entra cuando el modo de pruebas está puesto: todo el mundo, como la misma cuenta.
 *
 * Se resuelve contra una cuenta **de verdad** y no contra una sintética, para que la auditoría
 * siga diciendo quién hizo qué y para que un `jarvis-users disable` siga apagando la entrada. Un
 * modo sin autenticación no tiene por qué ser además un modo sin rastro.
 *
 * `null` si la cuenta no existe o está deshabilitada: falla **cerrado**, que es lo contrario de lo
 * que hacía el guardián de los artifacts esta misma noche.
 */
function testModeUser(ip: string): SessionUser | null {
  if (!config.testNoAuth) return null;
  // Abierto en la LAN es una cosa; abierto a internet es otra. Misma regla que la escotilla.
  if (config.testNoAuthLanOnly && !isPrivateAddress(ip)) return null;
  const user = config.testNoAuthUser
    ? users.findByUsername(config.testNoAuthUser)
    : users.list().find((candidate) => candidate.enabled) ?? null;
  if (!user || !user.enabled) return null;
  return { sub: user.userId, username: user.username };
}

/** Quien entró con su cuenta en este navegador. */
function signedInUser(cookieHeader: string | undefined): SessionUser | null {
  const token = parseCookies(cookieHeader)[SESSION_COOKIE];
  const claims = token ? session.read(token) : null;
  if (!claims) return null;
  // Una sesión sobrevive a un `jarvis-users disable`, así que la cuenta se revisa en cada petición.
  const user = users.findByUserId(claims.sub);
  return user?.enabled ? { sub: claims.sub, username: user.username } : null;
}

/** La sesión se resuelve desde las cabeceras, vengan de Fastify o del servidor crudo. */
export const userFromHeaders = (cookieHeader: string | undefined, ip = ''): SessionUser | null => signedInUser(cookieHeader) ?? testModeUser(ip);

export const currentUser = (request: FastifyRequest): SessionUser | null =>
  userFromHeaders(request.headers.cookie, clientIp(request.raw, config.trustProxy));

export function buildGateway(options: { logger?: boolean } = {}): FastifyInstance {
  /**
   * El proxy hacia el core se resuelve en el servidor HTTP, antes que Fastify.
   *
   * Es la única forma de reenviar el cuerpo tal cual: en cuanto el framework mira la petición,
   * el stream deja de estar donde el proxy lo espera y la llamada se cuelga esperando bytes que
   * ya nadie va a mandar. Y es también lo que permite subir un adjunto de 20 MiB sin que el
   * gateway lo acumule en memoria.
   */
  const handleRaw = (req: IncomingMessage, res: ServerResponse, fastifyHandler: (req: IncomingMessage, res: ServerResponse) => void): void => {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`).pathname;
    } catch {
      res.writeHead(400).end();
      return;
    }
    if (!isCorePath(pathname)) {
      fastifyHandler(req, res);
      return;
    }
    const requestId = `req_${randomUUID()}`;
    const ip = clientIp(req, config.trustProxy);
    const fail = (status: number, code: string, message: string, extra: Record<string, string> = {}): void => {
      const body = JSON.stringify({ error: { code, message, retryable: status === 429, requestId } });
      res.writeHead(status, {
        'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(body), ...extra,
      });
      res.end(body);
    };

    /*
     * La API de alertas con clave, antes que la sesión.
     *
     * Quien presenta una clave se juzga por la clave y sólo por ella: una clave mala es 401 aunque
     * la petición venga con cookie o desde la LAN con el modo de pruebas puesto. Si no, una clave
     * equivocada «funcionaría» en casa y fallaría en cuanto el script saliera de ella.
     */
    const token = bearerToken(req.headers.authorization);
    // Only the public member id enters the URL. The fragment key reaches the guide as a bearer header.
    const resourceLink = /^\/api\/machine-room\/resources\/([a-f0-9-]{36})(\/guide)?$/i.exec(pathname);
    if (req.method === 'GET' && resourceLink?.[1] && (!resourceLink[2] || token !== null)) {
      req.url = pathname; // discard arbitrary query parameters before forwarding
      proxyToCore(req, res, { path: `/api/machine-room/resource-index/${resourceLink[2] ? 'guide' : 'member'}/${resourceLink[1]}`, user: { userId: 'svc:room-resource', username: 'room-resource' }, requestId, clientIp: ip, ...(resourceLink[2] && token ? { roomToken: token } : {}) });
      return;
    }
    // La skill sólo contiene instrucciones genéricas y debe poder descargarse desde otra máquina.
    if (req.method === 'GET' && (pathname === '/api/machine-room/skill' || pathname === '/api/machine-room/resources')) {
      proxyToCore(req, res, { path: pathname, user: { userId: 'svc:room-skill', username: 'room-skill' }, requestId, clientIp: ip });
      return;
    }
    if (token !== null && pathname.startsWith('/api/machine-room/agent/')) {
      proxyToCore(req, res, { path: pathname, user: { userId: 'svc:machine-room', username: 'machine-room' }, requestId, clientIp: ip, roomToken: token });
      return;
    }
    // La clave crea alertas y edita las suyas (`PATCH /api/alerts/<id>`); nada más.
    const editable = req.method === 'PATCH' && /^\/api\/alerts\/al[A-Za-z0-9]{8,64}$/.test(pathname);
    if (token !== null && (pathname === ALERTS_PATH || editable)) {
      if (!editable && req.method !== 'POST') {
        fail(403, 'FORBIDDEN', 'the alerts key can only create alerts (POST /api/alerts) and edit them (PATCH /api/alerts/<id>)');
        return;
      }
      const limiterKey = `alerts-key:${ip}`;
      const gate = alertsKeyLimiter.check(limiterKey);
      if (!gate.allowed) {
        fail(429, 'RATE_LIMITED', 'too many attempts with a wrong alerts key', { 'retry-after': String(gate.retryAfter) });
        return;
      }
      if (config.alertsApiKeys.length === 0 || !alertsKeyMatches(token, config.alertsApiKeys)) {
        alertsKeyLimiter.fail(limiterKey);
        audit('alerts.api.key_rejected', { ip, configured: config.alertsApiKeys.length > 0 });
        fail(401, 'UNAUTHENTICATED', config.alertsApiKeys.length === 0
          ? 'the alerts API is not enabled on this deployment (JARVIS_ALERTS_API_KEY)'
          : 'wrong alerts key');
        return;
      }
      proxyToCore(req, res, { path: pathname, user: { ...ALERTS_API_USER }, requestId, clientIp: ip });
      return;
    }

    const own = signedInUser(req.headers.cookie);
    const user = own ?? testModeUser(ip);
    if (!user) {
      fail(401, 'UNAUTHENTICATED', 'authentication required');
      return;
    }
    proxyToCore(req, res, { path: pathname, user: { userId: user.sub, username: user.username, signedIn: own !== null }, requestId, clientIp: ip });
  };

  const app = Fastify({
    logger: options.logger ?? false,
    trustProxy: config.trustProxy,
    disableRequestLogging: true,
    genReqId: () => `req_${randomUUID()}`,
    // Apagar no puede depender de que todos los clientes se despidan: un socket de terminal
    // abierto dejaría el contenedor colgado hasta que Docker lo matara por timeout.
    forceCloseConnections: true,
    serverFactory: (fastifyHandler) => createServer((req, res) => handleRaw(req, res, fastifyHandler)),
  });

  app.get('/healthz', async (_request, reply) => reply.send({ ok: true, service: 'jarvis-gateway' }));

  registerAuthRoutes(app, currentUser);

  /** Todo lo que no es del core es la aplicación: un solo origen, una sola SPA. */
  app.all('/*', async (request, reply) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;

    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return reply.code(404).send({
        error: { code: 'NOT_FOUND', message: 'unknown endpoint', retryable: false, requestId: request.id },
      });
    }

    // La SPA se sirve autenticado o no: no lleva datos, y ella misma pide el login. Así hay una
    // sola aplicación en vez de dos páginas que se desincronizan.
    const result = serveStatic(reply, config.staticDir, pathname, { secureCookies: !config.insecureCookies });
    if (result.served) return reply;
    return reply.code(result.status ?? 404).send({
      error: {
        code: result.status === 403 ? 'FORBIDDEN' : result.status === 503 ? 'UPSTREAM_UNAVAILABLE' : 'NOT_FOUND',
        message: result.message ?? 'not found',
        retryable: false,
        requestId: String(request.id),
      },
    });
  });

  /**
   * Una terminal viva es un WebSocket, autenticado con la misma cookie que todo lo demás: el
   * upgrade es una petición HTTP normal hasta el momento en que se acepta.
   */
  app.server.on('upgrade', (req, socket, head) => {
    // Nada aquí puede lanzar: una excepción en un handler de socket es una excepción no capturada,
    // y eso termina el proceso para todo el mundo.
    try {
      /**
       * El origen se comprueba antes que nada, incluso antes de mirar la cookie (N13).
       *
       * `SameSite=Strict` no sustituye a esto: las cookies no distinguen puertos ni subdominios
       * del mismo site, así que otro servicio en el mismo host puede abrir un WebSocket con las
       * credenciales de la víctima y quedarse con una terminal interactiva. Eso es CSWSH, y
       * contra una terminal es lo más caro que se puede perder aquí.
       *
       * Un navegador siempre manda `Origin` en un upgrade, así que exigirlo no le cierra la
       * puerta a nadie legítimo desde la web. Un cliente que no es navegador tampoco lo manda
       * nunca, y para ése está `JARVIS_REQUIRE_WS_ORIGIN=false`: lo que no puede pasar es que la
       * ausencia valga por defecto, porque entonces basta con no mandarlo.
       */
      const origin = req.headers.origin;
      const originAllowed = origin
        ? config.origins.includes(origin)
        : !config.requireWebSocketOrigin;
      if (!originAllowed) {
        audit('terminal.upgrade.origin_rejected', { origin: origin ?? null });
        socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        return;
      }
      /**
       * La misma resolución que cualquier otra petición, no una propia.
       *
       * Aquí se leía la cookie a mano, y cuando llegó el modo de pruebas sin autenticación el
       * upgrade se quedó fuera: la API dejaba entrar sin cookie y la terminal contestaba 401. La
       * tmux se creaba, el socket nunca se enganchaba, y la pantalla se quedaba en negro.
       */
      const user = userFromHeaders(req.headers.cookie, clientIp(req, config.trustProxy));
      if (!user) {
        socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
        return;
      }
      let pathname: string;
      try {
        pathname = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`).pathname;
      } catch {
        socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
      }
      if (!isCorePath(pathname)) {
        socket.end('HTTP/1.1 404 Not Found\r\n\r\n');
        return;
      }
      proxyUpgradeToCore(req, socket, head, {
        path: pathname,
        user: { userId: user.sub, username: user.username },
        requestId: `req_${randomUUID()}`,
      });
    } catch (error) {
      console.error('[gateway] upgrade failed:', (error as Error).message);
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    }
  });

  return app;
}
