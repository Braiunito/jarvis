import { createHmac } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeSessionIndex } from '@jarvis/testkit';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/platform/db.js';
import { buildServices } from '../src/services.js';
import { MIGRATIONS } from '../src/platform/migrations.js';

const secret = process.env['JARVIS_INTERNAL_SECRET'] as string;
const signed = (userId: string): string => {
  const data = Buffer.from(JSON.stringify({ userId, username: userId, exp: Math.floor(Date.now() / 1000) + 60, requestId: 'test' })).toString('base64url');
  return `${data}.${createHmac('sha256', secret).update(data).digest('base64url')}`;
};
const services = buildServices({ db: openDatabase({ path: ':memory:' }), index: new FakeSessionIndex([]) as never });
const app = buildApp({ services });
const admin = { 'x-jarvis-identity': signed('person') };
const agent = (token: string) => ({ 'x-jarvis-identity': signed('svc:machine-room'), 'x-jarvis-room-token': token });
const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object, headers = admin) => app.inject({ method, url: `/api/machine-room${url}`, headers, ...(payload ? { payload } : {}) });
beforeAll(async () => { await app.ready(); });
afterAll(async () => { await app.close(); services.close(); });

describe('machine room protocol', () => {
  it('preserves historical messages and leaves unknown sender statuses unset during migration', () => {
    const db = openDatabase({ path: ':memory:' });
    try {
      for (const migration of MIGRATIONS.filter((item) => item.version <= 26)) db.exec(migration.sql);
      db.prepare("INSERT INTO machine_rooms(id, created_at) VALUES ('r', '2026-01-01')").run();
      db.prepare("INSERT INTO machine_messages(room_id, sender, body, created_at) VALUES ('r', 'agent', 'old', '2026-01-01')").run();
      db.exec(MIGRATIONS.find((item) => item.version === 27)!.sql);
      expect(db.prepare("SELECT body, sender_status FROM machine_messages WHERE room_id = 'r'").get()).toEqual({ body: 'old', sender_status: null });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally { db.close(); }
  });
  it('stores the sender status at the time of the message, independent of later changes', async () => {
    const room = (await call('POST', '')).json().room.id as string;
    const member = (await call('POST', `/${room}/members`, { name: 'Worker' })).json() as { id: string; token: string };
    await call('POST', '/agent/ack', { version: 1 }, agent(member.token));
    await call('POST', '/agent/status', { status: 'working' }, agent(member.token));
    await call('POST', '/agent/messages', { body: 'Trabajando' }, agent(member.token));
    await call('POST', '/agent/status', { status: 'idle' }, agent(member.token));
    await call('POST', '/agent/messages', { body: 'Esperando' }, agent(member.token));
    await call('POST', `/${room}/messages`, { body: 'Usuario' });
    const detail = (await call('GET', `/${room}`)).json();
    expect(detail.messages.map((message: { sender_status: string | null }) => message.sender_status)).toEqual(['working', 'idle', null]);
    const poll = (await call('GET', '/agent/poll', undefined, agent(member.token))).json();
    expect(poll.messages.map((message: { sender_status: string | null }) => message.sender_status)).toEqual(['working', 'idle', null]);
  });
  it('adds roles without changing existing rooms, members or messages', () => {
    const db = openDatabase({ path: ':memory:' });
    try {
      for (const migration of MIGRATIONS.filter((item) => item.version <= 25)) db.exec(migration.sql);
      db.prepare("INSERT INTO machine_rooms(id, created_at) VALUES ('room-old', '2026-01-01')").run();
      db.prepare("INSERT INTO machine_members(id, room_id, name, token_hash) VALUES ('member-old', 'room-old', 'A', 'hash')").run();
      db.prepare("INSERT INTO machine_messages(room_id, sender, body, created_at) VALUES ('room-old', 'member-old', 'hola', '2026-01-01')").run();
      db.exec(MIGRATIONS.find((item) => item.version === 26)!.sql);
      expect(db.prepare("SELECT name, role FROM machine_members WHERE id = 'member-old'").get()).toEqual({ name: 'A', role: '' });
      expect(db.prepare("SELECT body FROM machine_messages WHERE room_id = 'room-old'").get()).toEqual({ body: 'hola' });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally { db.close(); }
  });
  it('persists an optional work role and exposes it in the room and agent poll', async () => {
    const room = (await call('POST', '')).json().room.id as string;
    const access = (await call('POST', `/${room}/members`, { name: 'CAD', role: '  Validar planos y entregar informes  ' })).json() as { id: string; token: string };
    const legacy = (await call('POST', `/${room}/members`, { name: 'Sin rol' })).json() as { id: string };
    const detail = (await call('GET', `/${room}`)).json();
    expect(detail.members.find((member: { id: string }) => member.id === access.id)).toMatchObject({ role: 'Validar planos y entregar informes' });
    expect(detail.members.find((member: { id: string }) => member.id === legacy.id)).toMatchObject({ role: '' });
    const poll = (await call('GET', '/agent/poll', undefined, agent(access.token))).json();
    expect(poll.members.find((member: { id: string }) => member.id === access.id)).toMatchObject({ role: 'Validar planos y entregar informes' });
    expect(JSON.stringify(detail)).not.toContain(access.token);
    expect((await call('POST', `/${room}/members`, { name: 'A', role: 'x'.repeat(501) })).statusCode).toBe(400);
  });
  it('renames existing rooms and deletes closed rooms without affecting others', async () => {
    const id = (await call('POST', '')).json().room.id as string;
    const other = (await call('POST', '')).json().room.id as string;
    expect((await call('PUT', `/${id}/name`, { name: '  Pruebas  ' })).json().room.name).toBe('Pruebas');
    expect((await call('PUT', `/${id}/name`, { name: '   ' })).statusCode).toBe(400);
    expect((await call('GET', '')).json().rooms.find((room: { id: string }) => room.id === id).name).toBe('Pruebas');
    const member = (await call('POST', `/${id}/members`, { name: 'Agent' })).json() as { token: string };
    await call('POST', `/${id}/messages`, { body: 'hello' });
    expect((await call('DELETE', `/${id}`)).statusCode).toBe(400);
    await call('POST', `/${id}/close`);
    expect((await call('DELETE', `/${id}`)).statusCode).toBe(200);
    expect((await call('GET', `/${id}`)).statusCode).toBe(404);
    expect((await call('GET', '/agent/poll', undefined, agent(member.token))).statusCode).toBe(401);
    expect((await call('GET', `/${other}`)).statusCode).toBe(200);
  });
  it('offers a revocable resource link for an existing participant without rotating its token', async () => {
    const id = (await call('POST', '')).json().room.id as string;
    const participant = (await call('POST', `/${id}/members`, { name: 'A', role: 'Revisar' })).json() as { id: string; token: string };
    const other = (await call('POST', `/${id}/members`, { name: 'B' })).json() as { id: string; token: string };
    const response = await call('POST', `/${id}/members/${participant.id}/resource-link`);
    expect(response.headers['cache-control']).toBe('no-store');
    const [path, capability] = (response.json().path as string).split('#');
    expect(path).toBe(`/api/machine-room/resources/${participant.id}`);
    expect(capability).toBeTruthy();
    const access = { 'x-jarvis-identity': signed('svc:room-resource'), 'x-jarvis-room-token': capability! };
    const anonymousIndex = { 'x-jarvis-identity': signed('svc:room-resource') };
    const index = await call('GET', `/resource-index/member/${participant.id}`, undefined, anonymousIndex);
    expect(index.json().resources.find((r: { id: string }) => r.id === 'access-guide').href).toBe(`/api/machine-room/resources/${participant.id}/guide`);
    expect(index.body).not.toContain(capability);
    const guide = await call('GET', `/resource-index/guide/${participant.id}`, undefined, access);
    expect(guide.headers['cache-control']).toBe('no-store');
    expect(guide.json()).toMatchObject({ room_id: id, participant: 'A', role: 'Revisar' });
    expect(guide.json().token).not.toBe(participant.token);
    expect((await call('GET', `/resource-index/guide/${other.id}`, undefined, access)).statusCode).toBe(401);
    // Existing credentials do not consume the newly issued link.
    expect((await call('GET', '/agent/poll', undefined, agent(participant.token))).statusCode).toBe(200);
    expect((await call('GET', `/resource-index/guide/${participant.id}`, undefined, access)).statusCode).toBe(200);
    const firstAgentToken = guide.json().token as string;
    expect((await call('GET', '/agent/poll', undefined, agent(firstAgentToken))).statusCode).toBe(200);
    expect((await call('GET', `/resource-index/member/${participant.id}`, undefined, anonymousIndex)).statusCode).toBe(404);
    expect((await call('GET', `/resource-index/guide/${participant.id}`, undefined, access)).statusCode).toBe(401);
    const list = (await call('GET', '/agent/members', undefined, agent(firstAgentToken))).json();
    expect(list.members.map((item: { name: string }) => item.name)).toEqual(['A', 'B']);
    expect(list).not.toHaveProperty('messages');
    const secondPath = (await call('POST', `/${id}/members/${participant.id}/resource-link`)).json().path as string;
    expect(secondPath).not.toBe(response.json().path);
    const secondAccess = { ...access, 'x-jarvis-room-token': secondPath.split('#')[1]! };
    const secondGuide = await call('GET', `/resource-index/guide/${participant.id}`, undefined, secondAccess);
    expect(secondGuide.statusCode).toBe(200);
    // A previously joined receiver must not consume a newly generated link.
    expect((await call('GET', '/agent/poll', undefined, agent(firstAgentToken))).statusCode).toBe(200);
    expect((await call('GET', `/resource-index/guide/${participant.id}`, undefined, secondAccess)).statusCode).toBe(200);
    await call('POST', `/${id}/members/${participant.id}/resource-link`);
    expect((await call('GET', `/resource-index/guide/${participant.id}`, undefined, secondAccess)).statusCode).toBe(401);
    expect((await call('GET', '/agent/poll', undefined, agent(secondGuide.json().token))).statusCode).toBe(401);
    await call('POST', `/${id}/revoke`, { id: participant.id });
    expect((await call('GET', '/agent/poll', undefined, agent(firstAgentToken))).statusCode).toBe(401);
  });

  it('removes a participant while preserving their messages and revoking access', async () => {
    const id = (await call('POST', '')).json().room.id as string;
    const participant = (await call('POST', `/${id}/members`, { name: 'A' })).json() as { id: string; token: string };
    await call('POST', '/agent/ack', { version: 1 }, agent(participant.token));
    await call('POST', '/agent/messages', { body: 'mensaje anterior' }, agent(participant.token));
    expect((await call('POST', `/${id}/remove-member`, { id: participant.id })).statusCode).toBe(200);
    const detail = (await call('GET', `/${id}`)).json();
    expect(detail.messages[0].body).toBe('mensaje anterior');
    expect(detail.members[0].removed_at).toBeTruthy();
    expect((await call('GET', '/agent/poll', undefined, agent(participant.token))).statusCode).toBe(401);
  });
  it('tracks receipts per intended recipient without treating polling as reading', async () => {
    const room = (await call('POST', '')).json().room.id as string;
    const a = (await call('POST', `/${room}/members`, { name: 'A' })).json() as { id: string; token: string };
    const b = (await call('POST', `/${room}/members`, { name: 'B' })).json() as { id: string; token: string };
    await call('POST', `/${room}/messages`, { body: 'hello', recipient: a.id });
    const initial = (await call('GET', `/${room}`)).json();
    const seq = initial.messages[0].seq as number;
    expect(initial.receipts).toMatchObject([{ member_id: a.id, received_at: null, read_at: null }]);
    await call('GET', '/agent/poll?receiver=1&provider=codex&version=2.1', undefined, agent(a.token));
    expect((await call('GET', `/${room}`)).json().members.find((member: { id: string }) => member.id === a.id)).toMatchObject({ receiver_provider: 'codex', receiver_version: '2.1', receiver_seen_at: expect.any(String) });
    await call('GET', '/agent/poll?receiver=1&provider=opencode&version=2.5', undefined, agent(a.token));
    expect((await call('GET', `/${room}`)).json().members.find((member: { id: string }) => member.id === a.id)).toMatchObject({ receiver_provider: 'opencode', receiver_version: '2.5', receiver_seen_at: expect.any(String) });
    expect((await call('GET', `/${room}`)).json().receipts[0].read_at).toBeNull();
    expect((await call('POST', '/agent/receipt', { seq, state: 'read' }, agent(b.token))).json()).toMatchObject({ ok: true, recorded: false });
    expect((await call('GET', '/agent/overview', undefined, agent(a.token))).json()).toMatchObject({ unread: 1, directed_unread: 1, first_unread: seq, last_read: null });
    expect((await call('POST', '/agent/receipt', { seq, state: 'received' }, agent(a.token))).statusCode).toBe(200);
    let receipt = (await call('GET', `/${room}`)).json().receipts[0];
    expect(receipt.received_at).toBeTruthy(); expect(receipt.read_at).toBeNull();
    await call('POST', '/agent/receipt', { seq, state: 'queued' }, agent(a.token));
    receipt = (await call('GET', `/${room}`)).json().receipts[0];
    expect(receipt.queued_at).toBeTruthy(); expect(receipt.read_at).toBeNull();
    await call('POST', '/agent/receipt', { seq, state: 'read' }, agent(a.token));
    receipt = (await call('GET', `/${room}`)).json().receipts[0];
    expect(receipt.read_at).toBeTruthy();
    expect((await call('GET', '/agent/overview', undefined, agent(a.token))).json()).toMatchObject({ unread: 0, last_read: seq });
    expect((await call('GET', `/${room}`)).json().events.map((e: { kind: string }) => e.kind)).toContain('message_read');
  });
  it('allows explicit room-wide history while normal polling stays directed and history leaves receipts untouched', async () => {
    const room = (await call('POST', '')).json().room.id as string;
    const otherRoom = (await call('POST', '')).json().room.id as string;
    const a = (await call('POST', `/${room}/members`, { name: 'A' })).json() as { id: string; token: string };
    const b = (await call('POST', `/${room}/members`, { name: 'B' })).json() as { id: string; token: string };
    const c = (await call('POST', `/${room}/members`, { name: 'C' })).json() as { id: string; token: string };
    const outsider = (await call('POST', `/${otherRoom}/members`, { name: 'Other' })).json() as { token: string };
    for (const member of [a, b, c]) await call('POST', '/agent/ack', { version: 1 }, agent(member.token));
    await call('POST', '/agent/messages', { body: 'Mensaje dirigido a B', recipient: b.id }, agent(a.token));
    await call('POST', '/agent/messages', { body: 'Para todos' }, agent(a.token));
    await call('POST', `/${otherRoom}/messages`, { body: 'sala ajena' });
    const poll = (await call('GET', '/agent/poll?after=0', undefined, agent(c.token))).json();
    expect(poll.messages.map((m: { body: string }) => m.body)).toEqual(['Para todos']);
    const response = await call('GET', '/agent/history?limit=1&body_chars=4', undefined, agent(c.token));
    expect(response.headers['cache-control']).toBe('no-store');
    const first = response.json();
    expect(first.has_more).toBe(true);
    expect(first.messages[0]).toMatchObject({ body: 'Para', body_truncated: true, recipient: null });
    const second = (await call('GET', `/agent/history?limit=1&before=${first.next_before}`, undefined, agent(c.token))).json();
    expect(second.messages[0]).toMatchObject({ body: 'Mensaje dirigido a B', recipient: b.id });
    expect((await call('GET', `/agent/history?scope=visible&recipient=${b.id}`, undefined, agent(c.token))).json().messages).toHaveLength(0);
    expect((await call('GET', `/agent/history?sender=${a.id}&q=dirigido&body_chars=0`, undefined, agent(c.token))).json().messages[0]).toMatchObject({ body: '', body_truncated: true });
    const after = (await call('GET', `/agent/history?after=${second.messages[0].seq}&limit=1`, undefined, agent(c.token))).json();
    expect(after.messages[0].body).toBe('Para todos');
    expect(after.next_after).toBe(first.messages[0].seq);
    expect((await call('GET', '/agent/history?before=2&after=1', undefined, agent(c.token))).statusCode).toBe(400);
    expect((await call('GET', '/agent/history?limit=101', undefined, agent(c.token))).statusCode).toBe(400);
    expect((await call('GET', '/agent/history', undefined, agent('wrong'))).statusCode).toBe(401);
    expect((await call('GET', '/agent/history', undefined, agent(outsider.token))).json().messages.map((m: { body: string }) => m.body)).toEqual(['sala ajena']);
    const detail = (await call('GET', `/${room}`)).json();
    expect(detail.receipts.every((receipt: { read_at: string | null }) => receipt.read_at === null)).toBe(true);
    await call('POST', `/${room}/revoke`, { id: c.id });
    expect((await call('GET', '/agent/history', undefined, agent(c.token))).statusCode).toBe(401);
  });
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

it('pages older room messages without gaps or duplicated receipts', async () => {
  const room = (await call('POST', '')).json().room.id as string;
  const member = (await call('POST', `/${room}/members`, { name: 'Agent' })).json() as { id: string };
  const db = services.db;
  const insert = db.prepare('INSERT INTO machine_messages(room_id, sender, recipient, body, created_at) VALUES (?, ?, NULL, ?, ?)');
  const receipt = db.prepare('INSERT INTO machine_message_receipts(message_seq, member_id) VALUES (?, ?)');
  for (let i = 0; i < 450; i++) {
    const row = insert.run(room, 'user', `mensaje ${i}`, new Date().toISOString());
    receipt.run(row.lastInsertRowid, member.id);
  }
  const newest = (await call('GET', `/${room}`)).json();
  expect(newest.messages).toHaveLength(200);
  expect(newest.has_older).toBe(true);
  expect(newest.receipts).toHaveLength(200);
  const middle = (await call('GET', `/${room}?before=${newest.messages[0].seq}`)).json();
  expect(middle.messages).toHaveLength(200);
  expect(middle.has_older).toBe(true);
  const oldest = (await call('GET', `/${room}?before=${middle.messages[0].seq}`)).json();
  expect(oldest.messages).toHaveLength(50);
  expect(oldest.has_older).toBe(false);
  const seqs = [...oldest.messages, ...middle.messages, ...newest.messages].map((message: { seq: number }) => message.seq);
  expect(new Set(seqs).size).toBe(450);
  expect((await call('GET', `/${room}?before=oops`)).statusCode).toBe(400);
});
