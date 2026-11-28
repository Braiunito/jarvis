import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { JarvisError } from '@jarvis/contracts';
import { identityOf } from '../app.js';
import type { CoreServices } from '../services.js';
import { MACHINE_ROOM_SKILL } from './skill.js';

type Room = { id: string; name: string; created_at: string; closed_at: string | null; rules: string; rules_version: number; context: string; context_version: number };
type Member = { id: string; room_id: string; name: string; role: string; rules: string; status: string; seen_at: string | null; receiver_seen_at: string | null; receiver_provider: string | null; receiver_version: string | null; ack_version: number; revoked_at: string | null };
const hash = (token: string): string => createHash('sha256').update(token).digest('hex');
const now = (): string => new Date().toISOString();
const fail = (message: string): never => { throw new JarvisError('BAD_REQUEST', message); };
const text = (value: unknown, max: number, required = false): string => {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) return fail(`text must be ${required ? 'nonempty and ' : ''}at most ${max} characters`);
  return value;
};

export function registerMachineRoomRoutes(app: FastifyInstance, services: CoreServices): void {
  const db = services.db;
  const prefix = '/api/machine-room';
  const sent = new Map<string, number[]>();
  const event = (room: string, kind: string, member: string | null = null): void => {
    db.prepare('INSERT INTO machine_room_events(room_id, member_id, kind, created_at) VALUES (?, ?, ?, ?)').run(room, member, kind, now());
    db.prepare('DELETE FROM machine_room_events WHERE id NOT IN (SELECT id FROM machine_room_events ORDER BY id DESC LIMIT 1000)').run();
  };
  const getRoom = (id: string): Room => {
    const room = db.prepare('SELECT * FROM machine_rooms WHERE id = ?').get(id) as Room | undefined;
    if (!room) throw new JarvisError('NOT_FOUND', 'room not found');
    return room;
  };
  const active = (room: Room): void => { if (room.closed_at) fail('room is closed'); };
  const members = (id: string): Member[] => db.prepare('SELECT id, room_id, name, role, rules, status, seen_at, receiver_seen_at, receiver_provider, receiver_version, ack_version, revoked_at FROM machine_members WHERE room_id = ? ORDER BY name').all(id) as Member[];
  const rulesChanged = (id: string): void => { db.prepare('UPDATE machine_rooms SET rules_version = rules_version + 1 WHERE id = ?').run(id); };
  const body = (request: FastifyRequest): Record<string, unknown> => (request.body ?? {}) as Record<string, unknown>;
  const authenticate = (request: FastifyRequest): { member: Member; room: Room } => {
    if (identityOf(request).userId !== 'svc:machine-room') throw new JarvisError('UNAUTHENTICATED', 'machine credential required');
    const token = request.headers['x-jarvis-room-token'];
    if (typeof token !== 'string' || token.length > 128) throw new JarvisError('UNAUTHENTICATED', 'machine credential required');
    const member = db.prepare('SELECT id, room_id, name, role, rules, status, seen_at, receiver_seen_at, receiver_provider, receiver_version, ack_version, revoked_at FROM machine_members WHERE token_hash = ?').get(hash(token)) as Member | undefined;
    if (!member || member.revoked_at) throw new JarvisError('UNAUTHENTICATED', 'invalid machine credential');
    return { member, room: getRoom(member.room_id) };
  };
  const acknowledged = (member: Member, room: Room): void => {
    active(room);
    if (member.ack_version !== room.rules_version) fail('read and acknowledge the current rules first');
  };
  const messages = (room: string, after: number, member?: string): unknown[] => db.prepare(`SELECT seq, sender, recipient, body, created_at, sender_status FROM machine_messages WHERE room_id = ? AND seq > ? ${member ? 'AND (recipient IS NULL OR recipient = ? OR sender = ?)' : ''} ORDER BY seq LIMIT 200`).all(...(member ? [room, after, member, member] : [room, after]));
  const send = (room: Room, sender: string, data: Record<string, unknown>): void => {
    active(room);
    const time = Date.now();
    const recent = (sent.get(sender) ?? []).filter((at) => at > time - 60_000);
    if (recent.length >= 30) throw new JarvisError('RATE_LIMITED', 'too many messages; try again later');
    sent.set(sender, [...recent, time]);
    const content = text(data.body, 16000, true);
    const recipient = data.recipient == null || data.recipient === '' ? null : text(data.recipient, 100, true);
    if (recipient && !members(room.id).some((m) => m.id === recipient && !m.revoked_at)) fail('unknown recipient');
    db.transaction(() => {
      const senderStatus = sender === 'user' ? null : (db.prepare('SELECT status FROM machine_members WHERE room_id = ? AND id = ?').get(room.id, sender) as { status: string } | undefined)?.status ?? null;
      const inserted = db.prepare('INSERT INTO machine_messages(room_id, sender, recipient, body, created_at, sender_status) VALUES (?, ?, ?, ?, ?, ?)').run(room.id, sender, recipient, content, now(), senderStatus);
      const receipt = db.prepare('INSERT INTO machine_message_receipts(message_seq, member_id) VALUES (?, ?)');
      for (const member of members(room.id)) if (!member.revoked_at && member.id !== sender && (!recipient || recipient === member.id)) receipt.run(inserted.lastInsertRowid, member.id);
      event(room.id, 'message_sent', sender === 'user' ? null : sender);
      db.prepare('DELETE FROM machine_messages WHERE room_id = ? AND seq NOT IN (SELECT seq FROM machine_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 5000)').run(room.id, room.id);
    })();
    services.alerts.notify({ title: 'Sala de máquinas: mensaje nuevo', body: sender === 'user' ? 'Enviaste un mensaje' : 'Una máquina envió un mensaje', importance: 'normal', link: '/machine-room', origin: { kind: 'jarvis', host: 'jarvis', app: 'sala' } });
  };
  const setContext = (room: Room, data: Record<string, unknown>): void => {
    active(room);
    const context = text(data.context, 32000);
    if (!Number.isInteger(data.version)) fail('context version is required');
    const result = db.prepare('UPDATE machine_rooms SET context = ?, context_version = context_version + 1 WHERE id = ? AND context_version = ?').run(context, room.id, data.version);
    if (!result.changes) throw new JarvisError('CONFLICT', 'context changed; reload before saving');
  };
  app.get(`${prefix}/skill`, async (_req, reply) => reply.type('text/markdown; charset=utf-8').header('content-disposition', 'attachment; filename=SKILL.md').send(MACHINE_ROOM_SKILL));
  app.get(prefix, async () => ({ rooms: db.prepare('SELECT * FROM machine_rooms ORDER BY created_at DESC').all() }));
  app.post(prefix, async () => {
    const id = randomUUID();
    db.prepare('INSERT INTO machine_rooms(id, created_at, rules) SELECT ?, ?, rules FROM machine_room_settings WHERE id = 1').run(id, now());
    event(id, 'room_created');
    return { room: getRoom(id) };
  });
  app.put(`${prefix}/:id/name`, async (req) => {
    const room = getRoom((req.params as { id: string }).id);
    const name = text(body(req).name, 100, true).trim();
    db.prepare('UPDATE machine_rooms SET name = ? WHERE id = ?').run(name, room.id);
    return { room: getRoom(room.id) };
  });
  app.delete(`${prefix}/:id`, async (req) => {
    const room = getRoom((req.params as { id: string }).id);
    if (!room.closed_at) fail('close the room before deleting it');
    db.transaction(() => {
      db.prepare('DELETE FROM machine_messages WHERE room_id = ?').run(room.id);
      db.prepare('DELETE FROM machine_members WHERE room_id = ?').run(room.id);
      db.prepare('DELETE FROM machine_room_events WHERE room_id = ?').run(room.id);
      db.prepare('DELETE FROM machine_rooms WHERE id = ?').run(room.id);
    })();
    return { ok: true };
  });
  app.get(`${prefix}/:id`, async (req) => {
    const room = getRoom((req.params as { id: string }).id);
    const latest = db.prepare('SELECT seq, sender, recipient, body, created_at, sender_status FROM machine_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 200').all(room.id).reverse();
    const receipts = db.prepare('SELECT r.message_seq, r.member_id, r.received_at, r.queued_at, r.read_at FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE m.room_id = ? AND m.seq IN (SELECT seq FROM machine_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 200)').all(room.id, room.id);
    const events = db.prepare('SELECT kind, member_id, created_at FROM machine_room_events WHERE room_id = ? ORDER BY id DESC LIMIT 50').all(room.id);
    return { room, members: members(room.id), messages: latest, receipts, events };
  });
  app.post(`${prefix}/:id/members`, async (req) => {
    const room = getRoom((req.params as { id: string }).id); active(room);
    const name = text(body(req).name, 100, true).trim();
    const role = body(req).role == null ? '' : text(body(req).role, 500).trim();
    const id = randomUUID(); const token = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO machine_members(id, room_id, name, role, token_hash) VALUES (?, ?, ?, ?, ?)').run(id, room.id, name, role, hash(token));
    event(room.id, 'member_created', id);
    return { id, token };
  });
  app.post(`${prefix}/:id/revoke`, async (req) => {
    const room = getRoom((req.params as { id: string }).id); active(room);
    const id = text(body(req).id, 100, true);
    db.prepare('UPDATE machine_members SET revoked_at = ? WHERE id = ? AND room_id = ?').run(now(), id, room.id);
    event(room.id, 'member_revoked', id);
    return { ok: true };
  });
  app.put(`${prefix}/:id/rules`, async (req) => {
    const room = getRoom((req.params as { id: string }).id); active(room);
    const rules = text(body(req).rules, 16000);
    db.transaction(() => {
      db.prepare('UPDATE machine_room_settings SET rules = ? WHERE id = 1').run(rules);
      db.prepare('UPDATE machine_rooms SET rules = ?, rules_version = rules_version + 1 WHERE closed_at IS NULL').run(rules);
    })();
    return { ok: true };
  });
  app.put(`${prefix}/:id/context`, async (req) => { const room = getRoom((req.params as { id: string }).id); setContext(room, body(req)); return { ok: true }; });
  app.post(`${prefix}/:id/messages`, async (req) => { const room = getRoom((req.params as { id: string }).id); send(room, 'user', body(req)); return { ok: true }; });
  app.post(`${prefix}/:id/close`, async (req) => {
    const room = getRoom((req.params as { id: string }).id); active(room);
    db.prepare("UPDATE machine_rooms SET closed_at = ?, context = '', context_version = context_version + 1 WHERE id = ?").run(now(), room.id);
    event(room.id, 'room_closed');
    services.alerts.notify({ title: 'Sala de máquinas cerrada', body: 'La sala fue desconectada manualmente', importance: 'normal', link: '/machine-room', origin: { kind: 'jarvis', host: 'jarvis', app: 'sala' } });
    return { ok: true };
  });
  app.get(`${prefix}/agent/skill`, async (req, reply) => {
    const { room } = authenticate(req);
    active(room);
    return reply.type('text/markdown; charset=utf-8').header('cache-control', 'no-store').send(MACHINE_ROOM_SKILL);
  });
  app.get(`${prefix}/agent/poll`, async (req) => {
    const { member, room } = authenticate(req);
    if (room.closed_at) {
      if (Date.now() - Date.parse(room.closed_at) > 24 * 60 * 60 * 1000) throw new JarvisError('UNAUTHENTICATED', 'room credential expired');
      return { closed: true, reason: 'La sala fue desconectada manualmente' };
    }
    if (!member.seen_at || Date.now() - Date.parse(member.seen_at) >= 45000) event(room.id, 'member_contact', member.id);
    db.prepare('UPDATE machine_members SET seen_at = ? WHERE id = ?').run(now(), member.id);
    const query = req.query as { after?: string; receiver?: string; provider?: string; version?: string };
    if (query.receiver === '1' && (query.provider === 'codex' || query.provider === 'claude' || query.provider === 'opencode') && typeof query.version === 'string' && /^[a-zA-Z0-9._-]{1,32}$/.test(query.version)) {
      db.prepare('UPDATE machine_members SET receiver_seen_at = ?, receiver_provider = ?, receiver_version = ? WHERE id = ?').run(now(), query.provider, query.version, member.id);
    }
    const input = Number(query.after ?? 0);
    const after = Number.isSafeInteger(input) && input >= 0 ? input : 0;
    return { closed: false, memberId: member.id, room, members: members(room.id), messages: messages(room.id, after, member.id) };
  });
  app.post(`${prefix}/agent/ack`, async (req) => {
    const { member, room } = authenticate(req); active(room);
    if (body(req).version !== room.rules_version) fail('rules changed; poll again');
    db.prepare('UPDATE machine_members SET ack_version = ?, seen_at = ? WHERE id = ?').run(room.rules_version, now(), member.id);
    return { ok: true };
  });
  app.post(`${prefix}/agent/receipt`, async (req) => {
    const { member, room } = authenticate(req); active(room);
    const data = body(req);
    if (!Number.isSafeInteger(data.seq) || (data.seq as number) <= 0 || (data.state !== 'received' && data.state !== 'queued' && data.state !== 'read')) fail('valid message sequence and receipt state required');
    const found = db.prepare('SELECT received_at, queued_at, read_at FROM machine_message_receipts WHERE message_seq = ? AND member_id = ?').get(data.seq, member.id) as { received_at: string | null; queued_at: string | null; read_at: string | null } | undefined;
    if (!found) throw new JarvisError('NOT_FOUND', 'message receipt not found');
    if (data.state === 'received' && !found.received_at) {
      db.prepare('UPDATE machine_message_receipts SET received_at = ? WHERE message_seq = ? AND member_id = ?').run(now(), data.seq, member.id);
      event(room.id, 'message_received', member.id);
    }
    if (data.state === 'queued' && !found.queued_at) {
      db.prepare('UPDATE machine_message_receipts SET received_at = COALESCE(received_at, ?), queued_at = ? WHERE message_seq = ? AND member_id = ?').run(now(), now(), data.seq, member.id);
      event(room.id, 'message_queued', member.id);
    }
    if (data.state === 'read' && !found.read_at) {
      db.prepare('UPDATE machine_message_receipts SET received_at = COALESCE(received_at, ?), read_at = ? WHERE message_seq = ? AND member_id = ?').run(now(), now(), data.seq, member.id);
      event(room.id, 'message_read', member.id);
    }
    return { ok: true };
  });
  app.post(`${prefix}/agent/status`, async (req) => {
    const { member, room } = authenticate(req); acknowledged(member, room);
    const status = body(req).status;
    if (status !== 'idle' && status !== 'working') fail('status must be idle or working');
    db.prepare('UPDATE machine_members SET status = ?, seen_at = ? WHERE id = ?').run(status, now(), member.id);
    if (status !== member.status) event(room.id, status === 'working' ? 'member_working' : 'member_idle', member.id);
    return { ok: true };
  });
  app.post(`${prefix}/agent/messages`, async (req) => { const { member, room } = authenticate(req); acknowledged(member, room); send(room, member.id, body(req)); return { ok: true }; });
  app.put(`${prefix}/agent/context`, async (req) => { const { member, room } = authenticate(req); acknowledged(member, room); setContext(room, body(req)); return { ok: true }; });
  app.put(`${prefix}/agent/rules`, async (req) => {
    const { member, room } = authenticate(req); acknowledged(member, room);
    db.prepare('UPDATE machine_members SET rules = ? WHERE id = ?').run(text(body(req).rules, 16000), member.id);
    rulesChanged(room.id);
    return { ok: true };
  });
}
