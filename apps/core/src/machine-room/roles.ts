/**
 * Roles editables mientras se trabaja.
 *
 * Un rol es una asignación de trabajo, no una autoridad: nunca altera permisos. Cambiarlo no
 * recrea el acceso, no reinicia la sesión y no pierde historial; el participante es siempre el
 * mismo ID aunque otro comparta su nombre. Cada cambio es una revisión numerada y queda dicho a
 * todos, con quién lo hizo, qué había antes y desde cuándo rige.
 */
import { JarvisError } from '@jarvis/contracts';
import { fail, now, optionalText, type Member, type Room, type RoomContext } from './context.js';

export const composeRole = (name: string, responsibility: string, limits: string): string =>
  [name, responsibility, limits ? `Límites: ${limits}` : ''].filter(Boolean).join(' — ').slice(0, 2000);

/** Quien deja de implementar tiene que entregar su trabajo en un punto seguro. */
const IMPLEMENTER = /implement|desarroll|program|developer|engineer/i;

export function createRoles(ctx: RoomContext) {
  const db = ctx.services.db;

  function setRole(room: Room, memberId: string, data: Record<string, unknown>, author: string): { version: number; seq: number } {
    ctx.active(room);
    const name = optionalText(data.name, 80);
    const responsibility = optionalText(data.responsibility, 600);
    const limits = optionalText(data.limits, 600);
    if (!name && !responsibility) fail('a role needs a name or a responsibility');
    if (data.handoff !== undefined && typeof data.handoff !== 'boolean') fail('handoff must be true or false');
    const result = ctx.committed(() => {
      const member = ctx.memberOf(room.id, memberId);
      if (!member || member.revoked_at || member.removed_at) throw new JarvisError('NOT_FOUND', 'active participant not found');
      const next = composeRole(name, responsibility, limits);
      if (next === member.role && name === member.role_name && responsibility === member.role_responsibility && limits === member.role_limits) fail('the role did not change');
      const version = member.role_version + 1;
      db.prepare('UPDATE machine_members SET role = ?, role_name = ?, role_responsibility = ?, role_limits = ?, role_version = ? WHERE id = ?').run(next, name, responsibility, limits, version, memberId);
      const since = now();
      const stoppedImplementing = IMPLEMENTER.test(member.role) && !IMPLEMENTER.test(next);
      const handoff = data.handoff === true || stoppedImplementing;
      const owned = db.prepare("SELECT id FROM machine_tasks WHERE room_id = ? AND owner = ? AND status IN ('taken','blocked')").all(room.id, memberId) as Array<{ id: string }>;
      if (handoff) for (const { id } of owned) {
        db.prepare('UPDATE machine_tasks SET handoff_requested = 1, updated_at = ? WHERE id = ?').run(since, id);
        ctx.sync(room.id, 'task', { entity: id, author, data: { handoff_requested: true } });
      }
      const label = (value: string): string => value || '(sin rol)';
      const lines = [`[Rol · revisión ${version}] ${member.name} (ID ${memberId}): antes «${label(member.role)}», ahora «${label(next)}». Rige desde ${since}.`];
      if (responsibility) lines.push(`Responsabilidad: ${responsibility}`);
      if (limits) lines.push(`Límites operativos: ${limits}`);
      lines.push(`${member.name}: confirma la revisión con ack --role ${version}; hasta entonces no podrás votar propuestas ni tomar tareas.`);
      if (handoff && owned.length) lines.push(`Tienes ${owned.length} tarea(s) en curso: llega a un punto seguro, informa lo hecho, archivos afectados, riesgos y próximo paso, y transfiérelas con handoff; el nuevo responsable debe aceptarlas. No continúes la misma modificación en paralelo. Esto no detiene comandos externos ya lanzados.`);
      const posted = ctx.postMessage(room, 'system', { body: lines.join('\n') }, 'system');
      db.prepare('INSERT INTO machine_role_changes(room_id, member_id, version, previous_role, new_role, author, message_seq, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(room.id, memberId, version, member.role, next, author, posted.seq, since);
      ctx.event(room.id, 'role_changed', memberId);
      ctx.sync(room.id, 'role', { entity: memberId, version, author, data: { handoff } });
      ctx.touch(room.id);
      return { version, seq: posted.seq };
    });
    return result;
  }

  /** Quién confirmó la revisión vigente de cada rol y quién sigue pendiente. */
  function revisions(room: Room): Array<Record<string, unknown>> {
    return ctx.activeMembers(room.id).map((m) => {
      const change = db.prepare('SELECT message_seq FROM machine_role_changes WHERE member_id = ? AND version = ?').get(m.id, m.role_version) as { message_seq: number | null } | undefined;
      const readers = change?.message_seq ? (db.prepare('SELECT member_id FROM machine_message_receipts WHERE message_seq = ? AND read_at IS NOT NULL').all(change.message_seq) as Array<{ member_id: string }>).map((r) => r.member_id) : [];
      return { member_id: m.id, name: m.name, version: m.role_version, confirmed: m.role_ack_version === m.role_version, noticed_by: readers };
    });
  }

  function acknowledge(member: Member, version: unknown): void {
    if (!Number.isInteger(version) || version !== member.role_version) throw new JarvisError('CONFLICT', `the current role revision is ${member.role_version}`);
    db.prepare('UPDATE machine_members SET role_ack_version = ? WHERE id = ?').run(member.role_version, member.id);
    ctx.event(member.room_id, 'role_confirmed', member.id);
    ctx.sync(member.room_id, 'role', { entity: member.id, version: member.role_version, author: member.id, data: { confirmed: true } });
  }

  return { setRole, revisions, acknowledge };
}
export type RoomRoles = ReturnType<typeof createRoles>;
