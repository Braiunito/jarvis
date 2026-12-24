/**
 * Qué queda sin resolver, calculado de forma determinista por el servidor.
 *
 * Las guías y los eventos en tiempo real dependen de que la IA haga lo que se le pidió. Esto no:
 * mira el estado —mensajes entregados y sin leer, reglas o rol sin confirmar, votos pendientes,
 * tareas bloqueadas— y dice qué hay abierto, desde cuándo y con qué comando se cierra. El receptor
 * (su watchdog) decide cuándo despertar a la IA; el servidor sólo muestra los hechos y, aparte,
 * vigila que el propio receptor siga vivo.
 *
 * Nada de lo que sale de aquí lleva contenido de mensajes, propuestas o contexto: sólo referencias.
 */
import { now, type Member, type Room, type RoomContext } from './context.js';
import type { RoomDocs } from './docs.js';
import type { RoomTasks } from './tasks.js';

export type Attention = { key: string; kind: string; since: string | null; detail: string; hint: string };
const DAY = 24 * 60 * 60 * 1000;
/** Sin contacto del receptor durante este tiempo y con mensajes sin recibir: se da por caído. */
export const RECEIVER_DOWN_MS = 3 * 60 * 1000;
const UNDELIVERED_AFTER_MS = 5 * 60 * 1000;
/** Cuánto puede callar una escucha que sólo corre entre turnos antes de darla por caída. */
const TURN_WORKING_MS = 30 * 60 * 1000;
const TURN_IDLE_MS = 10 * 60 * 1000;

export function createAttention(ctx: RoomContext, docs: RoomDocs, tasks: RoomTasks) {
  const db = ctx.services.db;

  function forMember(room: Room, member: Member): Attention[] {
    const items: Attention[] = [];
    // Quien entra con las herramientas de Jarvis lee cuando le hace falta: nadie espera que conteste.
    if (room.closed_at || member.revoked_at || member.removed_at || member.workspace_id) return items;
    if (member.ack_version !== room.rules_version) {
      const last = db.prepare("SELECT created_at FROM machine_doc_versions WHERE room_id = ? AND doc = 'rules' ORDER BY version DESC LIMIT 1").get(room.id) as { created_at: string } | undefined;
      items.push({ key: `rules:${room.rules_version}`, kind: 'rules_unconfirmed', since: last?.created_at ?? null, detail: `reglas v${room.rules_version} sin confirmar`, hint: `rules; ack ${room.rules_version}` });
    }
    if (member.role_ack_version !== member.role_version) {
      const change = db.prepare('SELECT created_at FROM machine_role_changes WHERE member_id = ? AND version = ?').get(member.id, member.role_version) as { created_at: string } | undefined;
      items.push({ key: `role:${member.role_version}`, kind: 'role_unconfirmed', since: change?.created_at ?? null, detail: `rol revisión ${member.role_version} sin confirmar`, hint: `state; ack --role ${member.role_version}` });
    }
    const horizon = new Date(Date.now() - DAY).toISOString();
    const delivered = db.prepare(`SELECT r.message_seq AS seq, COALESCE(r.queued_at, r.received_at) AS since FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq
      WHERE r.member_id = ? AND m.room_id = ? AND r.read_at IS NULL AND COALESCE(r.queued_at, r.received_at) IS NOT NULL AND m.created_at > ? ORDER BY r.message_seq LIMIT 5`).all(member.id, room.id, horizon) as Array<{ seq: number; since: string }>;
    for (const row of delivered) items.push({ key: `unread:${row.seq}`, kind: 'unread_delivered', since: row.since, detail: `mensaje #${row.seq} entregado sin lectura confirmada`, hint: `history --after ${row.seq - 1} --limit 1; done ${row.seq}` });
    const stuck = db.prepare(`SELECT r.message_seq AS seq, m.created_at AS since FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq
      WHERE r.member_id = ? AND m.room_id = ? AND r.received_at IS NULL AND m.created_at > ? AND m.created_at < ? ORDER BY r.message_seq LIMIT 5`).all(member.id, room.id, horizon, new Date(Date.now() - UNDELIVERED_AFTER_MS).toISOString()) as Array<{ seq: number; since: string }>;
    for (const row of stuck) items.push({ key: `undelivered:${row.seq}`, kind: 'undelivered', since: row.since, detail: `mensaje #${row.seq} sin recibir en el receptor`, hint: 'doctor' });
    for (const p of docs.pendingFor(room, member.id)) items.push({ key: `vote:${p['id']}`, kind: 'vote_pending', since: p['created_at'] as string, detail: `propuesta ${p['id']} sobre ${p['doc']} espera tu voto`, hint: `proposals; vote ${p['id']} approve|object` });
    for (const p of docs.list(room)) if (p['status'] === 'in_review' && p['author'] === member.id) items.push({ key: `revise:${p['id']}`, kind: 'proposal_in_review', since: p['created_at'] as string, detail: `tu propuesta ${p['id']} fue objetada`, hint: `proposals; revise ${p['id']} o withdraw ${p['id']}` });
    for (const t of tasks.forMember(room, member.id)) {
      const id = t['id'] as string;
      if (t['owner'] === member.id && t['status'] === 'blocked') items.push({ key: `blocked:${id}`, kind: 'task_blocked', since: t['updated_at'] as string, detail: `tarea ${id} bloqueada`, hint: `tasks; unblock ${id} o handoff ${id}` });
      if (t['owner'] === member.id && t['handoff_requested']) items.push({ key: `handoff:${id}`, kind: 'task_handoff_requested', since: t['updated_at'] as string, detail: `tarea ${id}: te pidieron transferirla`, hint: `handoff ${id} --to ID` });
      if (t['handoff_to'] === member.id && t['status'] === 'handoff_pending') items.push({ key: `accept-handoff:${id}`, kind: 'task_handoff_incoming', since: t['updated_at'] as string, detail: `tarea ${id}: esperan que aceptes el traspaso`, hint: `accept-handoff ${id}` });
      if (t['created_by'] === member.id && t['status'] === 'delivered') items.push({ key: `accept:${id}`, kind: 'task_delivered', since: t['updated_at'] as string, detail: `tarea ${id} entregada: falta aceptarla`, hint: `accept ${id}` });
    }
    return items;
  }

  /**
   * Qué pasa con un receptor callado. Sólo cuenta lo llegado después de su último contacto: lo que una
   * consulta anterior dejó atrás no indica que esté caído. La escucha de Windows vive dentro de la sesión
   * y se detiene para entregar, así que su silencio mientras la IA trabaja es una pausa, no una caída.
   */
  const downState = new Map<string, boolean>();
  function receiverState(room: Room, member: Member): { state: 'ok' | 'paused' | 'down'; waiting: number } {
    const fine = { state: 'ok' as const, waiting: 0 };
    if (room.closed_at || member.revoked_at || member.removed_at || !member.receiver_seen_at) return fine;
    const silent = Date.now() - Date.parse(member.receiver_seen_at);
    if (silent < RECEIVER_DOWN_MS) return fine;
    const waiting = (db.prepare(`SELECT COUNT(*) AS n FROM machine_message_receipts r JOIN machine_messages m ON m.seq = r.message_seq
      WHERE r.member_id = ? AND m.room_id = ? AND r.received_at IS NULL AND m.created_at > ? AND m.created_at > ?`).get(member.id, room.id, member.receiver_seen_at, new Date(Date.now() - 7 * DAY).toISOString()) as { n: number }).n;
    if (!waiting) return fine;
    const insideSession = (member.receiver_version ?? '').startsWith('windows-');
    const patience = member.status === 'working' ? TURN_WORKING_MS : TURN_IDLE_MS;
    return { state: insideSession && silent < patience ? 'paused' : 'down', waiting };
  }

  /** Ciclo del vigilante del servidor: publica sólo los cambios de estado, no cada revisión. */
  function sweepReceivers(): void {
    const open = db.prepare('SELECT id FROM machine_rooms WHERE closed_at IS NULL').all() as Array<{ id: string }>;
    for (const { id } of open) {
      const room = ctx.getRoom(id);
      for (const member of ctx.activeMembers(id)) {
        const down = receiverState(room, member).state === 'down';
        const key = `${id}:${member.id}`;
        if ((downState.get(key) ?? false) === down) continue;
        downState.set(key, down);
        ctx.committed(() => { ctx.event(id, down ? 'receiver_down' : 'receiver_back', member.id); ctx.sync(id, 'presence', { entity: member.id, data: { receiver: down ? 'down' : 'ok' } }); });
      }
    }
  }
  return { forMember, sweepReceivers, receiverState, now };
}
export type RoomAttention = ReturnType<typeof createAttention>;
