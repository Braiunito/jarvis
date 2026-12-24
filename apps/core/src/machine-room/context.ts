/**
 * Lo que comparten todas las rutas de la sala: acceso a datos, autenticación de participantes,
 * el registro de sincronización y el envío de mensajes.
 *
 * El registro de sincronización (`machine_room_sync`) es la garantía de entrega en vivo: se escribe
 * en la misma transacción que el cambio y se publica sólo después de confirmar. Es distinto de
 * `machine_room_events`, que sólo sirve de diagnóstico y está limitado a 1.000 filas globales.
 * El flujo (SSE) lleva identificadores, nunca contenido: el contenido sale siempre por las rutas de
 * lectura, que son las que aplican la visibilidad.
 */
import { createHash, randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { FastifyRequest } from 'fastify';
import { JarvisError } from '@jarvis/contracts';
import { identityOf } from '../app.js';
import type { CoreServices } from '../services.js';

export type Room = {
  id: string; name: string; created_at: string; closed_at: string | null; rules: string; rules_version: number; rules_doc_version: number;
  context: string; context_version: number; sync_floor: number; last_activity_at: string | null;
};
export type Member = {
  id: string; room_id: string; name: string; role: string; role_name: string; role_responsibility: string; role_limits: string; role_version: number; role_ack_version: number;
  rules: string; status: string; seen_at: string | null; receiver_seen_at: string | null; receiver_provider: string | null; receiver_version: string | null;
  receiver_host: string | null; receiver_mode: string | null; receiver_health: string | null; ack_version: number; revoked_at: string | null; removed_at: string | null;
  /** La conversación de Jarvis que entró con sus herramientas: no tiene receptor ni vota (ver agent-tools.ts). */
  workspace_id: string | null;
};
export type Viewer = { kind: 'operator' } | { kind: 'member'; id: string };
export type SyncRow = { id: number; type: string; entity: string | null; version: number | null; author: string | null; data: string | null; created_at: string };

export const MEMBER_COLUMNS = 'id, room_id, name, role, role_name, role_responsibility, role_limits, role_version, role_ack_version, rules, status, seen_at, receiver_seen_at, receiver_provider, receiver_version, receiver_host, receiver_mode, receiver_health, ack_version, revoked_at, removed_at, workspace_id';
export const hash = (token: string): string => createHash('sha256').update(token).digest('hex');
export const now = (): string => new Date().toISOString();
export const fail = (message: string): never => { throw new JarvisError('BAD_REQUEST', message); };
export const text = (value: unknown, max: number, required = false): string => {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) return fail(`text must be ${required ? 'nonempty and ' : ''}at most ${max} characters`);
  return value;
};
export const optionalText = (value: unknown, max: number): string => (value == null ? '' : text(value, max).trim());
export const body = (request: FastifyRequest): Record<string, unknown> => (request.body ?? {}) as Record<string, unknown>;

/** Un receptor que no sondea en este plazo deja libre su participante; supera la espera máxima entre reintentos. */
export const LEASE_MS = 180_000;
/** Un enlace de acceso que nadie llegó a usar deja de valer, junto con la credencial que entrega. */
export const LINK_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const expiredSince = (date: string, ttl: number): boolean => Date.now() - Date.parse(date) > ttl;
export const GUIDE_KEY_HINT = 'The # fragment of a participant link is only a guide key: use the client join command (or send it as Bearer to <link path>/guide) to obtain the participant token.';
const SYNC_RETENTION = 5000;
/**
 * Un pedido de visto bueno dirigido al operador escrito por un cliente que no sabe marcarlo. Sólo se
 * mira lo dirigido al operador: entre agentes «espero tu OK» es coordinación, no algo que deba sonar.
 */
const ASKS_APPROVAL = /\b(necesito|necesitamos|espero|esperamos|requiero|pido|aguardo|esperando|falta|sin)\b[^.\n]{0,40}\b(tu|su|el|un)\s+(ok|okay|visto bueno|aprobaci[oó]n|autorizaci[oó]n|confirmaci[oó]n|permiso)\b|\b(apruebas|autorizas|confirmas|me das el ok|das el ok)\b[^\n]{0,80}\?/i;
const OP_ID = /^[A-Za-z0-9_.:-]{8,80}$/;

type OpenStream = { room: string; member: string | null; close: (reason: string) => void };

export function createRoomContext(services: Pick<CoreServices, 'db' | 'alerts'>) {
  const db = services.db;
  const sent = new Map<string, number[]>();
  const bus = new EventEmitter();
  bus.setMaxListeners(0);
  const streams = new Set<OpenStream>();
  const pendingPublish = new Set<string>();

  const flushPublish = (): void => {
    if (db.inTransaction) return; // dentro de una transacción ajena: lo publica quien la confirme
    for (const room of pendingPublish) { bus.emit(room); bus.emit('*', room); }
    pendingPublish.clear();
  };
  /** Ejecuta `work` en una transacción y publica los cambios sólo si se confirmó. */
  function tx<T>(work: () => T): T {
    if (db.inTransaction) return work();
    try {
      return db.transaction(work)();
    } catch (error) {
      pendingPublish.clear(); // lo que se iba a publicar no llegó a confirmarse
      throw error;
    }
  }
  /** Como `tx`, y después de confirmar publica y reintenta las alertas pendientes. */
  const committed = <T>(work: () => T): T => { const result = tx(work); flushPublish(); flushAlerts(); return result; };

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
  const members = (id: string): Member[] => db.prepare(`SELECT ${MEMBER_COLUMNS} FROM machine_members WHERE room_id = ? ORDER BY name`).all(id) as Member[];
  const activeMembers = (id: string): Member[] => members(id).filter((m) => !m.revoked_at && !m.removed_at);
  const memberOf = (roomId: string, memberId: string): Member | undefined => db.prepare(`SELECT ${MEMBER_COLUMNS} FROM machine_members WHERE room_id = ? AND id = ?`).get(roomId, memberId) as Member | undefined;
  const rulesChanged = (id: string): void => { db.prepare('UPDATE machine_rooms SET rules_version = rules_version + 1 WHERE id = ?').run(id); };
  /** Actividad significativa de la sala: mensajes, roles, decisiones, documentos y cierre; no consultas, latidos ni recibos. */
  const touch = (roomId: string): void => { db.prepare('UPDATE machine_rooms SET last_activity_at = ? WHERE id = ?').run(now(), roomId); };

  // ---- registro de sincronización -------------------------------------------------------------
  function sync(roomId: string, type: string, o: { entity?: string | number | null; version?: number | null; author?: string | null; audience?: string[] | null; data?: Record<string, unknown> | null } = {}): number {
    const audience = o.audience && o.audience.length ? `,${[...new Set(o.audience)].join(',')},` : null;
    const result = db.prepare('INSERT INTO machine_room_sync(room_id, type, entity, version, author, audience, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(roomId, type, o.entity == null ? null : String(o.entity), o.version ?? null, o.author ?? null, audience, o.data ? JSON.stringify(o.data) : null, now());
    const id = Number(result.lastInsertRowid);
    if (id % 64 === 0) {
      const cut = db.prepare('SELECT id FROM machine_room_sync WHERE room_id = ? ORDER BY id DESC LIMIT 1 OFFSET ?').get(roomId, SYNC_RETENTION) as { id: number } | undefined;
      if (cut) {
        db.prepare('DELETE FROM machine_room_sync WHERE room_id = ? AND id <= ?').run(roomId, cut.id);
        db.prepare('UPDATE machine_rooms SET sync_floor = MAX(sync_floor, ?) WHERE id = ?').run(cut.id, roomId);
      }
    }
    pendingPublish.add(roomId);
    return id;
  }
  /** Para la lista de salas del operador: cambios de cualquier sala, sólo con identificadores. */
  const syncAllSince = (after: number, limit = 500): Array<{ id: number; room_id: string; type: string; entity: string | null }> =>
    db.prepare('SELECT id, room_id, type, entity FROM machine_room_sync WHERE id > ? ORDER BY id LIMIT ?').all(after, limit) as Array<{ id: number; room_id: string; type: string; entity: string | null }>;
  const latestSyncAny = (): number => (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM machine_room_sync').get() as { id: number }).id;
  const latestSync = (roomId: string): number => (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM machine_room_sync WHERE room_id = ?').get(roomId) as { id: number }).id;
  /** La visibilidad se aplica antes de emitir o reproducir: un mensaje dirigido no existe para quien no participa. */
  function syncSince(roomId: string, after: number, viewer: Viewer, limit = 500): SyncRow[] {
    if (viewer.kind === 'operator') return db.prepare('SELECT id, type, entity, version, author, data, created_at FROM machine_room_sync WHERE room_id = ? AND id > ? ORDER BY id LIMIT ?').all(roomId, after, limit) as SyncRow[];
    return db.prepare("SELECT id, type, entity, version, author, data, created_at FROM machine_room_sync WHERE room_id = ? AND id > ? AND (audience IS NULL OR instr(audience, ?) > 0) ORDER BY id LIMIT ?").all(roomId, after, `,${viewer.id},`, limit) as SyncRow[];
  }

  // ---- credenciales -----------------------------------------------------------------------------
  const authenticate = (request: FastifyRequest): { member: Member; room: Room; tokenHash: string } => {
    if (identityOf(request).userId !== 'svc:machine-room') throw new JarvisError('UNAUTHENTICATED', 'machine credential required');
    const token = request.headers['x-jarvis-room-token'];
    if (typeof token !== 'string' || token.length > 128) throw new JarvisError('UNAUTHENTICATED', 'machine credential required: send Authorization: Bearer <participant token>');
    const tokenHash = hash(token);
    const prefixed = MEMBER_COLUMNS.split(', ').map((c) => `m.${c}`).join(', ');
    const member = (db.prepare(`SELECT ${MEMBER_COLUMNS} FROM machine_members WHERE token_hash = ?`).get(tokenHash)
      ?? db.prepare(`SELECT ${prefixed} FROM machine_members m JOIN machine_member_tokens t ON t.member_id = m.id WHERE t.token_hash = ?`).get(tokenHash)) as Member | undefined;
    if (!member) {
      if (db.prepare('SELECT 1 FROM machine_resource_links WHERE capability_hash = ?').get(tokenHash)) throw new JarvisError('UNAUTHENTICATED', `invalid machine credential: this is a link guide key, not a participant token. ${GUIDE_KEY_HINT}`);
      throw new JarvisError('UNAUTHENTICATED', `invalid machine credential: unknown, replaced or deleted. ${GUIDE_KEY_HINT} If you already did, ask the human for a new link.`);
    }
    const unused = db.prepare('SELECT created_at FROM machine_member_tokens WHERE token_hash = ? AND joined_at IS NULL').get(tokenHash) as { created_at: string } | undefined;
    if (unused && expiredSince(unused.created_at, LINK_TTL_MS)) throw new JarvisError('UNAUTHENTICATED', 'invalid machine credential: its access link expired before it was used; ask the human for a new link.');
    if (member.revoked_at || member.removed_at) throw new JarvisError('UNAUTHENTICATED', 'invalid machine credential: this participant access was revoked by the room owner; ask the human for a new access.');
    return { member, room: getRoom(member.room_id), tokenHash };
  };
  const acknowledged = (member: Member, room: Room): void => {
    active(room);
    if (member.ack_version !== room.rules_version) fail('read and acknowledge the current rules first');
  };
  /** Decisiones que dependen del rol exigen haber confirmado la revisión vigente. */
  const roleCurrent = (member: Member): void => {
    if (member.role_ack_version !== member.role_version) throw new JarvisError('CONFLICT', `your role changed (revision ${member.role_version}); read it with state and confirm it with ack --role ${member.role_version} before deciding`);
  };

  // ---- conexiones abiertas ------------------------------------------------------------------------
  const registerStream = (stream: OpenStream): (() => void) => { streams.add(stream); return () => { streams.delete(stream); }; };
  const cutMember = (memberId: string, reason: string): void => { for (const s of [...streams]) if (s.member === memberId) s.close(reason); };
  const cutRoom = (roomId: string, reason: string): void => { for (const s of [...streams]) if (s.room === roomId && s.member !== null) s.close(reason); };
  const streamCount = (memberId: string): number => [...streams].filter((s) => s.member === memberId).length;
  const streamingMembers = (roomId: string): Set<string> => new Set([...streams].filter((s) => s.room === roomId && s.member).map((s) => s.member as string));

  // ---- mensajes -----------------------------------------------------------------------------------
  type MessageRow = { seq: number; sender: string; recipient: string | null; kind: string };
  type SendResult = { seq: number; duplicate: boolean; recipient: string | null; important: boolean; approval?: boolean };

  function postMessage(room: Room, sender: string, data: Record<string, unknown>, kind: 'chat' | 'system' = 'chat'): SendResult {
    active(room);
    const opId = data.op_id == null ? null : text(data.op_id, 80, true);
    if (opId !== null && !OP_ID.test(opId)) fail('op_id must be 8-80 characters of letters, digits and . _ : -');
    if (opId) {
      const prior = db.prepare('SELECT seq, recipient, important FROM machine_messages WHERE room_id = ? AND sender = ? AND op_id = ?').get(room.id, sender, opId) as { seq: number; recipient: string | null; important: number } | undefined;
      if (prior) return { seq: prior.seq, duplicate: true, recipient: prior.recipient, important: !!prior.important };
    }
    if (kind === 'chat') {
      const time = Date.now();
      const recent = (sent.get(sender) ?? []).filter((at) => at > time - 60_000);
      if (recent.length >= 30) throw new JarvisError('RATE_LIMITED', 'too many messages; try again later');
      sent.set(sender, [...recent, time]);
    }
    const content = text(data.body, 16000, true);

    // Alcance: una respuesta hereda el del mensaje original y ampliarlo exige pedirlo.
    let recipient: string | null = data.recipient == null || data.recipient === '' ? null : text(data.recipient, 100, true);
    const recipientGiven = recipient !== null;
    let replyTo: number | null = null;
    if (data.reply_to != null) {
      if (!Number.isSafeInteger(data.reply_to) || (data.reply_to as number) < 1) fail('reply_to must be a message sequence');
      const original = db.prepare('SELECT seq, sender, recipient, kind FROM machine_messages WHERE room_id = ? AND seq = ? AND (? = \'user\' OR recipient IS NULL OR recipient = ? OR sender = ?)').get(room.id, data.reply_to, sender, sender, sender) as MessageRow | undefined;
      if (!original) fail('reply_to does not refer to a message you can see in this room');
      replyTo = (data.reply_to as number);
      const directed = original!.recipient !== null && original!.kind !== 'system';
      if (directed && !recipientGiven) {
        if (data.audience === 'all') recipient = null;
        else if ('recipient' in data) fail('this reply targets a directed message: keep it directed, name another recipient, or send audience "all" to widen the audience explicitly');
        else recipient = original!.sender === sender ? original!.recipient : original!.sender;
      } else if (data.audience !== undefined && data.audience !== 'all') fail('audience can only be "all"');
    }
    if (recipient === sender) fail('a message cannot be addressed to its own sender');
    if (recipient === 'user') { if (sender === 'user') fail('the operator cannot address the operator'); }
    else if (recipient) {
      const target = memberOf(room.id, recipient);
      if (!target) fail('unknown recipient');
      if (target!.revoked_at || target!.removed_at) throw new JarvisError('CONFLICT', 'the recipient was revoked or removed; the message was not sent and not broadcast');
    }

    if (data.important !== undefined && typeof data.important !== 'boolean') fail('important must be true or false');
    if (data.approval !== undefined && typeof data.approval !== 'boolean') fail('approval must be true or false');
    if (data.critical !== undefined && typeof data.critical !== 'boolean') fail('critical must be true or false');
    // Pedir aprobación es sólo de los agentes, y siempre importante: es lo que los deja parados.
    const asksApproval = sender !== 'user' && sender !== 'system' && (data.approval === true
      || (data.approval === undefined && data.important !== true && recipient === 'user' && ASKS_APPROVAL.test(content)));
    if (data.approval === true && (sender === 'user' || sender === 'system')) fail('only agents ask for approval');
    const important = data.important === true || asksApproval;
    const reason = important
      ? (data.reason == null && asksApproval && data.approval !== true ? content.replace(/\s+/g, ' ').slice(0, 200) : text(data.reason, 200, true).trim())
      : null;
    const alertImportance = data.critical === true ? 'critical' : 'high';
    const incident = data.incident == null || data.incident === '' ? null : text(data.incident, 80, true).trim();

    const seq = tx(() => {
      const senderStatus = sender === 'user' || sender === 'system' ? null : (db.prepare('SELECT status FROM machine_members WHERE room_id = ? AND id = ?').get(room.id, sender) as { status: string } | undefined)?.status ?? null;
      const inserted = db.prepare('INSERT INTO machine_messages(room_id, sender, recipient, body, created_at, sender_status, kind, important, important_reason, incident_ref, reply_to, op_id, approval) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(room.id, sender, recipient, content, now(), senderStatus, kind, important ? 1 : 0, reason, incident, replyTo, opId, asksApproval ? 'pending' : null);
      const id = Number(inserted.lastInsertRowid);
      const receipt = db.prepare('INSERT INTO machine_message_receipts(message_seq, member_id) VALUES (?, ?)');
      if (recipient !== 'user') for (const member of members(room.id)) if (!member.revoked_at && member.id !== sender && (!recipient || recipient === member.id)) receipt.run(id, member.id);
      event(room.id, 'message_sent', sender === 'user' || sender === 'system' ? null : sender);
      const audience = recipient ? [recipient, sender] : null;
      sync(room.id, 'message', { entity: id, author: sender, audience, data: { important, reply_to: replyTo, kind, ...(asksApproval ? { approval: 'pending' } : {}) } });
      touch(room.id);
      // Sólo un mensaje de un agente marcado como importante genera una alerta personal, una por incidente.
      if (important && sender !== 'user' && sender !== 'system') {
        db.prepare('INSERT OR IGNORE INTO machine_room_alerts(room_id, message_seq, incident_key, reason, created_at, importance) VALUES (?, ?, ?, ?, ?, ?)')
          .run(room.id, id, asksApproval ? `approval:${id}` : incident ?? (opId ? `op:${opId}` : `msg:${id}`), reason!, now(), alertImportance);
      }
      db.prepare('DELETE FROM machine_messages WHERE room_id = ? AND seq NOT IN (SELECT seq FROM machine_messages WHERE room_id = ? ORDER BY seq DESC LIMIT 5000)').run(room.id, room.id);
      return id;
    });
    flushPublish();
    flushAlerts();
    return { seq, duplicate: false, recipient, important, approval: asksApproval };
  }

  /**
   * Salida transaccional de alertas: reintenta aparte del envío, así que un reinicio no duplica ni pierde.
   *
   * Cada aviso dice en qué sala, quién y qué hace falta, lleva el mensaje entero en el detalle y abre
   * la sala en ese mensaje. Un pedido de aprobación lleva su propia clave para que, al decidirlo, la
   * misma alerta pase a «aprobado» o «rechazado».
   */
  function flushAlerts(): void {
    if (db.inTransaction) return;
    const rows = db.prepare(`SELECT a.id, a.room_id, a.message_seq, a.reason, a.importance, r.name, m.sender, m.recipient, m.body, m.approval, s.name AS sender_name, t.name AS recipient_name
      FROM machine_room_alerts a JOIN machine_rooms r ON r.id = a.room_id LEFT JOIN machine_messages m ON m.seq = a.message_seq
      LEFT JOIN machine_members s ON s.id = m.sender LEFT JOIN machine_members t ON t.id = m.recipient
      WHERE a.sent_at IS NULL ORDER BY a.id LIMIT 20`).all() as Array<{ id: number; room_id: string; message_seq: number; reason: string; importance: string; name: string; sender: string | null; recipient: string | null; body: string | null; approval: string | null; sender_name: string | null; recipient_name: string | null }>;
    for (const row of rows) {
      const room = row.name?.trim() || `Sala ${row.room_id.slice(0, 8)}`;
      const who = row.sender_name ?? 'Una máquina';
      const link = `/machine-room/${row.room_id}?message=${row.message_seq}`;
      const approval = row.approval === 'pending';
      const to = row.recipient === 'user' ? 'a ti' : row.recipient_name ? `a ${row.recipient_name}` : 'a toda la sala';
      const alert = services.alerts.notify({
        title: approval ? `${who} necesita tu OK · ${room}` : `${room} · ${who}: ${row.reason}`.slice(0, 200),
        body: approval ? row.reason.slice(0, 300) : `${row.reason.slice(0, 200)}\nMensaje #${row.message_seq} de ${who} ${to}.`,
        detail: [`**Sala:** ${room}`, `**De:** ${who} → ${to}`, `**Mensaje #${row.message_seq}**`, row.body ? `---\n\n${row.body.slice(0, 15000)}` : null,
          approval ? '---\n\nAprueba o rechaza desde la sala: la respuesta le llega a quien lo pidió y esta alerta se actualiza sola.' : null].filter(Boolean).join('\n\n'),
        importance: row.importance === 'critical' ? 'critical' : 'high',
        link,
        actions: [{ label: approval ? 'Revisar y decidir' : 'Abrir en la sala', href: link }, { label: 'Ver la sala', href: `/machine-room/${row.room_id}` }],
        key: `room:${row.room_id}:msg:${row.message_seq}`,
        origin: { kind: 'jarvis', host: 'jarvis', app: 'sala' },
      });
      if (alert) db.prepare('UPDATE machine_room_alerts SET sent_at = ? WHERE id = ?').run(now(), row.id);
    }
  }

  /**
   * La decisión del operador sobre un pedido de aprobación: le llega a quien lo pidió como respuesta
   * dirigida a su mensaje, y la alerta del pedido se convierte en la del resultado, ya leída y sin sonar.
   */
  function decideApproval(room: Room, seq: number, decision: unknown, note: unknown): { seq: number; reply: number } {
    active(room);
    if (decision !== 'approve' && decision !== 'reject') fail('decision must be approve or reject');
    const extra = note == null || note === '' ? '' : text(note, 2000).trim();
    const message = db.prepare('SELECT seq, sender, recipient, approval FROM machine_messages WHERE room_id = ? AND seq = ?').get(room.id, seq) as { seq: number; sender: string; recipient: string | null; approval: string | null } | undefined;
    if (!message) throw new JarvisError('NOT_FOUND', 'message not found in this room');
    if (message.approval !== 'pending') throw new JarvisError('CONFLICT', message.approval ? `already ${message.approval === 'approved' ? 'approved' : 'rejected'}` : 'this message does not ask for approval');
    const approved = decision === 'approve';
    const reply = tx(() => {
      db.prepare('UPDATE machine_messages SET approval = ?, approval_note = ?, approval_at = ? WHERE seq = ?').run(approved ? 'approved' : 'rejected', extra || null, now(), seq);
      const sender = memberOf(room.id, message.sender);
      const audience = message.recipient ? [message.recipient, message.sender] : null;
      sync(room.id, 'message', { entity: seq, author: 'user', audience, data: { approval: approved ? 'approved' : 'rejected' } });
      event(room.id, approved ? 'approval_granted' : 'approval_rejected', message.sender);
      if (!sender || sender.revoked_at || sender.removed_at) return 0;
      return postMessage(room, 'user', { body: `${approved ? '✅ Aprobado' : '❌ Rechazado'}${extra ? `: ${extra}` : '.'}`, recipient: message.sender, reply_to: seq }).seq;
    });
    flushPublish();
    const alerts = services.alerts;
    const name = db.prepare('SELECT name FROM machine_members WHERE id = ?').get(message.sender) as { name: string } | undefined;
    const roomName = room.name?.trim() || `Sala ${room.id.slice(0, 8)}`;
    const resolved = alerts.notify({
      title: `${approved ? 'Aprobado' : 'Rechazado'} · ${name?.name ?? 'pedido'} en ${roomName}`,
      body: extra || (approved ? 'Le llegó tu aprobación.' : 'Le llegó tu rechazo.'),
      importance: 'low',
      link: `/machine-room/${room.id}?message=${seq}`,
      key: `room:${room.id}:msg:${seq}`,
      quiet: true,
      origin: { kind: 'jarvis', host: 'jarvis', app: 'sala' },
    });
    if (resolved) alerts.markRead({ ids: [resolved.id] });
    return { seq, reply };
  }

  const newId = (): string => randomUUID();
  return {
    services, bus, tx, committed, flushPublish, event, getRoom, active, members, activeMembers, memberOf, rulesChanged, touch, sync, latestSync, latestSyncAny, syncAllSince, syncSince,
    authenticate, acknowledged, roleCurrent, registerStream, cutMember, cutRoom, streamCount, streamingMembers, postMessage, flushAlerts, decideApproval, newId,
  };
}

export type RoomContext = ReturnType<typeof createRoomContext>;
