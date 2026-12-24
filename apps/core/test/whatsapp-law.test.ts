/**
 * La ley de WhatsApp (ADR-0011): Jarvis no envía nada, nunca. Si algo de esto falla, no se arregla
 * cambiando la prueba: es un acuerdo con el dueño de la cuenta.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { buildGate } from '../src/whatsapp/gate.js';
import { Gowa } from '../src/whatsapp/gowa.js';
import { LAW, lawful, lawfulBody } from '../src/whatsapp/law.js';

const ID = 'waabcdefgh12345678';
const CHAT = '5490000000001@s.whatsapp.net';

/** Lo que el motor sabe hacer y aquí no puede pasar. Sale de su propia especificación. */
const FORBIDDEN = [
  ...['message', 'image', 'audio', 'file', 'sticker', 'video', 'contact', 'link', 'location', 'poll', 'presence', 'chat-presence', 'forward', 'buttons', 'list', 'status', 'schedules', 'blasts', 'event'].map((kind) => `POST /send/${kind}`),
  'POST /message/A1/reaction', 'POST /message/A1/revoke', 'POST /message/A1/delete', 'POST /message/A1/update', 'POST /message/A1/read', 'POST /message/A1/star', 'POST /message/A1/forward', 'POST /message/A1/pin',
  `POST /chat/${CHAT}/pin`, `POST /chat/${CHAT}/archive`, `POST /chat/${CHAT}/disappearing`, `POST /chat/${CHAT}/history`, `POST /chat/${CHAT}/messages`, `DELETE /chat/${CHAT}`,
  'POST /group', 'POST /group/join-with-link', 'POST /group/leave', 'POST /group/participants', 'POST /group/name', 'POST /newsletter/unfollow', 'POST /newsletter/follow',
  'POST /user/pushname', 'POST /user/avatar', 'POST /user/my/privacy', 'POST /call/offer', 'POST /call/reject',
  `PATCH /devices/${ID}/webhook`, `PUT /devices/${ID}/proxy`, `PUT /devices/${ID}/chatwoot/config`, 'GET /user/my/contacts', 'GET /app/login', 'GET /app/logout', 'POST /mcp', 'GET /ws', 'GET /',
];

describe('la ley', () => {
  it('es exactamente esta lista', () => {
    expect(LAW.map(({ method, path, body }) => `${method} ${path.source}${body ? ` {${body.join()}}` : ''}`)).toMatchInlineSnapshot(`
      [
        "GET ^\\/devices$",
        "POST ^\\/devices$ {device_id}",
        "DELETE ^\\/devices\\/wa[a-z0-9]{16}$",
        "GET ^\\/devices\\/wa[a-z0-9]{16}\\/login$",
        "POST ^\\/devices\\/wa[a-z0-9]{16}\\/login\\/code$ {phone}",
        "POST ^\\/devices\\/wa[a-z0-9]{16}\\/reconnect$",
        "GET ^\\/chats$",
        "GET ^\\/chat\\/[\\w.:-]{1,80}@(?:s\\.whatsapp\\.net|lid|g\\.us|newsletter)\\/messages$",
        "GET ^\\/message\\/[\\w.:-]{1,128}\\/download$",
        "GET ^\\/statics\\/(?:qrcode|media(?:\\/[\\w@:-][\\w.@:-]*){0,3})\\/[\\w-][\\w.@:-]*$",
      ]
    `);
  });

  it.each(FORBIDDEN)('prohíbe %s', (line) => {
    const [method, path] = line.split(' ') as [string, string];
    expect(lawful(method, path)).toBeNull();
    // Ni disfrazada: con otro método, codificada, con barras de más o subiendo desde una permitida.
    for (const disguise of [`${path}/`, path.replace('/s', '/%73'), path.replace('/', '//'), `/chats/..${path}`, `/chats%2f..${path}`, `/statics/media/../..${path}`, `${path}?x=/chats`, `${path}#/chats`]) expect(lawful(method, disguise)).toBeNull();
  });

  it('sólo deja POST y DELETE para la propia cuenta', () => {
    expect(LAW.filter((rule) => rule.method !== 'GET').every((rule) => rule.path.source.startsWith('^\\/devices'))).toBe(true);
  });

  it('deja leer, y quita lo que sobra de la consulta y del cuerpo', () => {
    expect(lawful('GET', `/chat/${encodeURIComponent(CHAT)}/messages?limit=5&debug=1`)?.path).toBe(`/chat/${CHAT}/messages?limit=5`);
    expect(lawful('GET', '/statics/media/5490000000001/2026-12-24/5b1c.pdf')?.path).toBe('/statics/media/5490000000001/2026-12-24/5b1c.pdf');
    const add = lawful('POST', '/devices')!;
    expect(lawfulBody(add.rule, { device_id: ID, webhook_url: 'https://fuera.example', proxy_url: 'http://x' })).toBe(`{"device_id":"${ID}"}`);
  });
});

describe('la puerta', () => {
  const open: Server[] = [];
  const listen = async (server: Server): Promise<string> => {
    open.push(server);
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  };
  afterEach(() => { for (const server of open.splice(0)) { server.close(); server.closeAllConnections(); } });

  async function setup() {
    const reached: string[] = [];
    const engine = createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += String(chunk); });
      req.on('end', () => {
        reached.push(`${req.method} ${req.url} ${body}`.trim());
        const ok = req.headers.authorization === `Basic ${Buffer.from('jarvis:clave').toString('base64')}`;
        res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json', 'set-cookie': 'a=b' }).end(JSON.stringify({ code: 'SUCCESS', results: { data: [], pagination: { total: 0 } } }));
      });
    });
    const logged: string[] = [];
    const gate = await listen(buildGate({ engineUrl: await listen(engine), password: 'clave', log: (line) => logged.push(line) }));
    return { gate, reached, logged };
  }

  it('rechaza un envío sin que llegue al motor, y no apunta a quién iba', async () => {
    const { gate, reached, logged } = await setup();
    for (const path of ['/send/message', `/chat/${CHAT}/archive`]) {
      const response = await fetch(`${gate}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-http-method-override': 'GET' }, body: JSON.stringify({ phone: CHAT, message: 'hola' }) });
      expect(response.status).toBe(403);
    }
    expect(reached).toEqual([]);
    expect(logged).toHaveLength(2);
    expect(logged.join()).not.toContain('5490000000001');
  });

  it('pone ella la clave del motor y pasa las lecturas', async () => {
    const { gate, reached } = await setup();
    const response = await fetch(`${gate}/chats?limit=3&x=1`, { headers: { authorization: 'Basic otra' } });
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(reached).toEqual(['GET /chats?limit=3']);
  });

  it('no abre websockets ni deja pasar un cuerpo enorme', async () => {
    const { gate, reached } = await setup();
    expect((await fetch(`${gate}/devices`, { method: 'POST', body: JSON.stringify({ device_id: 'x'.repeat(9000) }) })).status).toBe(400);
    expect(reached).toEqual([]);
  });

  it('el cliente del core tampoco ofrece ninguna forma de enviar', () => {
    const verbs = Object.getOwnPropertyNames(Gowa.prototype).sort();
    expect(verbs).toEqual(['addDevice', 'chats', 'constructor', 'devices', 'download', 'file', 'messages', 'pairCode', 'qr', 'reconnect', 'removeDevice']);
  });
});
