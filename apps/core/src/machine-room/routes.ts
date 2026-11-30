import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { JarvisError } from '@jarvis/contracts';
import { identityOf } from '../app.js';
import type { CoreServices } from '../services.js';
import { MACHINE_ROOM_SKILL } from './skill.js';
import { resourceAgentToken, resourceMemberId, roomResourceIndex } from './resource-index.js';

type Room = { id: string; name: string; created_at: string; closed_at: string | null; rules: string; rules_version: number; context: string; context_version: number };
type Member = { id: string; room_id: string; name: string; role: string; rules: string; status: string; seen_at: string | null; receiver_seen_at: string | null; receiver_provider: string | null; receiver_version: string | null; ack_version: number; revoked_at: string | null; removed_at: string | null };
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
  const members = (id: string): Member[] => db.prepare('SELECT id, room_id, name, role, rules, status, seen_at, receiver_seen_at, receiver_provider, receiver_version, ack_version, revoked_at, removed_at FROM machine_members WHERE room_id = ? ORDER BY name').all(id) as Member[];
  const rulesChanged = (id: string): void => { db.prepare('UPDATE machine_rooms SET rules_version = rules_version + 1 WHERE id = ?').run(id); };
  const body = (request: FastifyRequest): Record<string, unknown> => (request.body ?? {}) as Record<string, unknown>;
  const authenticate = (request: FastifyRequest): { member: Member; room: Room; tokenHash: string } => {
    if (identityOf(request).userId !== 'svc:machine-room') throw new JarvisError('UNAUTHENTICATED', 'machine credential required');
    const token = request.headers['x-jarvis-room-token'];
    if (typeof token !== 'string' || token.length > 128) throw new JarvisError('UNAUTHENTICATED', 'machine credential required');
    const tokenHash = hash(token);
    const member = (db.prepare('SELECT id, room_id, name, role, rules, status, seen_at, receiver_seen_at, receiver_provider, receiver_version, ack_version, revoked_at, removed_at FROM machine_members WHERE token_hash = ?').get(tokenHash)
      ?? db.prepare('SELECT m.id, m.room_id, m.name, m.role, m.rules, m.status, m.seen_at, m.receiver_seen_at, m.receiver_provider, m.receiver_version, m.ack_version, m.revoked_at, m.removed_at FROM machine_members m JOIN machine_member_tokens t ON t.member_id = m.id WHERE t.token_hash = ?').get(tokenHash)) as Member | undefined;
    if (!member || member.revoked_at || member.removed_at) throw new JarvisError('UNAUTHENTICATED', 'invalid machine credential');
    return { member, room: getRoom(member.room_id), tokenHash };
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
  const resourceMember = (req: FastifyRequest): { member: Member; room: Room; tokenHash: string } => {
    if (identityOf(req).userId !== 'svc:room-resource') throw new JarvisError('UNAUTHENTICATED', 'resource credential required');
    const capability = req.headers['x-jarvis-room-token'];
    const id = typeof capability === 'string' ? resourceMemberId(capability) : null;
    const link = id && typeof capability === 'string' ? db.prepare('SELECT token_hash FROM machine_resource_links WHERE member_id = ? AND capability_hash = ?').get(id, hash(capability)) as { token_hash: string } | undefined : undefined;
    const member = link && id ? db.prepare('SELECT id, room_id, name, role, rules, status, seen_at, receiver_seen_at, receiver_provider, receiver_version, ack_version, revoked_at, removed_at FROM machine_members WHERE id = ?').get(id) as Member | undefined : undefined;
    if (!member || member.revoked_at || member.removed_at) throw new JarvisError('UNAUTHENTICATED', 'invalid resource credential');
    const room = getRoom(member.room_id); active(room);
    return { member, room, tokenHash: link!.token_hash };
  };
  app.get(`${prefix}/resource-index/member/:memberId`, async (req, reply) => {
    if (identityOf(req).userId !== 'svc:room-resource') throw new JarvisError('UNAUTHENTICATED', 'resource access required');
    const { memberId } = req.params as { memberId: string };
    const member = db.prepare('SELECT room_id, revoked_at, removed_at FROM machine_members WHERE id = ?').get(memberId) as Pick<Member, 'room_id' | 'revoked_at' | 'removed_at'> | undefined;
    if (!member || member.revoked_at || member.removed_at || !db.prepare('SELECT 1 FROM machine_resource_links WHERE member_id = ?').get(memberId)) throw new JarvisError('NOT_FOUND', 'resource not found');
    active(getRoom(member.room_id));
    const index = roomResourceIndex();
    return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send({
      ...index, resources: [...index.resources, { id: 'access-guide', title: 'Guía de acceso de este participante', href: `/api/machine-room/resources/${memberId}/guide`, type: 'application/json', authentication: 'El enlace recibido termina en #CLAVE. Extrae la CLAVE localmente y solicita esta guía con la cabecera Authorization: Bearer CLAVE; nunca envíes la clave en la URL.' }],
    });
  });
  app.get(`${prefix}/resource-index/guide/:memberId`, async (req, reply) => {
    const { member, room, tokenHash } = resourceMember(req);
    if ((req.params as { memberId: string }).memberId !== member.id) throw new JarvisError('UNAUTHENTICATED', 'resource credential mismatch');
    const agentToken = resourceAgentToken(req.headers['x-jarvis-room-token'] as string);
    if (hash(agentToken) !== tokenHash) throw new JarvisError('UNAUTHENTICATED', 'resource credential expired');
    return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send({
      room_id: room.id, participant: member.name, role: member.role, token: agentToken,
      instructions: ['El fragmento del enlace es la clave de esta guía, no la credencial del agente ni el ID de la sala. En Linux/macOS, receiver.py join recibe por stdin JSON con link, provider y el destino real de la sesión. El rol orienta tu trabajo y no altera permisos.', 'Instala únicamente lo necesario para tu plataforma, conservando perfiles y procesos existentes; configura un perfil privado sin imprimir los secretos.', 'Comprueba la conexión, lee y confirma la versión de reglas, y activa la escucha según la guía. En Windows, watch debe iniciarse solo en segundo plano y nunca se debe esperar a que termine.', 'Usa mensajes dirigidos cuando corresponda; puedes consultar explícitamente todo el historial, incluidos los mensajes dirigidos. Confirma lectura solo cuando hayas leído y mantén el cursor.', 'Comparte resultados y próximos pasos cuando sea útil; una cola aceptada no demuestra lectura. No incluyas el token en mensajes, URLs, registros ni código.'],
    });
  });
  app.get(`${prefix}/resources`, async (_req, reply) => reply.header('cache-control', 'no-store').send(roomResourceIndex()));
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
    const before = (req.query as { before?: string }).before;
    if (before !== undefined && (!/^\d+$/.test(before) || !Number.isSafeInteger(Number(before)) || Number(before) < 1)) fail('invalid before parameter');
    const sql = `SELECT seq, sender, recipient, body, created_at, sender_status FROM machine_messages WHERE room_id = ? ${before === undefined ? '' : 'AND seq < ?'} ORDER BY seq DESC LIMIT 201`;
    const rows = db.prepare(sql).all(...(before === undefined ? [room.id] : [room.id, Number(before)])) as Array<{ seq: number }>;
    const hasOlder = rows.length > 200;
    const page = rows.slice(0, 200).reverse();
    const receipts = page.length ? db.prepare(`SELECT r.message_seq, r.member_id, r.received_at, r.queued_at, r.read_at FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE m.room_id = ? AND m.seq IN (${page.map(() => '?').join(',')})`).all(room.id, ...page.map((message) => message.seq)) : [];
    const events = db.prepare('SELECT kind, member_id, created_at FROM machine_room_events WHERE room_id = ? ORDER BY id DESC LIMIT 50').all(room.id);
    return { room, members: members(room.id), messages: page, receipts, events, has_older: hasOlder };
  });
  app.post(`${prefix}/:id/members/:memberId/resource-link`, async (req, reply) => {
    const { id, memberId } = req.params as { id: string; memberId: string };
    const room = getRoom(id); active(room);
    const member = members(room.id).find((item) => item.id === memberId && !item.revoked_at && !item.removed_at);
    if (!member) throw new JarvisError('NOT_FOUND', 'active participant not found');
    const capability = `${member.id}_${randomBytes(32).toString('base64url')}`;
    const agentTokenHash = hash(resourceAgentToken(capability));
    db.transaction(() => {
      const previous = db.prepare('SELECT token_hash FROM machine_resource_links WHERE member_id = ?').get(member.id) as { token_hash: string } | undefined;
      if (previous) db.prepare('DELETE FROM machine_member_tokens WHERE token_hash = ? AND joined_at IS NULL').run(previous.token_hash);
      db.prepare('DELETE FROM machine_resource_links WHERE member_id = ?').run(member.id);
      db.prepare('INSERT INTO machine_member_tokens(token_hash, member_id, created_at) VALUES (?, ?, ?)').run(agentTokenHash, member.id, now());
      db.prepare('INSERT INTO machine_resource_links(member_id, capability_hash, token_hash, created_at) VALUES (?, ?, ?, ?)').run(member.id, hash(capability), agentTokenHash, now());
      event(room.id, 'resource_link_created', member.id);
    })();
    return reply.header('cache-control', 'no-store').send({ path: `/api/machine-room/resources/${member.id}#${capability}` });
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
  app.post(`${prefix}/:id/remove-member`, async (req) => {
    const room = getRoom((req.params as { id: string }).id); active(room);
    const id = text(body(req).id, 100, true);
    const result = db.prepare('UPDATE machine_members SET removed_at = COALESCE(removed_at, ?), revoked_at = COALESCE(revoked_at, ?) WHERE id = ? AND room_id = ?').run(now(), now(), id, room.id);
    if (!result.changes) throw new JarvisError('NOT_FOUND', 'participant not found');
    event(room.id, 'member_removed', id);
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
  app.get(`${prefix}/agent/members`, async (req, reply) => {
    const { member, room } = authenticate(req); active(room);
    reply.header('cache-control', 'no-store');
    return { memberId: member.id, members: members(room.id).map((item) => ({ id: item.id, name: item.name, role: item.role, status: item.status, revoked: !!item.revoked_at, removed: !!item.removed_at })) };
  });
  // History is an explicit room-wide view, including directed messages. Poll stays recipient-filtered.
  app.get(`${prefix}/agent/history`, async (req, reply) => {
    const { member, room } = authenticate(req); active(room);
    const query = req.query as Record<string, unknown>;
    const integer = (value: unknown, fallback: number, min: number, max: number): number => {
      if (value === undefined) return fallback;
      if (typeof value !== 'string' || !/^\d+$/.test(value)) return fail('invalid history parameter');
      const n = Number(value);
      if (!Number.isSafeInteger(n) || n < min || n > max) return fail('invalid history parameter');
      return n;
    };
    if (query.before !== undefined && query.after !== undefined) fail('use either before or after');
    const limit = integer(query.limit, 30, 1, 100);
    const chars = integer(query.body_chars, 1000, 0, 16000);
    const after = query.after === undefined ? null : integer(query.after, 0, 0, Number.MAX_SAFE_INTEGER);
    const before = query.before === undefined ? null : integer(query.before, 0, 0, Number.MAX_SAFE_INTEGER);
    const scope = query.scope ?? 'all';
    if (scope !== 'all' && scope !== 'visible') fail('scope must be all or visible');
    const conditions = ['room_id = ?'];
    const params: Array<string | number> = [room.id];
    if (scope === 'visible') { conditions.push('(recipient IS NULL OR recipient = ? OR sender = ?)'); params.push(member.id, member.id); }
    if (after !== null) { conditions.push('seq > ?'); params.push(after); }
    if (before !== null) { conditions.push('seq < ?'); params.push(before); }
    if (query.sender !== undefined) { conditions.push('sender = ?'); params.push(text(query.sender, 100, true)); }
    if (query.recipient !== undefined) {
      const recipient = text(query.recipient, 100, true);
      if (recipient === 'broadcast') conditions.push('recipient IS NULL');
      else { conditions.push('recipient = ?'); params.push(recipient); }
    }
    if (query.q !== undefined) { conditions.push('instr(lower(body), lower(?)) > 0'); params.push(text(query.q, 100, true)); }
    const order = after !== null ? 'ASC' : 'DESC';
    const rows = db.prepare(`SELECT seq, sender, recipient, created_at, sender_status, substr(body, 1, ?) AS body, length(body) AS body_length FROM machine_messages WHERE ${conditions.join(' AND ')} ORDER BY seq ${order} LIMIT ?`).all(chars, ...params, limit + 1) as Array<{ seq: number; body: string; body_length: number }>;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).map(({ body_length, ...item }) => ({ ...item, body_truncated: body_length > chars }));
    reply.header('cache-control', 'no-store');
    return { messages: page, scope, has_more: hasMore, next_before: after === null && page.length ? page[page.length - 1]!.seq : null, next_after: after !== null && page.length ? page[page.length - 1]!.seq : null };
  });
  app.get(`${prefix}/agent/overview`, async (req, reply) => {
    const { member, room } = authenticate(req);
    const counts = db.prepare(`SELECT COUNT(*) AS unread, SUM(CASE WHEN m.recipient = ? THEN 1 ELSE 0 END) AS directed, MIN(m.seq) AS first_unread FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NULL`).get(member.id, member.id, room.id) as { unread: number; directed: number | null; first_unread: number | null };
    const lastRead = db.prepare('SELECT MAX(r.message_seq) AS seq FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NOT NULL').get(member.id, room.id) as { seq: number | null };
    return reply.header('cache-control', 'no-store').send({ room_id: room.id, room_name: room.name, closed: Boolean(room.closed_at), member_id: member.id, name: member.name, role: member.role, rules_version: room.rules_version, acknowledged_version: member.ack_version, unread: counts.unread, directed_unread: counts.directed ?? 0, first_unread: counts.first_unread, last_read: lastRead.seq, note: 'last_read is not a contiguous cursor; earlier unread messages may exist.' });
  });
  app.get(`${prefix}/agent/poll`, async (req) => {
    const { member, room, tokenHash } = authenticate(req);
    if (room.closed_at) {
      if (Date.now() - Date.parse(room.closed_at) > 24 * 60 * 60 * 1000) throw new JarvisError('UNAUTHENTICATED', 'room credential expired');
      return { closed: true, reason: 'La sala fue desconectada manualmente' };
    }
    db.transaction(() => {
      db.prepare('UPDATE machine_member_tokens SET joined_at = COALESCE(joined_at, ?) WHERE token_hash = ? AND member_id = ?').run(now(), tokenHash, member.id);
      const used = db.prepare('DELETE FROM machine_resource_links WHERE member_id = ? AND token_hash = ?').run(member.id, tokenHash);
      if (used.changes) event(room.id, 'resource_link_used', member.id);
    })();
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
    if (!found) {
      const message = db.prepare('SELECT seq FROM machine_messages WHERE seq = ? AND room_id = ?').get(data.seq, room.id);
      if (!message) throw new JarvisError('NOT_FOUND', 'message not found in this room');
      return { ok: true, recorded: false, reason: 'no receipt assigned to this participant' };
    }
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
