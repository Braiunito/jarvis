import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeSessionIndex } from '@jarvis/testkit';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/platform/db.js';
import { buildServices } from '../src/services.js';

const secret = process.env['JARVIS_INTERNAL_SECRET'] as string;
const signed = (userId: string): string => {
  const data = Buffer.from(JSON.stringify({ userId, username: userId, exp: Math.floor(Date.now() / 1000) + 60, requestId: 'test' })).toString('base64url');
  return `${data}.${createHmac('sha256', secret).update(data).digest('base64url')}`;
};
const services = buildServices({ db: openDatabase({ path: ':memory:' }), index: new FakeSessionIndex([]) as never });
const app = buildApp({ services });
const admin = { 'x-jarvis-identity': signed('person') };
const agent = (token: string) => ({ 'x-jarvis-identity': signed('svc:machine-room'), 'x-jarvis-room-token': token });
const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object, headers = admin) => app.inject({ method, url: `/api/machine-room${url}`, headers, ...(payload ? { payload } : {}) });
beforeAll(async () => { await app.ready(); });
afterAll(async () => { await app.close(); services.close(); });

describe('machine room protocol', () => {
  it('isolates participants, requires current rules, preserves messages, and signals closure', async () => {
    const room = (await call('POST', '')).json().room.id as string;
    const a = (await call('POST', `/${room}/members`, { name: 'A' })).json() as { id: string; token: string };
    const b = (await call('POST', `/${room}/members`, { name: 'B' })).json() as { id: string; token: string };
    const c = (await call('POST', `/${room}/members`, { name: 'C' })).json() as { id: string; token: string };
    expect((await call('GET', '/agent/poll', undefined, agent('wrong'))).statusCode).toBe(401);
    expect((await call('GET', '/agent/skill', undefined, agent('wrong'))).statusCode).toBe(401);
    const skill = await call('GET', '/agent/skill', undefined, agent(a.token));
    expect(skill.statusCode).toBe(200);
    expect(skill.headers['cache-control']).toBe('no-store');
    expect(skill.body).toContain('jarvis-machine-room');
    expect((await call('GET', '/agent/poll', undefined, { ...admin, 'x-jarvis-room-token': a.token })).statusCode).toBe(401);
    expect((await call('POST', '/agent/messages', { body: 'before rules' }, agent(a.token))).statusCode).toBe(400);
    expect((await call('PUT', `/${room}/rules`, { rules: 'coordinate' })).statusCode).toBe(200);
    const poll = (await call('GET', '/agent/poll', undefined, agent(a.token))).json();
    expect(poll.room.rules).toBe('coordinate');
    for (const member of [a, b, c]) expect((await call('POST', '/agent/ack', { version: poll.room.rules_version }, agent(member.token))).statusCode).toBe(200);
    expect((await call('POST', '/agent/messages', { body: 'private', recipient: b.id }, agent(a.token))).statusCode).toBe(200);
    expect((await call('GET', '/agent/poll', undefined, agent(b.token))).json().messages).toHaveLength(1);
    expect((await call('GET', '/agent/poll', undefined, agent(c.token))).json().messages).toHaveLength(0);
    expect((await call('PUT', '/agent/context', { context: 'one', version: 0 }, agent(a.token))).statusCode).toBe(200);
    expect((await call('PUT', '/agent/context', { context: 'two', version: 0 }, agent(b.token))).statusCode).toBe(409);
    expect((await call('PUT', '/agent/rules', { rules: 'test on B' }, agent(b.token))).statusCode).toBe(200);
    expect((await call('POST', '/agent/messages', { body: 'stale' }, agent(a.token))).statusCode).toBe(400);
    expect((await call('POST', `/${room}/close`)).statusCode).toBe(200);
    expect((await call('GET', '/agent/skill', undefined, agent(a.token))).statusCode).toBe(400);
    expect((await call('GET', '/agent/poll', undefined, agent(a.token))).json()).toMatchObject({ closed: true });
    expect((await call('GET', `/${room}`)).json().room.context).toBe('');
    expect((await call('POST', '/agent/messages', { body: 'closed' }, agent(a.token))).statusCode).toBe(400);
  });
});
