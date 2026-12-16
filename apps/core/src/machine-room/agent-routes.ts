/**
 * El protocolo de un participante: sondeo, estado, recibos, mensajes, propuestas, tareas y flujo en vivo.
 *
 * Las reglas generales no se escriben desde aquí: se proponen y se acuerdan. El contexto —el estado
 * vivo de la sala— sí, con versión esperada o añadiendo al final (ver docs.ts).
 */
import type { FastifyInstance } from 'fastify';
import { JarvisError } from '@jarvis/contracts';
import { LEASE_MS, body, fail, now, text, type Member, type Room } from './context.js';
import { lineDiff } from './docs.js';
import { openRoomStream } from './stream.js';
import type { RoomModules } from './routes.js';

const MODES = new Set(['stream', 'poll', 'manual']);
const HEALTH = new Set(['ok', 'degraded', 'target_unreachable']);
const prefix = '/api/machine-room/agent';

/** El origen público con el que el cliente llegó, para darle un comando de instalación que funcione. */
function originOf(headers: Record<string, string | string[] | undefined>): string | null {
  const first = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v)?.split(',')[0]?.trim();
  const host = first(headers['x-forwarded-host']) ?? first(headers.host);
  if (!host || !/^[a-zA-Z0-9.-]+(:\d+)?$/.test(host) || /^(core|localhost|127\.)/.test(host)) return null;
  const proto = first(headers['x-forwarded-proto']) === 'http' ? 'http' : 'https';
  return `${proto}://${host}`;
}

export function registerAgentRoutes(app: FastifyInstance, { ctx, docs, roles, tasks, attention, board }: RoomModules): void {
  const db = ctx.services.db;
  const integer = (value: unknown, fallback: number, min: number, max: number): number => {
    if (value === undefined) return fallback;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return fail('invalid parameter');
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < min || n > max) return fail('invalid parameter');
    return n;
  };
  const MESSAGE_FIELDS = 'm.seq, m.sender, m.recipient, m.body, m.created_at, m.sender_status, m.kind, m.important, m.important_reason, m.incident_ref, m.reply_to, m.approval, m.approval_note';
  /** `delivery` es el estado de cada mensaje para quien sondea: una sesión nueva no repite lo ya entregado o leído. */
  const messages = (room: string, after: number, member: string): unknown[] => db.prepare(`SELECT ${MESSAGE_FIELDS},
    CASE WHEN r.member_id IS NULL THEN 'none' WHEN r.read_at IS NOT NULL THEN 'read' WHEN r.queued_at IS NOT NULL THEN 'queued' ELSE 'pending' END AS delivery
    FROM machine_messages m LEFT JOIN machine_message_receipts r ON r.message_seq = m.seq AND r.member_id = ?
    WHERE m.room_id = ? AND m.seq > ? AND (m.recipient IS NULL OR m.recipient = ? OR m.sender = ?) ORDER BY m.seq LIMIT 200`).all(member, room, after, member, member);
  /**
   * Lo que un cursor de Windows dejó atrás sin recibir (los clientes anteriores compartían cursor entre
   * participantes de una misma carpeta). Ese cliente muestra cualquier entrante del sondeo aunque sea
   * anterior a su cursor, así que basta con volver a incluirlo, sin actualizarlo. Una escucha sólo recibe
   * lo que nunca llegó; una consulta suelta incluye además lo no leído, para que `done` pueda cerrarlo.
   */
  const stranded = (room: string, after: number, member: string, listener: boolean): unknown[] => db.prepare(`SELECT ${MESSAGE_FIELDS},
    CASE WHEN r.queued_at IS NOT NULL THEN 'queued' ELSE 'pending' END AS delivery
    FROM machine_messages m JOIN machine_message_receipts r ON r.message_seq = m.seq AND r.member_id = ?
    WHERE m.room_id = ? AND m.seq <= ? AND r.read_at IS NULL ${listener ? 'AND r.received_at IS NULL' : ''} AND m.created_at > ? AND m.created_at < ? ORDER BY m.seq LIMIT 20`)
    .all(member, room, after, new Date(Date.now() - 24 * 3600_000).toISOString(), new Date(Date.now() - (listener ? 60_000 : 0) + 1000).toISOString());
  const publicMember = (m: Member): Record<string, unknown> => ({
    id: m.id, name: m.name, role: m.role, role_name: m.role_name, role_responsibility: m.role_responsibility, role_limits: m.role_limits, role_version: m.role_version, role_confirmed: m.role_ack_version === m.role_version,
    status: m.status, revoked: !!m.revoked_at, removed: !!m.removed_at, seen_at: m.seen_at, receiver_seen_at: m.receiver_seen_at, receiver_host: m.receiver_host, receiver_provider: m.receiver_provider, receiver_version: m.receiver_version, receiver_mode: m.receiver_mode, receiver_health: m.receiver_health,
  });

  app.get(`${prefix}/skill`, async (req, reply) => {
    const { room } = ctx.authenticate(req);
    ctx.active(room);
    const { MACHINE_ROOM_SKILL } = await import('./skill.js');
    return reply.type('text/markdown; charset=utf-8').header('cache-control', 'no-store').send(MACHINE_ROOM_SKILL);
  });
  app.get(`${prefix}/members`, async (req, reply) => {
    const { member, room } = ctx.authenticate(req); ctx.active(room);
    reply.header('cache-control', 'no-store');
    const all = (req.query as { all?: string }).all === '1';
    return { memberId: member.id, members: ctx.members(room.id).filter((item) => all || (!item.revoked_at && !item.removed_at)).map(publicMember) };
  });

  // El historial de la sala es visible sólo para quien participó en cada mensaje: un dirigido no se filtra
  // por vista previa, contador ni resumen. El operador conserva visibilidad administrativa.
  app.get(`${prefix}/history`, async (req, reply) => {
    const { member, room } = ctx.authenticate(req); ctx.active(room);
    const query = req.query as Record<string, unknown>;
    if (query.before !== undefined && query.after !== undefined) fail('use either before or after');
    const limit = integer(query.limit, 30, 1, 100);
    const chars = integer(query.body_chars, 1000, 0, 16000);
    const after = query.after === undefined ? null : integer(query.after, 0, 0, Number.MAX_SAFE_INTEGER);
    const before = query.before === undefined ? null : integer(query.before, 0, 0, Number.MAX_SAFE_INTEGER);
    const scope = query.scope ?? 'visible';
    if (scope !== 'all' && scope !== 'visible') fail('scope must be visible (all is accepted for older clients and means visible)');
    const conditions = ['room_id = ?', '(recipient IS NULL OR recipient = ? OR sender = ?)'];
    const params: Array<string | number> = [room.id, member.id, member.id];
    if (after !== null) { conditions.push('seq > ?'); params.push(after); }
    if (before !== null) { conditions.push('seq < ?'); params.push(before); }
    if (query.sender !== undefined) { conditions.push('sender = ?'); params.push(text(query.sender, 100, true)); }
    if (query.important === '1') conditions.push('important = 1');
    if (query.recipient !== undefined) {
      const recipient = text(query.recipient, 100, true);
      if (recipient === 'broadcast') conditions.push('recipient IS NULL');
      else { conditions.push('recipient = ?'); params.push(recipient); }
    }
    if (query.q !== undefined) { conditions.push('instr(lower(body), lower(?)) > 0'); params.push(text(query.q, 100, true)); }
    const order = after !== null ? 'ASC' : 'DESC';
    const rows = db.prepare(`SELECT seq, sender, recipient, created_at, sender_status, kind, important, important_reason, incident_ref, reply_to, substr(body, 1, ?) AS body, length(body) AS body_length FROM machine_messages WHERE ${conditions.join(' AND ')} ORDER BY seq ${order} LIMIT ?`).all(chars, ...params, limit + 1) as Array<{ seq: number; body: string; body_length: number }>;
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).map(({ body_length, ...item }) => ({ ...item, body_truncated: body_length > chars }));
    reply.header('cache-control', 'no-store');
    return { messages: page, scope: 'visible', has_more: hasMore, next_before: after === null && page.length ? page[page.length - 1]!.seq : null, next_after: after !== null && page.length ? page[page.length - 1]!.seq : null };
  });

  const counts = (member: Member, room: Room): Record<string, unknown> => {
    const c = db.prepare('SELECT COUNT(*) AS unread, SUM(CASE WHEN m.recipient = ? THEN 1 ELSE 0 END) AS directed, MIN(m.seq) AS first_unread FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NULL').get(member.id, member.id, room.id) as { unread: number; directed: number | null; first_unread: number | null };
    const lastRead = db.prepare('SELECT MAX(r.message_seq) AS seq FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NOT NULL').get(member.id, room.id) as { seq: number | null };
    const pending = db.prepare('SELECT COUNT(*) AS n FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NULL AND r.queued_at IS NULL').get(member.id, room.id) as { n: number };
    const important = db.prepare('SELECT COUNT(*) AS n FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NULL AND m.important = 1').get(member.id, room.id) as { n: number };
    const bySender = db.prepare(`SELECT m.sender, COALESCE(s.name, CASE WHEN m.sender = 'user' THEN 'Usuario' WHEN m.sender = 'system' THEN 'Sala' ELSE 'Participante' END) AS name, COUNT(*) AS unread, SUM(CASE WHEN m.recipient = ? THEN 1 ELSE 0 END) AS directed, MIN(m.seq) AS first_seq, MAX(m.seq) AS last_seq FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq LEFT JOIN machine_members s ON s.id = m.sender WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NULL GROUP BY m.sender ORDER BY last_seq DESC`).all(member.id, member.id, room.id);
    return { unread: c.unread, directed_unread: c.directed ?? 0, first_unread: c.first_unread, last_read: lastRead.seq, pending_delivery: pending.n, important_unread: important.n, unread_by_sender: bySender, note: 'last_read is not a contiguous cursor; earlier unread messages may exist.' };
  };

  app.get(`${prefix}/overview`, async (req, reply) => {
    const { member, room } = ctx.authenticate(req);
    if (room.closed_at && Date.now() - Date.parse(room.closed_at) > 24 * 60 * 60 * 1000) throw new JarvisError('UNAUTHENTICATED', 'room credential expired');
    return reply.header('cache-control', 'no-store').send({
      ...counts(member, room), context_version: room.context_version, context_chars: room.context.length, rules_acknowledged: member.ack_version === room.rules_version,
      role_confirmed: member.role_ack_version === member.role_version, role_version: member.role_version, attention: attention.forMember(room, member).length,
      receiver_host: member.receiver_host, receiver_provider: member.receiver_provider, receiver_seen_at: member.receiver_seen_at, sync_cursor: ctx.latestSync(room.id),
      room_id: room.id, room_name: room.name, closed: Boolean(room.closed_at), member_id: member.id, name: member.name, role: member.role, rules_version: room.rules_version, acknowledged_version: member.ack_version,
    });
  });

  /** Una sola llamada lógica: objetivo, rol, integrantes, reglas, contexto, acuerdos, tareas y pendientes. */
  app.get(`${prefix}/state`, async (req, reply) => {
    const { member, room } = ctx.authenticate(req);
    const query = req.query as Record<string, string | undefined>;
    const active = ctx.activeMembers(room.id);
    const streaming = ctx.streamingMembers(room.id);
    const recent = db.prepare("SELECT seq, sender, recipient, created_at, important, kind, substr(body, 1, 300) AS preview FROM machine_messages WHERE room_id = ? AND (recipient IS NULL OR recipient = ? OR sender = ?) ORDER BY seq DESC LIMIT 8").all(room.id, member.id, member.id).reverse();
    const since = query.since === undefined ? null : integer(query.since, 0, 0, Number.MAX_SAFE_INTEGER);
    // Novedades sólo como diferencias: quien ya conocía una versión no necesita volver a leer el texto completo.
    const diffFrom = (doc: 'rules' | 'context', known: string | undefined): string | null => {
      if (known === undefined) return null;
      const version = integer(known, 0, 0, Number.MAX_SAFE_INTEGER);
      const current = docs.state(room, doc);
      if (version === current.version) return null;
      const old = db.prepare('SELECT content FROM machine_doc_versions WHERE room_id = ? AND doc = ? AND version = ?').get(room.id, doc, version) as { content: string | null } | undefined;
      return old?.content == null ? null : lineDiff(old.content, current.content);
    };
    reply.header('cache-control', 'no-store');
    return {
      room: { id: room.id, name: room.name, closed: !!room.closed_at },
      you: { id: member.id, name: member.name, role: { text: member.role, name: member.role_name, responsibility: member.role_responsibility, limits: member.role_limits, version: member.role_version, confirmed: member.role_ack_version === member.role_version }, rules_acknowledged: member.ack_version === room.rules_version },
      rules: { version: room.rules_version, doc_version: room.rules_doc_version, text: room.rules, member_rules: active.filter((m) => m.rules).map((m) => ({ name: m.name, rules: m.rules })) },
      context: { version: room.context_version, text: room.context },
      members: active.map((m) => ({ ...publicMember(m), listening: streaming.has(m.id) ? 'stream' : m.receiver_mode ?? null })),
      proposals: docs.list(room).filter((p) => p['status'] === 'open' || p['status'] === 'in_review'),
      tasks: tasks.forMember(room, member.id),
      attention: attention.forMember(room, member),
      inbox: counts(member, room),
      recent,
      sync: { cursor: ctx.latestSync(room.id), changes: since === null ? undefined : ctx.syncSince(room.id, since, { kind: 'member', id: member.id }, 200) },
      changes: { rules_diff: diffFrom('rules', query.rules_doc_version), context_diff: diffFrom('context', query.context_version) },
    };
  });

  app.get(`${prefix}/poll`, async (req) => {
    const { member, room, tokenHash } = ctx.authenticate(req);
    if (room.closed_at) {
      if (Date.now() - Date.parse(room.closed_at) > 24 * 60 * 60 * 1000) throw new JarvisError('UNAUTHENTICATED', 'room credential expired');
      return { closed: true, reason: 'La sala fue desconectada manualmente' };
    }
    const query = req.query as { after?: string; receiver?: string; provider?: string; version?: string; instance?: string; host?: string; takeover?: string; mode?: string; health?: string };
    const receiver = query.receiver === '1' && (query.provider === 'codex' || query.provider === 'claude' || query.provider === 'opencode') && typeof query.version === 'string' && /^[a-zA-Z0-9._-]{1,32}$/.test(query.version);
    const instance = typeof query.instance === 'string' && /^[a-zA-Z0-9-]{8,64}$/.test(query.instance) ? query.instance : null;
    const host = typeof query.host === 'string' && /^[a-zA-Z0-9._-]{1,64}$/.test(query.host) ? query.host : null;
    const mode = typeof query.mode === 'string' && MODES.has(query.mode) ? query.mode : 'poll';
    const health = typeof query.health === 'string' && HEALTH.has(query.health) ? query.health : 'ok';
    // Un solo receptor por participante. Los clientes anteriores no declaran instancia y no participan del bloqueo.
    if (receiver && instance && query.takeover !== '1') {
      const lease = db.prepare('SELECT receiver_instance, receiver_host, receiver_seen_at FROM machine_members WHERE id = ?').get(member.id) as { receiver_instance: string | null; receiver_host: string | null; receiver_seen_at: string | null };
      if (lease.receiver_instance && lease.receiver_instance !== instance && lease.receiver_seen_at && Date.now() - Date.parse(lease.receiver_seen_at) < LEASE_MS) {
        throw new JarvisError('CONFLICT', `another receiver is active for this participant${lease.receiver_host ? ` on host ${lease.receiver_host}` : ''}; stop it, or take over explicitly with --takeover`);
      }
    }
    ctx.committed(() => {
      db.prepare('UPDATE machine_member_tokens SET joined_at = COALESCE(joined_at, ?) WHERE token_hash = ? AND member_id = ?').run(now(), tokenHash, member.id);
      const used = db.prepare('DELETE FROM machine_resource_links WHERE member_id = ? AND token_hash = ?').run(member.id, tokenHash);
      if (used.changes) ctx.event(room.id, 'resource_link_used', member.id);
      if (!member.seen_at || Date.now() - Date.parse(member.seen_at) >= 45000) ctx.event(room.id, 'member_contact', member.id);
      db.prepare('UPDATE machine_members SET seen_at = ? WHERE id = ?').run(now(), member.id);
      if (receiver) {
        if (host && host !== member.receiver_host) ctx.event(room.id, 'receiver_host_changed', member.id);
        db.prepare('UPDATE machine_members SET receiver_seen_at = ?, receiver_provider = ?, receiver_version = ?, receiver_instance = ?, receiver_host = ?, receiver_mode = ?, receiver_health = ? WHERE id = ?').run(now(), query.provider, query.version, instance, host, mode, health, member.id);
        // Sólo los cambios —no cada latido— llegan en vivo a la pantalla de la sala.
        if (mode !== member.receiver_mode || health !== (member.receiver_health ?? 'ok') || host !== member.receiver_host) ctx.sync(room.id, 'presence', { entity: member.id, data: { mode, health } });
      }
    });
    // Un cliente viejo no sabe que hay tareas, contexto vivo ni aprobaciones: se le dice una vez.
    if (receiver && !room.closed_at) board.noticeOutdated(room, member, query.version as string, originOf(req.headers));
    const input = Number(query.after ?? 0);
    const after = Number.isSafeInteger(input) && input >= 0 ? input : 0;
    const fresh = ctx.getRoom(room.id);
    const delivered = [...(req.headers['user-agent'] === 'jarvis-room-client' ? stranded(room.id, after, member.id, receiver) : []), ...messages(room.id, after, member.id)];
    const current = receiver ? ctx.memberOf(room.id, member.id)! : null;
    return {
      closed: false, memberId: member.id, room: fresh, members: ctx.members(room.id),
      messages: delivered, sync_cursor: ctx.latestSync(room.id),
      // Lo que quedó sin resolver, calculado por el servidor; el watchdog del receptor decide cuándo despertar a la IA.
      ...(current ? { attention: attention.forMember(fresh, current) } : {}),
      // El tablero va con los mensajes: es el único momento en que el modelo mira la sala.
      ...(current && delivered.length > 0 ? { board: board.forMember(fresh, current, delivered as Array<{ seq: number; sender: string; kind?: string | null; body: string }>) } : {}),
    };
  });

  app.post(`${prefix}/ack`, async (req) => {
    const { member, room } = ctx.authenticate(req); ctx.active(room);
    const data = body(req);
    if (data.version === undefined && data.role_version === undefined) fail('version or role_version is required');
    ctx.committed(() => {
      if (data.version !== undefined) {
        if (data.version !== room.rules_version) fail('rules changed; poll again');
        db.prepare('UPDATE machine_members SET ack_version = ?, seen_at = ? WHERE id = ?').run(room.rules_version, now(), member.id);
        ctx.sync(room.id, 'member', { entity: member.id, author: member.id, data: { rules_ack: room.rules_version } });
        // Completar el alta cambia quién puede decidir.
        if (member.ack_version === 0) docs.participantsChanged(room.id);
      }
      if (data.role_version !== undefined) roles.acknowledge(member, data.role_version);
    });
    return { ok: true };
  });

  app.post(`${prefix}/receipt`, async (req) => {
    const { member, room } = ctx.authenticate(req); ctx.active(room);
    const data = body(req);
    if (!Number.isSafeInteger(data.seq) || (data.seq as number) <= 0 || (data.state !== 'received' && data.state !== 'queued' && data.state !== 'read')) fail('valid message sequence and receipt state required');
    const found = db.prepare('SELECT received_at, queued_at, read_at FROM machine_message_receipts WHERE message_seq = ? AND member_id = ?').get(data.seq, member.id) as { received_at: string | null; queued_at: string | null; read_at: string | null } | undefined;
    const message = db.prepare('SELECT seq, sender, recipient FROM machine_messages WHERE seq = ? AND room_id = ?').get(data.seq, room.id) as { seq: number; sender: string; recipient: string | null } | undefined;
    if (!found) {
      if (!message) throw new JarvisError('NOT_FOUND', 'message not found in this room');
      return { ok: true, recorded: false, reason: 'no receipt assigned to this participant' };
    }
    const column = data.state === 'received' ? 'received_at' : data.state === 'queued' ? 'queued_at' : 'read_at';
    const already = data.state === 'received' ? found.received_at : data.state === 'queued' ? found.queued_at : found.read_at;
    if (!already) ctx.committed(() => {
      const stamp = now();
      if (data.state === 'received') db.prepare('UPDATE machine_message_receipts SET received_at = ? WHERE message_seq = ? AND member_id = ?').run(stamp, data.seq, member.id);
      else if (data.state === 'queued') db.prepare('UPDATE machine_message_receipts SET received_at = COALESCE(received_at, ?), queued_at = ? WHERE message_seq = ? AND member_id = ?').run(stamp, stamp, data.seq, member.id);
      else db.prepare('UPDATE machine_message_receipts SET received_at = COALESCE(received_at, ?), read_at = ? WHERE message_seq = ? AND member_id = ?').run(stamp, stamp, data.seq, member.id);
      ctx.event(room.id, `message_${data.state === 'queued' ? 'queued' : data.state === 'read' ? 'read' : 'received'}`, member.id);
      // Un recibo sólo existe para quienes ven ese mensaje.
      ctx.sync(room.id, 'receipt', { entity: data.seq as number, author: member.id, audience: message?.recipient ? [message.recipient, message.sender, member.id] : null, data: { state: data.state, column } });
    });
    return { ok: true };
  });

  app.post(`${prefix}/status`, async (req) => {
    const { member, room } = ctx.authenticate(req); ctx.acknowledged(member, room);
    const status = body(req).status;
    if (status !== 'idle' && status !== 'working') fail('status must be idle or working');
    ctx.committed(() => {
      db.prepare('UPDATE machine_members SET status = ?, seen_at = ? WHERE id = ?').run(status, now(), member.id);
      if (status !== member.status) { ctx.event(room.id, status === 'working' ? 'member_working' : 'member_idle', member.id); ctx.sync(room.id, 'presence', { entity: member.id, author: member.id, data: { status } }); }
    });
    return { ok: true };
  });

  app.post(`${prefix}/messages`, async (req) => {
    const { member, room } = ctx.authenticate(req); ctx.acknowledged(member, room);
    const result = ctx.postMessage(room, member.id, body(req));
    return { ok: true, seq: result.seq, duplicate: result.duplicate, recipient: result.recipient, ...(result.approval ? { approval: 'pending' } : {}) };
  });

  // Reglas personales: siguen siendo del agente. Cambiarlas obliga a todos a confirmar la versión.
  app.put(`${prefix}/rules`, async (req) => {
    const { member, room } = ctx.authenticate(req); ctx.acknowledged(member, room);
    const rules = text(body(req).rules, 16000);
    ctx.committed(() => {
      db.prepare('UPDATE machine_members SET rules = ? WHERE id = ?').run(rules, member.id);
      ctx.rulesChanged(room.id);
      ctx.sync(room.id, 'rules', { entity: 'personal', author: member.id, data: { personal: true } });
    });
    return { ok: true };
  });
  // El contexto es el estado vivo de la sala: se escribe directamente, con versión o añadiendo.
  app.put(`${prefix}/context`, async (req) => {
    const { member, room } = ctx.authenticate(req);
    return { ok: true, ...docs.agentContext(room, member, body(req)) };
  });

  // ---- propuestas -----------------------------------------------------------------------------------------
  app.get(`${prefix}/proposals`, async (req, reply) => { const { room } = ctx.authenticate(req); return reply.header('cache-control', 'no-store').send({ proposals: docs.list(room) }); });
  app.post(`${prefix}/proposals`, async (req) => { const { member, room } = ctx.authenticate(req); return { proposal: docs.create(room, member, body(req)) }; });
  app.put(`${prefix}/proposals/:id`, async (req) => { const { member, room } = ctx.authenticate(req); return { proposal: docs.revise(room, member, (req.params as { id: string }).id, body(req)) }; });
  app.post(`${prefix}/proposals/:id/vote`, async (req) => { const { member, room } = ctx.authenticate(req); return { proposal: docs.vote(room, member, (req.params as { id: string }).id, body(req)) }; });
  app.post(`${prefix}/proposals/:id/withdraw`, async (req) => { const { member, room } = ctx.authenticate(req); ctx.active(room); return { proposal: docs.withdraw(room, member, (req.params as { id: string }).id) }; });

  // ---- tareas --------------------------------------------------------------------------------------------
  app.get(`${prefix}/tasks`, async (req, reply) => { const { room } = ctx.authenticate(req); return reply.header('cache-control', 'no-store').send({ tasks: tasks.list(room) }); });
  app.post(`${prefix}/tasks`, async (req) => {
    const { member, room } = ctx.authenticate(req); ctx.acknowledged(member, room); ctx.roleCurrent(member);
    const data = body(req);
    const task = tasks.create(room, member.id, data);
    // Crear y tomar en un paso: lo habitual es registrar lo que uno mismo va a hacer.
    return { task: data.take === true && task['status'] === 'open' ? tasks.take(room, member, task['id'] as string) : task };
  });
  const taskId = (req: { params: unknown }): string => (req.params as { id: string }).id;
  app.post(`${prefix}/tasks/:id/take`, async (req) => { const { member, room } = ctx.authenticate(req); return { task: tasks.take(room, member, taskId(req)) }; });
  app.post(`${prefix}/tasks/:id/block`, async (req) => { const { member, room } = ctx.authenticate(req); return { task: tasks.block(room, member, taskId(req), body(req)) }; });
  app.post(`${prefix}/tasks/:id/unblock`, async (req) => { const { member, room } = ctx.authenticate(req); return { task: tasks.unblock(room, member, taskId(req)) }; });
  app.post(`${prefix}/tasks/:id/handoff`, async (req) => { const { member, room } = ctx.authenticate(req); return { task: tasks.handoff(room, member, taskId(req), body(req)) }; });
  app.post(`${prefix}/tasks/:id/accept-handoff`, async (req) => { const { member, room } = ctx.authenticate(req); return { task: tasks.acceptHandoff(room, member, taskId(req)) }; });
  app.post(`${prefix}/tasks/:id/deliver`, async (req) => { const { member, room } = ctx.authenticate(req); return { task: tasks.deliver(room, member, taskId(req), body(req)) }; });
  app.post(`${prefix}/tasks/:id/accept`, async (req) => { const { member, room } = ctx.authenticate(req); ctx.acknowledged(member, room); return { task: tasks.accept(room, member.id, taskId(req)) }; });

  /** Un receptor que se detiene a propósito deja libre su participante sin esperar a que venza. */
  app.post(`${prefix}/release`, async (req) => {
    const { member } = ctx.authenticate(req);
    const instance = text(body(req).instance, 64, true);
    const result = db.prepare('UPDATE machine_members SET receiver_instance = NULL WHERE id = ? AND receiver_instance = ?').run(member.id, instance);
    return { ok: true, released: result.changes > 0 };
  });

  app.get(`${prefix}/stream`, async (req, reply) => {
    const { member, room } = ctx.authenticate(req);
    openRoomStream(ctx, req, reply, room.id, { kind: 'member', id: member.id });
  });
}
