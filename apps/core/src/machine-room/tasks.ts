/**
 * Delegación y traspaso de tareas sin dobles asignaciones.
 *
 * Cada transición es una actualización condicional sobre el estado y la versión que se leyeron:
 * si dos agentes toman la misma tarea, uno gana y el otro recibe un conflicto. Entregar exige
 * evidencia, y un traspaso exige que el nuevo responsable lo acepte de forma explícita.
 */
import { JarvisError } from '@jarvis/contracts';
import { fail, now, optionalText, text, type Member, type Room, type RoomContext } from './context.js';

type TaskRow = {
  id: string; room_id: string; title: string; detail: string; acceptance: string; resources: string; status: string; owner: string | null; handoff_to: string | null;
  handoff_note: string | null; blocked_reason: string | null; evidence: string | null; handoff_requested: number; created_by: string; version: number; created_at: string; updated_at: string;
};

export function createTasks(ctx: RoomContext) {
  const db = ctx.services.db;
  const row = (room: Room, id: string): TaskRow => {
    const task = db.prepare('SELECT * FROM machine_tasks WHERE id = ? AND room_id = ?').get(id, room.id) as TaskRow | undefined;
    if (!task) throw new JarvisError('NOT_FOUND', 'task not found in this room');
    return task;
  };
  const conflict = (what: string): never => { throw new JarvisError('CONFLICT', `${what}; read the task again`); };

  function view(task: TaskRow, names: Map<string, string>): Record<string, unknown> {
    const name = (id: string | null): string | null => (id === null ? null : id === 'user' ? 'Operador' : names.get(id) ?? id);
    return { id: task.id, title: task.title, detail: task.detail, acceptance: task.acceptance, resources: task.resources, status: task.status, owner: task.owner, owner_name: name(task.owner), handoff_to: task.handoff_to, handoff_to_name: name(task.handoff_to), handoff_note: task.handoff_note, blocked_reason: task.blocked_reason, evidence: task.evidence, handoff_requested: !!task.handoff_requested, created_by: task.created_by, created_by_name: name(task.created_by), version: task.version, created_at: task.created_at, updated_at: task.updated_at };
  }
  function list(room: Room): Array<Record<string, unknown>> {
    const names = new Map(ctx.members(room.id).map((m) => [m.id, m.name]));
    return (db.prepare("SELECT * FROM machine_tasks WHERE room_id = ? ORDER BY CASE WHEN status IN ('accepted','cancelled') THEN 1 ELSE 0 END, updated_at DESC LIMIT 60").all(room.id) as TaskRow[]).map((t) => view(t, names));
  }

  function change(room: Room, id: string, author: string, set: string, params: unknown[], where: string, whereParams: unknown[], message?: string): Record<string, unknown> {
    return ctx.committed(() => {
      const before = row(room, id);
      const result = db.prepare(`UPDATE machine_tasks SET ${set}, version = version + 1, updated_at = ? WHERE id = ? AND room_id = ? AND ${where}`).run(...params, now(), id, room.id, ...whereParams);
      if (!result.changes) conflict(`the task is ${before.status} and changed or is not yours to change`);
      ctx.sync(room.id, 'task', { entity: id, author, version: before.version + 1 });
      ctx.touch(room.id);
      if (message) ctx.postMessage(room, 'system', { body: message }, 'system');
      return view(row(room, id), new Map(ctx.members(room.id).map((m) => [m.id, m.name])));
    });
  }

  function create(room: Room, author: string, data: Record<string, unknown>): Record<string, unknown> {
    ctx.active(room);
    const title = text(data.title, 160, true).trim();
    const owner = data.owner == null || data.owner === '' ? null : text(data.owner, 100, true);
    if (owner) { const m = ctx.memberOf(room.id, owner); if (!m || m.revoked_at || m.removed_at) fail('unknown or revoked owner'); }
    const id = ctx.newId().slice(0, 8);
    return ctx.committed(() => {
      db.prepare('INSERT INTO machine_tasks(id, room_id, title, detail, acceptance, resources, status, owner, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, room.id, title, optionalText(data.detail, 2000), optionalText(data.acceptance, 1000), optionalText(data.resources, 1000), owner ? 'assigned' : 'open', owner, author, now(), now());
      ctx.sync(room.id, 'task', { entity: id, author, data: { created: true } });
      ctx.touch(room.id);
      ctx.event(room.id, 'task_created', author === 'user' ? null : author);
      return view(row(room, id), new Map(ctx.members(room.id).map((m) => [m.id, m.name])));
    });
  }

  const guard = (member: Member, room: Room): void => { ctx.acknowledged(member, room); ctx.roleCurrent(member); };

  const take = (room: Room, member: Member, id: string): Record<string, unknown> => { guard(member, room);
    return change(room, id, member.id, "owner = ?, status = 'taken', handoff_to = NULL", [member.id], "((status = 'open' AND owner IS NULL) OR (status = 'assigned' AND owner = ?))", [member.id]); };
  const block = (room: Room, member: Member, id: string, data: Record<string, unknown>): Record<string, unknown> => { guard(member, room);
    return change(room, id, member.id, "status = 'blocked', blocked_reason = ?", [text(data.reason, 500, true).trim()], "owner = ? AND status IN ('taken','blocked')", [member.id], `[Tarea ${id}] ${member.name} la marca bloqueada: ${text(data.reason, 500, true).trim()}`); };
  const unblock = (room: Room, member: Member, id: string): Record<string, unknown> => { guard(member, room);
    return change(room, id, member.id, "status = 'taken', blocked_reason = NULL", [], "owner = ? AND status = 'blocked'", [member.id]); };
  const handoff = (room: Room, member: Member, id: string, data: Record<string, unknown>): Record<string, unknown> => { guard(member, room);
    const to = text(data.to, 100, true);
    const target = ctx.memberOf(room.id, to);
    if (!target || target.revoked_at || target.removed_at || target.id === member.id) fail('the new owner must be another active participant');
    const note = text(data.note, 2000, true).trim();
    return change(room, id, member.id, "status = 'handoff_pending', handoff_to = ?, handoff_note = ?, handoff_requested = 0", [to, note], "owner = ? AND status IN ('taken','blocked')", [member.id], `[Tarea ${id}] ${member.name} traspasa a ${target!.name}: ${note.slice(0, 1200)}\n${target!.name}: acepta con accept-handoff ${id}; hasta entonces ${member.name} sigue siendo responsable.`); };
  const acceptHandoff = (room: Room, member: Member, id: string): Record<string, unknown> => { guard(member, room);
    return change(room, id, member.id, "owner = ?, status = 'taken', handoff_to = NULL", [member.id], "status = 'handoff_pending' AND handoff_to = ?", [member.id]); };
  const deliver = (room: Room, member: Member, id: string, data: Record<string, unknown>): Record<string, unknown> => { guard(member, room);
    const evidence = text(data.evidence, 2000, true).trim();
    return change(room, id, member.id, "status = 'delivered', evidence = ?", [evidence], "owner = ? AND status = 'taken' AND handoff_requested = 0", [member.id], `[Tarea ${id}] entregada por ${member.name}. Evidencia: ${evidence.slice(0, 600)}`); };
  const accept = (room: Room, actor: string, id: string): Record<string, unknown> => {
    const task = row(room, id);
    if (actor !== 'user' && actor !== task.created_by) throw new JarvisError('FORBIDDEN', 'only who created the task or the operator accepts its delivery');
    return change(room, id, actor, "status = 'accepted'", [], "status = 'delivered'", []); };
  const cancel = (room: Room, id: string): Record<string, unknown> =>
    change(room, id, 'user', "status = 'cancelled', owner = owner", [], "status NOT IN ('accepted','cancelled')", []);
  const assign = (room: Room, id: string, owner: unknown): Record<string, unknown> => {
    const to = text(owner, 100, true);
    const m = ctx.memberOf(room.id, to);
    if (!m || m.revoked_at || m.removed_at) fail('unknown or revoked owner');
    return change(room, id, 'user', "owner = ?, status = 'assigned', handoff_to = NULL, handoff_requested = 0", [to], "status IN ('open','assigned','taken','blocked','handoff_pending')", []); };

  /** Para el resumen de un participante: lo que tiene en curso y lo que nadie ha tomado. */
  function forMember(room: Room, memberId: string): Array<Record<string, unknown>> {
    return list(room).filter((t) => t['status'] !== 'accepted' && t['status'] !== 'cancelled' && (t['owner'] === memberId || t['handoff_to'] === memberId || t['status'] === 'open'));
  }
  return { create, take, block, unblock, handoff, acceptHandoff, deliver, accept, cancel, assign, list, forMember };
}
export type RoomTasks = ReturnType<typeof createTasks>;
