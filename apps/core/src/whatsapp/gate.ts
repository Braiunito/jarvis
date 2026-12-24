/**
 * La puerta del motor de WhatsApp: un proceso aparte que sólo deja pasar lo que dice `law.ts`.
 *
 * El motor está en una red a la que el core no llega y pide una clave que el core no tiene. Así, enviar
 * un mensaje no depende de que nadie se equivoque en el core: no hay por dónde.
 */
import { createServer, request as httpRequest, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { pathToFileURL } from 'node:url';
import { lawful, lawfulBody } from './law.js';

const BODY_MAX = 4096;
const PASSED = ['content-type', 'content-length', 'content-range', 'accept-ranges'] as const;

export function buildGate({ engineUrl, password, log = () => {} }: { engineUrl: string; password: string; log?: (line: string) => void }): Server {
  const engine = new URL(engineUrl);
  const authorization = `Basic ${Buffer.from(`jarvis:${password}`).toString('base64')}`;
  const answer = (res: ServerResponse, status: number, code: string, message: string): void => {
    if (res.headersSent) { res.destroy(); return; }
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' }).end(JSON.stringify({ code, message }));
  };

  return createServer((req, res) => {
    void (async () => {
      if (req.method === 'GET' && req.url === '/gate') { answer(res, 200, 'SUCCESS', 'read-only gate'); return; }
      const allowed = lawful(req.method ?? '', req.url ?? '');
      if (!allowed) {
        // Se apunta qué se intentó, sin la consulta: ahí van números y nombres.
        log(`rejected ${req.method} ${(req.url ?? '').split('?')[0]!.slice(0, 40).replace(/\d{5,}/g, '#')}`);
        req.resume();
        answer(res, 403, 'FORBIDDEN_BY_LAW', 'read-only: this gate never lets a message out');
        return;
      }
      const body = lawfulBody(allowed.rule, allowed.rule.body ? await readJson(req) : undefined);
      req.resume();
      const device = req.headers['x-device-id'];
      const upstream = httpRequest({
        hostname: engine.hostname, port: engine.port || 80, method: allowed.rule.method, path: allowed.path,
        headers: {
          authorization, host: engine.host,
          ...(typeof device === 'string' ? { 'x-device-id': device } : {}),
          ...(req.headers.range ? { range: req.headers.range } : {}),
          ...(body === null ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
        },
      }, (from) => {
        res.writeHead(from.statusCode ?? 502, Object.fromEntries(PASSED.flatMap((name) => (from.headers[name] ? [[name, from.headers[name]]] : []))));
        from.pipe(res);
        from.on('error', () => res.destroy());
      });
      upstream.on('error', () => answer(res, 502, 'ENGINE_UNREACHABLE', 'the WhatsApp engine did not answer'));
      res.on('close', () => upstream.destroy());
      upstream.end(body ?? undefined);
    })().catch(() => answer(res, 400, 'BAD_REQUEST', 'bad request'));
  });
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let text = '';
  for await (const chunk of req) {
    text += String(chunk);
    if (text.length > BODY_MAX) throw new Error('body too large');
  }
  return JSON.parse(text || '{}');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const engineUrl = process.env['JARVIS_WHATSAPP_ENGINE_URL'];
  const password = process.env['JARVIS_WHATSAPP_PASSWORD'];
  if (!engineUrl || !password) throw new Error('JARVIS_WHATSAPP_ENGINE_URL and JARVIS_WHATSAPP_PASSWORD are required');
  const gate = buildGate({ engineUrl, password, log: (line) => console.warn(`[whatsapp-gate] ${line}`) });
  const port = Number(process.env['JARVIS_WHATSAPP_GATE_PORT'] ?? 3000);
  gate.listen(port, process.env['JARVIS_WHATSAPP_GATE_BIND'] ?? '0.0.0.0', () => console.log(`whatsapp-gate: read-only, listening on ${port}`));
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => { gate.close(() => process.exit(0)); gate.closeAllConnections(); });
}
