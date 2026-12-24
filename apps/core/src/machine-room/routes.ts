import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { JarvisError } from '@jarvis/contracts';
import { identityOf } from '../app.js';
import type { CoreServices } from '../services.js';
import { MACHINE_ROOM_SKILL } from './skill.js';
import { ROOM_QUICKSTART, resourceAgentToken, resourceMemberId, roomResourceIndex } from './resource-index.js';
import {
  LINK_TTL_MS, MEMBER_COLUMNS, body, createRoomContext, expiredSince, fail, hash, now, optionalText, text,
  type Member, type Room, type RoomContext,
} from './context.js';
import { DOCS, createDocs, type Doc, type RoomDocs } from './docs.js';
import { createRoles, composeRole, type RoomRoles } from './roles.js';
import { createTasks, type RoomTasks } from './tasks.js';
import { createAttention, type RoomAttention } from './attention.js';
import { createBoard, type RoomBoard } from './board.js';
import { openOperatorFeed, openRoomStream } from './stream.js';
import { registerAgentRoutes } from './agent-routes.js';

export type RoomModules = { ctx: RoomContext; docs: RoomDocs; roles: RoomRoles; tasks: RoomTasks; attention: RoomAttention; board: RoomBoard };

const MESSAGE_COLUMNS = 'seq, sender, recipient, body, created_at, sender_status, kind, important, important_reason, incident_ref, reply_to, approval, approval_note, approval_at';

/** Uno por core: quien escucha una sala está suscrito a este contexto, y lo que se escriba por otro no le llega. */
export function createRoom(services: Pick<CoreServices, 'db' | 'alerts'>): RoomModules {
  const ctx = createRoomContext(services);
  const docs = createDocs(ctx);
  const tasks = createTasks(ctx);
  return { ctx, docs, roles: createRoles(ctx), tasks, attention: createAttention(ctx, docs, tasks), board: createBoard(ctx, tasks, docs) };
}

export function registerMachineRoomRoutes(app: FastifyInstance, services: CoreServices): void {
  const modules = services.room;
  const { ctx, docs, roles, tasks, attention } = modules;
  const db = ctx.services.db;
  const prefix = '/api/machine-room';

  // Lo que debe ocurrir aunque nadie esté mirando: vencer propuestas y reintentar alertas pendientes.
  const sweeper = setInterval(() => { try { docs.expire(); ctx.flushAlerts(); attention.sweepReceivers(); } catch { /* el siguiente ciclo lo reintenta */ } }, 30_000);
  sweeper.unref?.();
  app.addHook('onClose', async () => { clearInterval(sweeper); });
  try { ctx.flushAlerts(); } catch { /* sin alertas pendientes que reintentar */ }

  const resourceMember = (req: FastifyRequest): { member: Member; room: Room; tokenHash: string } => {
    if (identityOf(req).userId !== 'svc:room-resource') throw new JarvisError('UNAUTHENTICATED', 'resource credential required');
    const capability = req.headers['x-jarvis-room-token'];
    const expired = 'invalid resource credential: this link expired, or was already used, replaced or revoked. Reuse your existing profile, or ask the human to copy a new link.';
    const id = typeof capability === 'string' ? resourceMemberId(capability) : null;
    const link = id && typeof capability === 'string' ? db.prepare('SELECT token_hash, created_at FROM machine_resource_links WHERE member_id = ? AND capability_hash = ?').get(id, hash(capability)) as { token_hash: string; created_at: string } | undefined : undefined;
    const member = link && id ? ctx.memberOf((db.prepare('SELECT room_id FROM machine_members WHERE id = ?').get(id) as { room_id: string } | undefined)?.room_id ?? '', id) : undefined;
    if (!member || member.revoked_at || member.removed_at || expiredSince(link!.created_at, LINK_TTL_MS)) throw new JarvisError('UNAUTHENTICATED', expired);
    const room = ctx.getRoom(member.room_id); ctx.active(room);
    return { member, room, tokenHash: link!.token_hash };
  };

  /** Un enlace temporal de un solo uso que se canjea por la credencial local; el anterior pendiente queda sin efecto. */
  const issueLink = (room: Room, member: Member): string => {
    const capability = `${member.id}_${randomBytes(32).toString('base64url')}`;
    const agentTokenHash = hash(resourceAgentToken(capability));
    ctx.committed(() => {
      const previous = db.prepare('SELECT token_hash FROM machine_resource_links WHERE member_id = ?').get(member.id) as { token_hash: string } | undefined;
      if (previous) db.prepare('DELETE FROM machine_member_tokens WHERE token_hash = ? AND joined_at IS NULL').run(previous.token_hash);
      db.prepare('DELETE FROM machine_resource_links WHERE member_id = ?').run(member.id);
      db.prepare('INSERT INTO machine_member_tokens(token_hash, member_id, created_at) VALUES (?, ?, ?)').run(agentTokenHash, member.id, now());
      db.prepare('INSERT INTO machine_resource_links(member_id, capability_hash, token_hash, created_at) VALUES (?, ?, ?, ?)').run(member.id, hash(capability), agentTokenHash, now());
      ctx.event(room.id, 'resource_link_created', member.id);
    });
    return `/api/machine-room/resources/${member.id}#${capability}`;
  };

  app.get(`${prefix}/resource-index/member/:memberId`, async (req, reply) => {
    if (identityOf(req).userId !== 'svc:room-resource') throw new JarvisError('UNAUTHENTICATED', 'resource access required');
    const { memberId } = req.params as { memberId: string };
    const member = db.prepare('SELECT room_id, revoked_at, removed_at FROM machine_members WHERE id = ?').get(memberId) as Pick<Member, 'room_id' | 'revoked_at' | 'removed_at'> | undefined;
    const pending = db.prepare('SELECT created_at FROM machine_resource_links WHERE member_id = ?').get(memberId) as { created_at: string } | undefined;
    if (!member || member.revoked_at || member.removed_at || !pending || expiredSince(pending.created_at, LINK_TTL_MS)) throw new JarvisError('NOT_FOUND', 'resource not found');
    ctx.active(ctx.getRoom(member.room_id));
    const index = roomResourceIndex();
    return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send({
      ...index, quickstart: ROOM_QUICKSTART, resources: [...index.resources, { id: 'access-guide', title: 'Guía de acceso de este participante', href: `/api/machine-room/resources/${memberId}/guide`, type: 'application/json', authentication: 'El enlace recibido termina en #CLAVE. Extrae la CLAVE localmente y solicita esta guía con la cabecera Authorization: Bearer CLAVE; nunca envíes la clave en la URL.' }],
    });
  });
  app.get(`${prefix}/resource-index/guide/:memberId`, async (req, reply) => {
    const { member, room, tokenHash } = resourceMember(req);
    if ((req.params as { memberId: string }).memberId !== member.id) throw new JarvisError('UNAUTHENTICATED', 'resource credential mismatch');
    const agentToken = resourceAgentToken(req.headers['x-jarvis-room-token'] as string);
    if (hash(agentToken) !== tokenHash) throw new JarvisError('UNAUTHENTICATED', 'resource credential expired');
    return reply.header('cache-control', 'no-store').header('referrer-policy', 'no-referrer').send({
      room_id: room.id, room_name: room.name, member_id: member.id, participant: member.name, role: member.role, token: agentToken,
      instructions: ['No imprimas esta respuesta: contiene tu credencial. El fragmento del enlace es la clave de esta guía, no la credencial ni el ID de la sala.', 'Usa el comando join del cliente de tu plataforma (receiver.py en Linux/macOS, windows-client.py en Windows) pasando el enlace por stdin; guarda la configuración sin mostrar secretos y muestra identidad, reglas y pendientes. No reemplaces perfiles ni detengas procesos existentes.', 'Lee las reglas, confirma su versión con ack y activa la escucha según la guía de tu plataforma. El rol orienta tu trabajo y no altera permisos.', 'Lee el estado de la sala con state antes del historial; consulta el historial solo cuando haga falta y confirma lectura solo de lo leído.', 'Los cambios a las reglas generales y al contexto se proponen y se acuerdan con los demás agentes (proposals); nunca se escriben por tu cuenta. Marca un mensaje como importante solo si el operador debe intervenir ya.', 'Comparte resultados, bloqueos y quién sigue; una cola aceptada no demuestra lectura. No incluyas el token en mensajes, URLs, registros ni código.'],
    });
  });
  app.get(`${prefix}/resources`, async (_req, reply) => reply.header('cache-control', 'no-store').send(roomResourceIndex()));
  app.get(`${prefix}/skill`, async (_req, reply) => reply.type('text/markdown; charset=utf-8').header('content-disposition', 'attachment; filename=SKILL.md').send(MACHINE_ROOM_SKILL));

  // ---- lista de salas ---------------------------------------------------------------------------------
  app.get(`${prefix}/stream`, async (req, reply) => { openOperatorFeed(ctx, req, reply); });
  /** Dos grupos, cada uno con su propia paginación, por última actividad significativa y con desempate estable. */
  app.get(prefix, async (req) => {
    const query = req.query as { status?: string; limit?: string; offset?: string; q?: string };
    const status = query.status === 'open' || query.status === 'closed' ? query.status : 'all';
    const number = (value: string | undefined, fallback: number, max: number): number => {
      if (value === undefined) return fallback;
      if (!/^\d+$/.test(value) || Number(value) > max) return fail('invalid pagination parameter');
      return Number(value);
    };
    const offset = number(query.offset, 0, 1_000_000);
    const search = typeof query.q === 'string' ? query.q.trim().slice(0, 100).toLowerCase() : '';
    const filter = search ? 'AND (lower(r.name) LIKE @like OR r.id LIKE @prefix OR EXISTS (SELECT 1 FROM machine_members m WHERE m.room_id = r.id AND m.removed_at IS NULL AND lower(m.name) LIKE @like))' : '';
    const params = { like: `%${search.replace(/[%_]/g, '')}%`, prefix: `${search.replace(/[%_]/g, '')}%` };
    const page = (closed: boolean, limit: number, skip: number): unknown[] => db.prepare(`SELECT r.*, COALESCE(r.last_activity_at, r.created_at) AS activity,
        (SELECT COUNT(*) FROM machine_members m WHERE m.room_id = r.id AND m.removed_at IS NULL AND m.revoked_at IS NULL) AS participants,
        (SELECT COUNT(*) FROM machine_messages x WHERE x.room_id = r.id) AS message_count,
        (SELECT COALESCE(MAX(seq), 0) FROM machine_messages x WHERE x.room_id = r.id) AS last_seq,
        (SELECT COALESCE(MAX(seq), 0) FROM machine_messages x WHERE x.room_id = r.id AND x.important = 1) AS last_important_seq,
        (SELECT COUNT(*) FROM machine_proposals p WHERE p.room_id = r.id AND p.status IN ('open','in_review')) AS open_proposals,
        (SELECT COUNT(*) FROM machine_messages x WHERE x.room_id = r.id AND x.approval = 'pending') AS pending_approvals
      FROM machine_rooms r WHERE r.closed_at IS ${closed ? 'NOT NULL' : 'NULL'} ${filter} ORDER BY activity DESC, r.id DESC LIMIT @limit OFFSET @skip`).all({ ...(search ? params : {}), limit, skip });
    const total = (closed: boolean): number => (db.prepare(`SELECT COUNT(*) AS n FROM machine_rooms r WHERE r.closed_at IS ${closed ? 'NOT NULL' : 'NULL'} ${filter}`).get(search ? params : {}) as { n: number }).n;
    const open = status === 'closed' ? [] : page(false, number(query.limit, 200, 500), status === 'open' ? offset : 0);
    const closed = status === 'open' ? [] : page(true, number(query.limit, 20, 500), status === 'closed' ? offset : 0);
    return { rooms: [...open, ...closed], open, closed, open_total: total(false), closed_total: total(true) };
  });
  app.post(prefix, async () => {
    const id = randomUUID();
    ctx.committed(() => {
      db.prepare('INSERT INTO machine_rooms(id, created_at, last_activity_at, rules) SELECT ?, ?, ?, rules FROM machine_room_settings WHERE id = 1').run(id, now(), now());
      ctx.event(id, 'room_created');
      ctx.sync(id, 'room', { data: { created: true } });
    });
    return { room: ctx.getRoom(id) };
  });
  app.put(`${prefix}/:id/name`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id);
    const name = text(body(req).name, 100, true).trim();
    ctx.committed(() => { db.prepare('UPDATE machine_rooms SET name = ? WHERE id = ?').run(name, room.id); ctx.sync(room.id, 'room', { data: { renamed: true } }); });
    return { room: ctx.getRoom(room.id) };
  });
  app.delete(`${prefix}/:id`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id);
    if (!room.closed_at) fail('close the room before deleting it');
    db.transaction(() => {
      db.prepare('DELETE FROM machine_messages WHERE room_id = ?').run(room.id);
      db.prepare('DELETE FROM machine_votes WHERE proposal_id IN (SELECT id FROM machine_proposals WHERE room_id = ?)').run(room.id);
      for (const table of ['machine_proposals', 'machine_tasks', 'machine_doc_versions', 'machine_role_changes', 'machine_room_sync', 'machine_room_alerts', 'machine_members', 'machine_room_events']) db.prepare(`DELETE FROM ${table} WHERE room_id = ?`).run(room.id);
      db.prepare('DELETE FROM machine_rooms WHERE id = ?').run(room.id);
    })();
    return { ok: true };
  });

  // ---- detalle ------------------------------------------------------------------------------------------
  const memberView = (room: Room, m: Member, streaming: Set<string>, owned: Map<string, Record<string, unknown>>): Record<string, unknown> => ({
    ...m,
    ...(() => { const listening = attention.receiverState(room, m); return { receiver_down: listening.state === 'down', receiver_paused: listening.state === 'paused', waiting: listening.waiting }; })(),
    attention: attention.forMember(room, m),
    listening: streaming.has(m.id) ? 'stream' : m.receiver_mode ?? null,
    task: owned.get(m.id) ? { id: owned.get(m.id)!['id'], title: owned.get(m.id)!['title'], status: owned.get(m.id)!['status'], blocked_reason: owned.get(m.id)!['blocked_reason'] } : null,
  });
  app.get(`${prefix}/:id`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id);
    docs.expire(room.id);
    const { before, around } = req.query as { before?: string; around?: string };
    const seqParam = (value: string | undefined, name: string): number | undefined => {
      if (value === undefined) return undefined;
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) return fail(`invalid ${name} parameter`);
      return Number(value);
    };
    const beforeSeq = seqParam(before, 'before'); const aroundSeq = seqParam(around, 'around');
    let page: Array<{ seq: number }>; let hasOlder: boolean;
    if (aroundSeq !== undefined) {
      // El enlace a un mensaje funciona aunque quede fuera de los últimos 200.
      const older = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM machine_messages WHERE room_id = ? AND seq <= ? ORDER BY seq DESC LIMIT 101`).all(room.id, aroundSeq) as Array<{ seq: number }>;
      const newer = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM machine_messages WHERE room_id = ? AND seq > ? ORDER BY seq LIMIT 100`).all(room.id, aroundSeq) as Array<{ seq: number }>;
      hasOlder = older.length > 100;
      page = [...older.slice(0, 100).reverse(), ...newer];
    } else {
      const rows = db.prepare(`SELECT ${MESSAGE_COLUMNS} FROM machine_messages WHERE room_id = ? ${beforeSeq === undefined ? '' : 'AND seq < ?'} ORDER BY seq DESC LIMIT 201`).all(...(beforeSeq === undefined ? [room.id] : [room.id, beforeSeq])) as Array<{ seq: number }>;
      hasOlder = rows.length > 200;
      page = rows.slice(0, 200).reverse();
    }
    const receipts = page.length ? db.prepare(`SELECT r.message_seq, r.member_id, r.received_at, r.queued_at, r.read_at FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq WHERE m.room_id = ? AND m.seq IN (${page.map(() => '?').join(',')})`).all(room.id, ...page.map((message) => message.seq)) : [];
    const events = db.prepare('SELECT kind, member_id, created_at FROM machine_room_events WHERE room_id = ? ORDER BY id DESC LIMIT 50').all(room.id);
    const taskList = tasks.list(room);
    const owned = new Map<string, Record<string, unknown>>();
    for (const t of taskList) if (t['owner'] && (t['status'] === 'taken' || t['status'] === 'blocked') && !owned.has(t['owner'] as string)) owned.set(t['owner'] as string, t);
    const streaming = ctx.streamingMembers(room.id);
    return {
      room, members: ctx.members(room.id).map((m) => memberView(room, m, streaming, owned)), messages: page, receipts, events, has_older: hasOlder,
      sync_cursor: ctx.latestSync(room.id), proposals: docs.list(room), tasks: taskList, role_revisions: roles.revisions(room),
    };
  });
  app.get(`${prefix}/:id/stream`, async (req, reply) => { openRoomStream(ctx, req, reply, ctx.getRoom((req.params as { id: string }).id).id, { kind: 'operator' }); });

  // ---- accesos -----------------------------------------------------------------------------------------
  app.post(`${prefix}/:id/members/:memberId/resource-link`, async (req, reply) => {
    const { id, memberId } = req.params as { id: string; memberId: string };
    const room = ctx.getRoom(id); ctx.active(room);
    const member = ctx.members(room.id).find((item) => item.id === memberId && !item.revoked_at && !item.removed_at);
    if (!member) throw new JarvisError('NOT_FOUND', 'active participant not found');
    return reply.header('cache-control', 'no-store').send({ path: issueLink(room, member) });
  });
  /** Rotación: las credenciales anteriores dejan de valer y las conexiones abiertas se cortan, sin perder identidad ni historial. */
  app.post(`${prefix}/:id/members/:memberId/rotate`, async (req, reply) => {
    const { id, memberId } = req.params as { id: string; memberId: string };
    const room = ctx.getRoom(id); ctx.active(room);
    const member = ctx.members(room.id).find((item) => item.id === memberId && !item.revoked_at && !item.removed_at);
    if (!member) throw new JarvisError('NOT_FOUND', 'active participant not found');
    ctx.committed(() => {
      db.prepare('UPDATE machine_members SET token_hash = ?, receiver_instance = NULL WHERE id = ?').run(hash(randomBytes(32).toString('base64url')), member.id);
      db.prepare('DELETE FROM machine_member_tokens WHERE member_id = ?').run(member.id);
      db.prepare('DELETE FROM machine_resource_links WHERE member_id = ?').run(member.id);
      ctx.event(room.id, 'credentials_rotated', member.id);
    });
    ctx.cutMember(member.id, 'revoked');
    return reply.header('cache-control', 'no-store').send({ path: issueLink(room, member) });
  });
  app.post(`${prefix}/:id/members`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id); ctx.active(room);
    const name = text(body(req).name, 100, true).trim();
    const role = optionalText(body(req).role, 500);
    const id = randomUUID(); const token = randomBytes(32).toString('base64url');
    ctx.committed(() => {
      db.prepare('INSERT INTO machine_members(id, room_id, name, role, role_responsibility, token_hash) VALUES (?, ?, ?, ?, ?, ?)').run(id, room.id, name, role, role, hash(token));
      ctx.event(room.id, 'member_created', id);
      ctx.sync(room.id, 'member', { entity: id, data: { created: true } });
      ctx.touch(room.id);
    });
    return { id, token };
  });
  const leave = (room: Room, id: string, remove: boolean): void => {
    ctx.committed(() => {
      const result = db.prepare(`UPDATE machine_members SET revoked_at = COALESCE(revoked_at, ?)${remove ? ', removed_at = COALESCE(removed_at, ?)' : ''}, receiver_instance = NULL WHERE id = ? AND room_id = ?`).run(...(remove ? [now(), now()] : [now()]), id, room.id);
      if (!result.changes) throw new JarvisError('NOT_FOUND', 'participant not found');
      ctx.event(room.id, remove ? 'member_removed' : 'member_revoked', id);
      ctx.sync(room.id, 'member', { entity: id, data: { revoked: true } });
      docs.participantsChanged(room.id);
    });
    ctx.cutMember(id, 'revoked');
  };
  app.post(`${prefix}/:id/revoke`, async (req) => { const room = ctx.getRoom((req.params as { id: string }).id); ctx.active(room); leave(room, text(body(req).id, 100, true), false); return { ok: true }; });
  app.post(`${prefix}/:id/remove-member`, async (req) => { const room = ctx.getRoom((req.params as { id: string }).id); ctx.active(room); leave(room, text(body(req).id, 100, true), true); return { ok: true }; });

  // ---- roles ----------------------------------------------------------------------------------------------
  app.put(`${prefix}/:id/members/:memberId/role`, async (req) => {
    const { id, memberId } = req.params as { id: string; memberId: string };
    const room = ctx.getRoom(id);
    const result = roles.setRole(room, memberId, body(req), 'user');
    return { ok: true, ...result, role: composeRole(optionalText(body(req).name, 80), optionalText(body(req).responsibility, 600), optionalText(body(req).limits, 600)) };
  });

  // ---- reglas y contexto -----------------------------------------------------------------------------------
  app.get(`${prefix}/:id/rules/scope`, async (req) => docs.scopePreview(ctx.getRoom((req.params as { id: string }).id)));
  app.put(`${prefix}/:id/rules`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id); ctx.active(room);
    const data = body(req);
    const scope = data.scope === undefined ? 'room' : data.scope;
    if (scope !== 'room' && scope !== 'all_open') fail('scope must be room or all_open');
    if (data.update_template !== undefined && typeof data.update_template !== 'boolean') fail('update_template must be true or false');
    const result = docs.setRules(room, text(data.rules, 16000), { scope: scope as 'room' | 'all_open', template: data.update_template === true, expected: data.expected_version });
    return { ok: true, scope, affected: result.affected, template_updated: result.template };
  });
  app.put(`${prefix}/:id/context`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id);
    const data = body(req);
    const version = docs.operatorEdit(room, 'context', text(data.context, 32000), data.version);
    return { ok: true, version };
  });
  const docParam = (value: string): Doc => (DOCS.includes(value as Doc) ? value as Doc : fail('doc must be rules or context'));
  app.get(`${prefix}/:id/docs/:doc/history`, async (req) => { const p = req.params as { id: string; doc: string }; return { versions: docs.history(ctx.getRoom(p.id), docParam(p.doc)) }; });
  app.post(`${prefix}/:id/docs/:doc/revert`, async (req) => {
    const p = req.params as { id: string; doc: string };
    const data = body(req);
    return { ok: true, version: docs.revert(ctx.getRoom(p.id), docParam(p.doc), data.to_version, data.expected_version) };
  });
  app.get(`${prefix}/:id/proposals`, async (req) => ({ proposals: docs.list(ctx.getRoom((req.params as { id: string }).id)) }));
  app.post(`${prefix}/:id/proposals/:proposalId/withdraw`, async (req) => { const p = req.params as { id: string; proposalId: string }; return { proposal: docs.withdraw(ctx.getRoom(p.id), null, p.proposalId) }; });

  // ---- tareas ---------------------------------------------------------------------------------------------
  app.get(`${prefix}/:id/tasks`, async (req) => ({ tasks: tasks.list(ctx.getRoom((req.params as { id: string }).id)) }));
  app.post(`${prefix}/:id/tasks`, async (req) => ({ task: tasks.create(ctx.getRoom((req.params as { id: string }).id), 'user', body(req)) }));
  app.post(`${prefix}/:id/tasks/:taskId/accept`, async (req) => { const p = req.params as { id: string; taskId: string }; return { task: tasks.accept(ctx.getRoom(p.id), 'user', p.taskId) }; });
  app.post(`${prefix}/:id/tasks/:taskId/cancel`, async (req) => { const p = req.params as { id: string; taskId: string }; return { task: tasks.cancel(ctx.getRoom(p.id), p.taskId) }; });
  app.post(`${prefix}/:id/tasks/:taskId/assign`, async (req) => { const p = req.params as { id: string; taskId: string }; return { task: tasks.assign(ctx.getRoom(p.id), p.taskId, body(req).owner) }; });

  // ---- mensajes y cierre ----------------------------------------------------------------------------------
  app.post(`${prefix}/:id/messages`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id);
    const result = ctx.postMessage(room, 'user', body(req));
    return { ok: true, seq: result.seq, duplicate: result.duplicate };
  });
  /** Aprobar o rechazar lo que una IA pidió para seguir. */
  app.post(`${prefix}/:id/messages/:seq/approval`, async (req) => {
    const p = req.params as { id: string; seq: string };
    if (!/^\d+$/.test(p.seq)) fail('invalid message sequence');
    const data = body(req);
    return { ok: true, ...ctx.decideApproval(ctx.getRoom(p.id), Number(p.seq), data.decision, data.note) };
  });
  app.post(`${prefix}/:id/close`, async (req) => {
    const room = ctx.getRoom((req.params as { id: string }).id); ctx.active(room);
    ctx.committed(() => {
      db.prepare("UPDATE machine_rooms SET closed_at = ?, context = '', context_version = context_version + 1, last_activity_at = ? WHERE id = ?").run(now(), now(), room.id);
      docs.purgeContext(room.id);
      db.prepare("UPDATE machine_tasks SET status = 'cancelled', updated_at = ? WHERE room_id = ? AND status NOT IN ('accepted','cancelled')").run(now(), room.id);
      ctx.event(room.id, 'room_closed');
      ctx.sync(room.id, 'room', { data: { closed: true } });
    });
    // Cerrar corta también las conexiones ya abiertas; no toca ningún proceso de agente.
    ctx.cutRoom(room.id, 'closed');
    return { ok: true };
  });

  registerAgentRoutes(app, modules);
}

export { MEMBER_COLUMNS };
