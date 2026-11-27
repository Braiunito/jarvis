import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { FakeSessionIndex } from '@jarvis/testkit';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/platform/db.js';
import { buildServices } from '../src/services.js';

const services = buildServices({ db: openDatabase({ path: ':memory:' }), index: new FakeSessionIndex([]) as never });
const core = buildApp({ services });
let gateway: Awaited<ReturnType<typeof import('../../gateway/src/app.js')['buildGateway']>>;
let base: string;
let config: typeof import('../../gateway/src/config.js')['config'];
beforeAll(async () => {
  await core.listen({ host: '127.0.0.1', port: 0 });
  process.env['JARVIS_CORE_URL'] = `http://127.0.0.1:${(core.server.address() as AddressInfo).port}`;
  vi.resetModules();
  const gatewayModule = await import('../../gateway/src/app.js');
  ({ config } = await import('../../gateway/src/config.js'));
  const { users } = await import('../../gateway/src/lib/store.js');
  users.create({ username: 'test-room', displayName: 'test' });
  config.testNoAuth = true;
  config.testNoAuthLanOnly = false;
  gateway = gatewayModule.buildGateway();
  await gateway.listen({ host: '127.0.0.1', port: 0 });
  base = `http://127.0.0.1:${(gateway.server.address() as AddressInfo).port}/api/machine-room`;
});
afterAll(async () => { await gateway.close(); await core.close(); services.close(); });
it('two clients exchange through the real gateway and receive the manual closure', async () => {
  const request = (path: string, method = 'GET', payload?: object, token?: string) => fetch(base + path, {
    method, headers: { ...(payload ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
    ...(payload ? { body: JSON.stringify(payload) } : {}),
  });
  const room = (await (await request('', 'POST')).json() as { room: { id: string } }).room.id;
  const a = await (await request(`/${room}/members`, 'POST', { name: 'A' })).json() as { token: string };
  const b = await (await request(`/${room}/members`, 'POST', { name: 'B' })).json() as { token: string };
  const skill = await request('/agent/skill', 'GET', undefined, a.token);
  expect(skill.status).toBe(200);
  expect(await skill.text()).toContain('jarvis-machine-room');
  expect((await request('/agent/skill', 'GET', undefined, 'invalid')).status).toBe(401);
  const first = await (await request('/agent/poll', 'GET', undefined, a.token)).json() as { room: { rules_version: number } };
  expect((await request('/agent/ack', 'POST', { version: first.room.rules_version }, a.token)).status).toBe(200);
  expect((await request('/agent/messages', 'POST', { body: 'ready' }, a.token)).status).toBe(200);
  const received = await (await request('/agent/poll', 'GET', undefined, b.token)).json() as { messages: Array<{ body: string }> };
  expect(received.messages[0]?.body).toBe('ready');
  const next = await (await request('/agent/poll', 'GET', undefined, b.token)).json() as { room: { rules_version: number }; messages: Array<{ seq: number }> };
  expect((await request('/agent/ack', 'POST', { version: next.room.rules_version }, b.token)).status).toBe(200);
  expect((await request('/agent/messages', 'POST', { body: 'reply from B' }, b.token)).status).toBe(200);
  expect((await request(`/${room}/messages`, 'POST', { body: 'instruction from user' })).status).toBe(200);
  const later = await (await request(`/agent/poll?after=${next.messages[0]!.seq}`, 'GET', undefined, a.token)).json() as { messages: Array<{ body: string }> };
  expect(later.messages.map((message) => message.body)).toEqual(['reply from B', 'instruction from user']);
  expect((await request(`/${room}/close`, 'POST')).status).toBe(200);
  expect(await (await request('/agent/poll', 'GET', undefined, b.token)).json()).toMatchObject({ closed: true });
});
