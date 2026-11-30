import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;
let core: Server;
let port: number;
let seen: Record<string, string | string[] | undefined> = {};
let seenUrl = '';
beforeAll(async () => {
  core = createServer((req, res) => { seen = req.headers; seenUrl = req.url ?? ''; req.resume(); res.end('{}'); });
  await new Promise<void>((resolve) => core.listen(0, '127.0.0.1', resolve));
  process.env['JARVIS_CORE_URL'] = `http://127.0.0.1:${(core.address() as AddressInfo).port}`;
  vi.resetModules();
  const { buildGateway } = await import('../src/app.js');
  const { config } = await import('../src/config.js');
  config.testNoAuth = false;
  app = buildGateway();
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as AddressInfo).port;
});
afterAll(async () => { await app.close(); await new Promise<void>((resolve) => core.close(() => resolve())); });
it('confines a machine bearer to the agent routes and strips spoofed internal headers', async () => {
  const base = `http://127.0.0.1:${port}`;
  const response = await fetch(`${base}/api/machine-room/agent/poll`, { headers: { authorization: 'Bearer secret', 'x-jarvis-room-token': 'spoofed', 'x-jarvis-identity': 'spoofed' } });
  expect(response.status).toBe(200);
  expect(seen['x-jarvis-room-token']).toBe('secret');
  expect(seen['authorization']).toBeUndefined();
  const identity = JSON.parse(Buffer.from((seen['x-jarvis-identity'] as string).split('.')[0] as string, 'base64url').toString());
  expect(identity.userId).toBe('svc:machine-room');
  expect((await fetch(`${base}/api/machine-room`, { headers: { authorization: 'Bearer secret' } })).status).toBe(401);
  expect((await fetch(`${base}/api/runs`, { headers: { authorization: 'Bearer secret' } })).status).toBe(401);
});

it('exposes only the generic skill as an anonymous GET', async () => {
  const base = `http://127.0.0.1:${port}`;
  expect((await fetch(`${base}/api/machine-room/skill`)).status).toBe(200);
  expect((await fetch(`${base}/api/machine-room/skill`, { method: 'POST' })).status).toBe(401);
  expect((await fetch(`${base}/api/machine-room/agent/skill`)).status).toBe(401);
  expect((await fetch(`${base}/api/machine-room`)).status).toBe(401);
});


it('exposes the resource index and sends guide keys only in a header', async () => {
  const base = `http://127.0.0.1:${port}`;
  const member = '00000000-0000-4000-8000-000000000001';
  expect((await fetch(`${base}/api/machine-room/resources`)).status).toBe(200);
  expect((await fetch(`${base}/api/machine-room/resources/${member}#private-key`)).status).toBe(200);
  expect(seenUrl).toBe(`/api/machine-room/resource-index/member/${member}`);
  expect(seenUrl).not.toContain('private-key');
  expect((await fetch(`${base}/api/machine-room/resources/${member}/guide`)).status).toBe(401);
  expect((await fetch(`${base}/api/machine-room/resources/${member}/guide?ignored=private`, { headers: { authorization: 'Bearer key-in-header' } })).status).toBe(200);
  expect(seenUrl).toBe(`/api/machine-room/resource-index/guide/${member}`);
  expect(seen['x-jarvis-room-token']).toBe('key-in-header');
  expect(seen['authorization']).toBeUndefined();
});
