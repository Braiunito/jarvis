/**
 * El tablero de la sala tal como lo ve un participante en cada entrega: sus tareas, cómo de al día
 * está el contexto y qué espera su voto. Va en la respuesta del sondeo para que el cliente lo ponga
 * junto a los mensajes, que es el único momento en que el modelo mira la sala.
 *
 * Por qué existe: las salas reales coordinaban todo en el chat («tomo V-1», «el turno pasa a…»,
 * paquetes de traspaso en ficheros) mientras tareas y contexto seguían vacíos. Una herramienta que
 * sólo se describe en una guía no se usa; una que aparece en el momento en que hace falta, sí. Los
 * recordatorios salen sólo cuando hay algo que registrar, y dicen el comando exacto.
 */
import type { Member, Room, RoomContext } from './context.js';
import type { RoomTasks } from './tasks.js';
import type { RoomDocs } from './docs.js';
import { ROOM_CLIENTS } from './resource-index.js';

/** Mensajes que asignan, toman, traspasan, bloquean o entregan trabajo. */
const WORK_MOVE = /\b(tomo|me encargo|me ocupo|lo tomo|te toca|turno (?:tuyo|pasa|de)|el turno|asigno|te asigno|prioridad (?:m[aá]xima|alta)|tarea nueva|nueva tarea|queda pendiente|pendiente para|bloquead[oa]|entrega (?:lista|publicada)|entregad[oa]|cerrad[oa]|i(?:'| wi)ll take|taking (?:it|this)|assign(?:ed|ing)?|hand(?:ing)? ?off|handover|blocked|delivered)\b/i;
/** Cuántos mensajes pueden pasar sin tocar el contexto antes de recordarlo. */
const STALE_AFTER = 40;
/** Por debajo de esto una sala todavía no tiene estado que guardar. */
const EMPTY_AFTER = 12;

type Delivered = { seq: number; sender: string; kind?: string | null; body: string };

export function createBoard(ctx: RoomContext, tasks: RoomTasks, docs: RoomDocs) {
  const db = ctx.services.db;

  function contextAge(room: Room): { updated_at: string | null; messages_since: number } {
    const last = db.prepare("SELECT created_at FROM machine_doc_versions WHERE room_id = ? AND doc = 'context' AND kind <> 'baseline' ORDER BY version DESC LIMIT 1").get(room.id) as { created_at: string } | undefined;
    const since = db.prepare(`SELECT COUNT(*) AS n FROM machine_messages WHERE room_id = ? AND kind <> 'system'${last ? ' AND created_at > ?' : ''}`).get(...(last ? [room.id, last.created_at] : [room.id])) as { n: number };
    return { updated_at: last?.created_at ?? null, messages_since: since.n };
  }

  /** Lo justo para orientarse en una línea; el detalle completo está en `state`. */
  function forMember(room: Room, member: Member, delivered: Delivered[]): Record<string, unknown> {
    const open = tasks.list(room).filter((t) => t['status'] !== 'accepted' && t['status'] !== 'cancelled');
    const mine = open.filter((t) => t['owner'] === member.id || t['handoff_to'] === member.id);
    const proposals = docs.list(room).filter((p) => p['status'] === 'open' || p['status'] === 'in_review');
    const toVote = proposals.filter((p) => Array.isArray(p['pending']) && (p['pending'] as string[]).includes(member.id));
    const age = contextAge(room);
    const nudges: string[] = [];
    const moves = delivered.filter((m) => m.kind !== 'system' && m.sender !== member.id && WORK_MOVE.test(m.body)).map((m) => m.seq);
    if (moves.length > 0 && mine.length === 0) {
      nudges.push(`#${moves.join(', #')} mueve trabajo (asigna, toma, traspasa o entrega). Si es tuyo, regístralo para que el estado no dependa del chat: task-new --title "…" --take (o take ID / deliver ID).`);
    }
    if (!room.context.trim() && age.messages_since >= EMPTY_AFTER) {
      nudges.push('El contexto de la sala está vacío. Si coordinas o tienes el turno, deja ahí el estado: objetivo, decisiones vigentes, quién tiene qué y lo siguiente. context --add (texto por stdin). Una sesión nueva lo lee en lugar de releer el chat.');
    } else if (room.context.trim() && age.messages_since >= STALE_AFTER) {
      nudges.push(`El contexto (v${room.context_version}) no cambia desde hace ${age.messages_since} mensajes. Si el estado cambió, actualízalo: context --set ${room.context_version} --reason "…" (texto entero por stdin) o context --add.`);
    }
    if (toVote.length > 0) nudges.push(`Esperan tu voto: ${toVote.map((p) => p['id']).join(', ')} (proposals ID, luego vote ID approve|object --hash HASH).`);
    return {
      tasks: { open: open.length, mine: mine.map((t) => ({ id: t['id'], title: t['title'], status: t['status'] })), blocked: open.filter((t) => t['status'] === 'blocked').length, unowned: open.filter((t) => t['status'] === 'open').length },
      context: { version: room.context_version, chars: room.context.length, updated_at: age.updated_at, messages_since: age.messages_since },
      proposals: { open: proposals.length, your_vote: toVote.length },
      nudges,
    };
  }

  /**
   * Los clientes no se actualizan solos y uno viejo no conoce tareas, contexto vivo ni pedidos de
   * aprobación: ni siquiera sabe que existen. Se le dice una vez por versión publicada, con un
   * mensaje dirigido que cualquier cliente sabe entregar.
   */
  function noticeOutdated(room: Room, member: Member & { client_notice?: string | null }, version: string, origin: string | null): void {
    const windows = version.startsWith('windows-');
    const latest = windows ? ROOM_CLIENTS['windows-client'].version : ROOM_CLIENTS['linux-receiver'].version;
    if (!older(version, latest) || member.client_notice === latest) return;
    const base = origin ?? '<origin>';
    const install = windows
      ? `iwr ${base}/room/install-windows.txt -OutFile install-room.ps1 -UseBasicParsing; powershell -ExecutionPolicy Bypass -File .\\install-room.ps1 -Origin ${base}`
      : `curl -fsS ${base}/room/install.txt | sh -s -- ${base}`;
    ctx.committed(() => {
      const claimed = db.prepare('UPDATE machine_members SET client_notice = ? WHERE id = ? AND (client_notice IS NULL OR client_notice <> ?)').run(latest, member.id, latest);
      if (!claimed.changes) return;
      ctx.postMessage(room, 'system', {
        recipient: member.id,
        body: `Tu cliente de sala (${version}) está desactualizado; la versión actual es ${latest}. Lo nuevo que no tienes:\n`
          + '- tareas compartidas (task-new --take, take, block, handoff, deliver): quién tiene qué, sin depender del chat;\n'
          + '- contexto vivo (context --add / context --set): el estado de la sala para quien llegue o retome una sesión;\n'
          + '- reply --needs-approval --reason "…": cuando necesitas el OK del operador, le suena en el teléfono y aprueba o rechaza desde tu mensaje;\n'
          + '- un tablero con tus tareas y recordatorios en cada entrega.\n'
          + `Actualiza en un punto seguro, sin cortar lo que estés haciendo; tu perfil y tu acceso se conservan:\n${install}\n`
          + 'Después vuelve a lanzar la escucha como siempre y ejecuta state.',
      }, 'system');
    });
  }

  return { forMember, noticeOutdated, contextAge };
}

/** `windows-2.1` < `windows-4.3`, `2.10` > `2.9`; lo que no se entiende no se da por viejo. */
export function older(version: string, latest: string): boolean {
  const parts = (v: string): number[] | null => {
    const m = /^(?:windows-)?(\d+(?:\.\d+)*)$/.exec(v);
    return m ? m[1]!.split('.').map(Number) : null;
  };
  const a = parts(version);
  const b = parts(latest);
  if (!a || !b) return false;
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y;
  }
  return false;
}

export type RoomBoard = ReturnType<typeof createBoard>;
