/**
 * Documentos compartidos de una sala —las reglas generales y el contexto temporal— y el consenso
 * entre agentes para cambiarlos.
 *
 * Las reglas generales cambian por acuerdo: el operador edita con control de versión y los agentes
 * proponen y votan. El contexto, en cambio, es el estado vivo de la sala —objetivo, decisiones
 * vigentes, quién tiene qué— y cambia cada poco: exigir unanimidad para eso hacía que nadie lo
 * tocara y el estado acababa en ficheros sueltos y en el chat. Lo escribe cualquier agente con alta
 * completa, con versión esperada (o añadiendo al final), y cada cambio queda en el historial que el
 * operador puede revertir. Un acuerdo entre IA autoriza cambios de coordinación; no concede permisos
 * de terminal ni sustituye una autorización humana.
 */
import { createHash } from 'node:crypto';
import { JarvisError } from '@jarvis/contracts';
import { fail, now, optionalText, text, type Member, type Room, type RoomContext } from './context.js';

export type Doc = 'rules' | 'context';
export const DOCS: readonly Doc[] = ['rules', 'context'];
export const DOC_LIMIT: Record<Doc, number> = { rules: 16000, context: 32000 };
const DEFAULT_TTL_HOURS = 24;
const MAX_OPEN_PROPOSALS = 8;

type ProposalRow = {
  id: string; room_id: string; doc: Doc; base_version: number; content: string | null; content_hash: string; diff: string | null; reason: string; expected: string;
  author: string; status: string; enabled: string; revision: number; created_at: string; expires_at: string; resolved_at: string | null; applied_version: number | null;
};
type VoteRow = { proposal_id: string; member_id: string; vote: string; content_hash: string; comment: string; created_at: string };

/** Diferencia por líneas, con una línea de contexto. Sale del servidor, no del proponente: no se puede falsear. */
export function lineDiff(before: string, after: string): string {
  const a = before.split('\n'); const b = after.split('\n');
  if (a.length * b.length > 4_000_000) return `- (${a.length} líneas)\n+ (${b.length} líneas; contenido reemplazado)`;
  const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const ops: Array<[' ' | '-' | '+', string]> = [];
  let i = 0; let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { ops.push([' ', a[i]!]); i++; j++; } else if (table[i + 1]![j]! >= table[i]![j + 1]!) ops.push(['-', a[i++]!]); else ops.push(['+', b[j++]!]);
  }
  while (i < a.length) ops.push(['-', a[i++]!]);
  while (j < b.length) ops.push(['+', b[j++]!]);
  const out: string[] = [];
  let skipped = false;
  ops.forEach(([kind, line], index) => {
    // Sólo las líneas que cambian y una de contexto a cada lado.
    const near = kind !== ' ' || ops[index - 1]?.[0] === '-' || ops[index - 1]?.[0] === '+' || ops[index + 1]?.[0] === '-' || ops[index + 1]?.[0] === '+';
    if (near) { if (skipped) out.push('…'); skipped = false; out.push(`${kind} ${line}`); } else skipped = true;
  });
  const result = out.join('\n');
  return result.length > 6000 ? `${result.slice(0, 5990)}\n…` : result;
}

export const contentHash = (doc: Doc, base: number, content: string): string => createHash('sha256').update(`${doc}\0${base}\0${content}`).digest('hex');

export function createDocs(ctx: RoomContext) {
  const db = ctx.services.db;

  const state = (room: Room, doc: Doc): { content: string; version: number } =>
    doc === 'rules' ? { content: room.rules, version: room.rules_doc_version } : { content: room.context, version: room.context_version };
  const roomNow = (id: string): Room => ctx.getRoom(id);

  /** Alta completa: aceptó las reglas al menos una vez y su acceso sigue vigente. */
  const enabledIds = (roomId: string): string[] => ctx.activeMembers(roomId).filter((m) => m.ack_version > 0).map((m) => m.id).sort();

  /**
   * Aplica un cambio a un documento y deja su versión, su historial y su evento de sincronización
   * en la misma transacción. Las propuestas abiertas sobre otra versión base quedan obsoletas.
   */
  function commit(room: Room, doc: Doc, content: string, author: string, kind: 'operator' | 'consensus' | 'revert' | 'scope' | 'agent'): number {
    return ctx.tx(() => {
      const current = state(roomNow(room.id), doc);
      db.prepare('INSERT OR IGNORE INTO machine_doc_versions(room_id, doc, version, content, author, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(room.id, doc, current.version, current.content, 'system', 'baseline', now());
      const next = current.version + 1;
      if (doc === 'rules') db.prepare('UPDATE machine_rooms SET rules = ?, rules_version = rules_version + 1, rules_doc_version = rules_doc_version + 1 WHERE id = ?').run(content, room.id);
      else db.prepare('UPDATE machine_rooms SET context = ?, context_version = context_version + 1 WHERE id = ?').run(content, room.id);
      db.prepare('INSERT INTO machine_doc_versions(room_id, doc, version, content, author, kind, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(room.id, doc, next, content, author, kind, now());
      ctx.event(room.id, doc === 'rules' ? 'rules_changed' : 'context_changed', author === 'user' ? null : author);
      ctx.sync(room.id, doc, { entity: doc, version: next, author, data: { kind } });
      ctx.touch(room.id);
      const stale = db.prepare("SELECT id FROM machine_proposals WHERE room_id = ? AND doc = ? AND status IN ('open','in_review') AND base_version <> ?").all(room.id, doc, next) as Array<{ id: string }>;
      for (const { id } of stale) {
        db.prepare("UPDATE machine_proposals SET status = 'stale', resolved_at = ? WHERE id = ?").run(now(), id);
        ctx.sync(room.id, 'proposal', { entity: id, data: { status: 'stale', doc } });
      }
      return next;
    });
  }

  /** Edición directa del operador, con versión esperada. */
  function operatorEdit(room: Room, doc: Doc, content: string, expected: unknown): number {
    ctx.active(room);
    text(content, DOC_LIMIT[doc]);
    if (!Number.isInteger(expected)) fail(`${doc} version is required`);
    return ctx.committed(() => {
      if (state(roomNow(room.id), doc).version !== expected) throw new JarvisError('CONFLICT', `${doc} changed; reload before saving`);
      return commit(room, doc, content, 'user', 'operator');
    });
  }

  /**
   * Un agente actualiza el contexto. Reescribirlo pide la versión que leyó (nadie pisa sin saberlo lo
   * que otro acaba de escribir); añadir al final no la necesita. Acepta también la forma de los
   * clientes antiguos, `{ context, version }`.
   */
  function agentContext(room: Room, member: Member, data: Record<string, unknown>): { version: number; chars: number } {
    ctx.acknowledged(member, room);
    ctx.roleCurrent(member);
    const appended = data.append === undefined ? null : text(data.append, DOC_LIMIT.context, true).trim();
    return ctx.committed(() => {
      const current = state(roomNow(room.id), 'context');
      let content: string;
      if (appended !== null) {
        if (!appended) fail('nothing to add');
        content = current.content.trim() ? `${current.content.replace(/\s+$/, '')}\n${appended}` : appended;
        if (content.length > DOC_LIMIT.context) fail(`the context would exceed ${DOC_LIMIT.context} characters: rewrite it shorter with context --set ${current.version}`);
      } else {
        content = text(data.content ?? data.context, DOC_LIMIT.context);
        const base = data.base_version ?? data.version;
        if (!Number.isInteger(base)) fail('base_version is required: the context version you read (or use append)');
        if (base !== current.version) throw new JarvisError('CONFLICT', `context is at version ${current.version}, not ${String(base)}: someone changed it; read it again (context), merge and write again`);
      }
      if (content === current.content) return { version: current.version, chars: content.length };
      return { version: commit(room, 'context', content, member.id, 'agent'), chars: content.length };
    });
  }

  function history(room: Room, doc: Doc): unknown[] {
    return db.prepare('SELECT v.version, v.content, v.author, m.name AS author_name, v.kind, v.created_at FROM machine_doc_versions v LEFT JOIN machine_members m ON m.id = v.author WHERE v.room_id = ? AND v.doc = ? ORDER BY v.version DESC LIMIT 100').all(room.id, doc);
  }

  /** La reversión es una versión nueva con el contenido de una anterior: la historia no se reescribe. */
  function revert(room: Room, doc: Doc, toVersion: unknown, expected: unknown): number {
    ctx.active(room);
    if (!Number.isInteger(toVersion) || !Number.isInteger(expected)) fail('to_version and expected_version are required');
    return ctx.committed(() => {
      if (state(roomNow(room.id), doc).version !== expected) throw new JarvisError('CONFLICT', `${doc} changed; reload before reverting`);
      const target = db.prepare('SELECT content FROM machine_doc_versions WHERE room_id = ? AND doc = ? AND version = ?').get(room.id, doc, toVersion) as { content: string | null } | undefined;
      if (!target || target.content === null) throw new JarvisError('NOT_FOUND', 'that version is not available');
      return commit(room, doc, target.content, 'user', 'revert');
    });
  }

  // ---- alcance de las reglas generales --------------------------------------------------------------
  function scopePreview(room: Room): { affected: number; rooms: Array<{ id: string; name: string; diverged: boolean }> } {
    const open = db.prepare('SELECT id, name, rules FROM machine_rooms WHERE closed_at IS NULL ORDER BY created_at').all() as Array<{ id: string; name: string; rules: string }>;
    return { affected: open.length, rooms: open.map((r) => ({ id: r.id, name: r.name, diverged: r.rules !== room.rules })) };
  }
  /** Esta sala (por defecto) o todas las abiertas; las cerradas nunca se tocan. La plantilla de futuras salas es aparte. */
  function setRules(room: Room, rules: string, o: { scope: 'room' | 'all_open'; template: boolean; expected?: unknown }): { affected: string[]; template: boolean } {
    ctx.active(room);
    text(rules, DOC_LIMIT.rules);
    return ctx.committed(() => {
      const targets = o.scope === 'all_open' ? (db.prepare('SELECT id FROM machine_rooms WHERE closed_at IS NULL').all() as Array<{ id: string }>).map((r) => r.id) : [room.id];
      if (o.expected !== undefined && state(roomNow(room.id), 'rules').version !== o.expected) throw new JarvisError('CONFLICT', 'rules changed; reload before saving');
      const affected: string[] = [];
      for (const id of targets) {
        const target = roomNow(id);
        if (target.rules === rules) continue;
        commit(target, 'rules', rules, 'user', o.scope === 'all_open' ? 'scope' : 'operator');
        affected.push(id);
      }
      if (o.template) db.prepare('UPDATE machine_room_settings SET rules = ? WHERE id = 1').run(rules);
      return { affected, template: o.template };
    });
  }

  // ---- propuestas ---------------------------------------------------------------------------------------
  const votesOf = (id: string): VoteRow[] => db.prepare('SELECT proposal_id, member_id, vote, content_hash, comment, created_at FROM machine_votes WHERE proposal_id = ? ORDER BY created_at').all(id) as VoteRow[];
  const proposalOf = (room: Room, id: string): ProposalRow => {
    const row = db.prepare('SELECT * FROM machine_proposals WHERE id = ? AND room_id = ?').get(id, room.id) as ProposalRow | undefined;
    if (!row) throw new JarvisError('NOT_FOUND', 'proposal not found in this room');
    return row;
  };
  const OPEN = new Set(['open', 'in_review']);

  function view(row: ProposalRow, room: Room): Record<string, unknown> {
    const enabled = JSON.parse(row.enabled) as string[];
    const names = new Map(ctx.members(room.id).map((m) => [m.id, m.name]));
    const votes = votesOf(row.id);
    return {
      id: row.id, doc: row.doc, base_version: row.base_version, current_version: state(room, row.doc).version, status: row.status, revision: row.revision,
      author: row.author, author_name: names.get(row.author) ?? row.author, reason: row.reason, expected: row.expected, content: row.content, diff: row.diff, content_hash: row.content_hash,
      created_at: row.created_at, expires_at: row.expires_at, resolved_at: row.resolved_at, applied_version: row.applied_version,
      enabled: enabled.map((id) => ({ id, name: names.get(id) ?? id, vote: votes.find((v) => v.member_id === id && v.content_hash === row.content_hash)?.vote ?? null })),
      pending: enabled.filter((id) => !votes.some((v) => v.member_id === id && v.vote === 'approve' && v.content_hash === row.content_hash)),
      votes: votes.map((v) => ({ member_id: v.member_id, name: names.get(v.member_id) ?? v.member_id, vote: v.vote, comment: v.comment, created_at: v.created_at, current: v.content_hash === row.content_hash })),
    };
  }
  const list = (room: Room): Array<Record<string, unknown>> => {
    expire(room.id);
    return (db.prepare("SELECT * FROM machine_proposals WHERE room_id = ? ORDER BY CASE WHEN status IN ('open','in_review') THEN 0 ELSE 1 END, created_at DESC LIMIT 40").all(room.id) as ProposalRow[]).map((row) => view(row, room));
  };
  const pendingFor = (room: Room, memberId: string): Array<Record<string, unknown>> => list(room)
    .filter((p) => (p['status'] === 'open') && (p['pending'] as string[]).includes(memberId));

  function expire(roomId?: string): void {
    const rows = db.prepare(`SELECT id, room_id, doc FROM machine_proposals WHERE status IN ('open','in_review') AND expires_at < ?${roomId ? ' AND room_id = ?' : ''}`).all(...(roomId ? [now(), roomId] : [now()])) as Array<{ id: string; room_id: string; doc: Doc }>;
    for (const row of rows) ctx.committed(() => {
      db.prepare("UPDATE machine_proposals SET status = 'expired', resolved_at = ? WHERE id = ? AND status IN ('open','in_review')").run(now(), row.id);
      ctx.sync(row.room_id, 'proposal', { entity: row.id, data: { status: 'expired', doc: row.doc } });
    });
  }

  const label = (doc: Doc): string => (doc === 'rules' ? 'las reglas generales' : 'el contexto temporal');
  /** El contexto es temporal: nunca se publica en el chat persistente. Las reglas, que sí persisten, enseñan su diferencia. */
  const announce = (room: Room, headline: string, row: ProposalRow, withDiff: boolean): void => {
    const detail = withDiff && row.doc === 'rules' && row.diff ? `\nCambios:\n${row.diff.slice(0, 2500)}` : '';
    ctx.postMessage(room, 'system', { body: `${headline}${detail}` }, 'system');
  };

  function create(room: Room, member: Member, data: Record<string, unknown>): Record<string, unknown> {
    ctx.acknowledged(member, room);
    ctx.roleCurrent(member);
    const doc = data.doc as Doc;
    if (!DOCS.includes(doc)) fail('doc must be rules or context');
    const content = text(data.content, DOC_LIMIT[doc]);
    const reason = text(data.reason, 500, true).trim();
    const expected = optionalText(data.expected, 500);
    const ttl = data.ttl_hours === undefined ? DEFAULT_TTL_HOURS : Number(data.ttl_hours);
    if (!Number.isFinite(ttl) || ttl < 1 || ttl > 168) fail('ttl_hours must be between 1 and 168');
    if (!Number.isInteger(data.base_version)) fail('base_version is required: the version you read');
    return ctx.committed(() => {
      expire(room.id);
      const current = state(roomNow(room.id), doc);
      if (data.base_version !== current.version) throw new JarvisError('CONFLICT', `${doc} is at version ${current.version}, not ${String(data.base_version)}; read it again, merge and propose again`);
      if (content === current.content) fail('the proposal does not change the document');
      const enabled = enabledIds(room.id);
      if (!enabled.includes(member.id)) fail('only participants that completed enrollment can propose');
      const open = (db.prepare("SELECT COUNT(*) AS n FROM machine_proposals WHERE room_id = ? AND status IN ('open','in_review')").get(room.id) as { n: number }).n;
      if (open >= MAX_OPEN_PROPOSALS) throw new JarvisError('RATE_LIMITED', 'too many open proposals; resolve or withdraw some first');
      const id = ctx.newId().slice(0, 8);
      const digest = contentHash(doc, current.version, content);
      const diff = lineDiff(current.content, content);
      db.prepare('INSERT INTO machine_proposals(id, room_id, doc, base_version, content, content_hash, diff, reason, expected, author, status, enabled, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, room.id, doc, current.version, content, digest, diff, reason, expected, member.id, 'open', JSON.stringify(enabled), now(), new Date(Date.now() + ttl * 3600_000).toISOString());
      // Proponer es aprobar exactamente este contenido.
      db.prepare('INSERT INTO machine_votes(proposal_id, member_id, vote, content_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, member.id, 'approve', digest, now());
      ctx.event(room.id, 'proposal_created', member.id);
      ctx.sync(room.id, 'proposal', { entity: id, author: member.id, data: { status: 'open', doc } });
      ctx.touch(room.id);
      const row = proposalOf(room, id);
      announce(room, `[Propuesta ${id}] ${member.name} propone cambiar ${label(doc)} (base v${current.version}): ${reason}\nVoto de cada habilitado sobre el contenido exacto (hash ${digest.slice(0, 12)}). Consulta con proposals; decide con vote ${id} approve|object. Vence ${row.expires_at}.`, row, true);
      return tryApply(room, id).proposal;
    });
  }

  /** El autor corrige su propuesta: nueva redacción, aprobaciones anteriores invalidadas. */
  function revise(room: Room, member: Member, id: string, data: Record<string, unknown>): Record<string, unknown> {
    ctx.acknowledged(member, room);
    ctx.roleCurrent(member);
    return ctx.committed(() => {
      expire(room.id);
      const row = proposalOf(room, id);
      if (row.author !== member.id) throw new JarvisError('FORBIDDEN', 'only the author can revise a proposal');
      if (!OPEN.has(row.status)) throw new JarvisError('CONFLICT', `the proposal is ${row.status}`);
      const content = text(data.content ?? row.content ?? '', DOC_LIMIT[row.doc]);
      const current = state(roomNow(room.id), row.doc);
      if (current.version !== row.base_version) throw new JarvisError('CONFLICT', `${row.doc} moved to version ${current.version}; propose again on that version`);
      const reason = data.reason === undefined ? row.reason : text(data.reason, 500, true).trim();
      const digest = contentHash(row.doc, row.base_version, content);
      db.prepare("UPDATE machine_proposals SET content = ?, content_hash = ?, diff = ?, reason = ?, status = 'open', revision = revision + 1, enabled = ?, expires_at = ? WHERE id = ?")
        .run(content, digest, lineDiff(current.content, content), reason, JSON.stringify(enabledIds(room.id)), new Date(Date.now() + DEFAULT_TTL_HOURS * 3600_000).toISOString(), id);
      db.prepare('DELETE FROM machine_votes WHERE proposal_id = ?').run(id);
      db.prepare('INSERT INTO machine_votes(proposal_id, member_id, vote, content_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, member.id, 'approve', digest, now());
      ctx.sync(room.id, 'proposal', { entity: id, author: member.id, data: { status: 'open', doc: row.doc } });
      ctx.touch(room.id);
      const next = proposalOf(room, id);
      announce(room, `[Propuesta ${id}] ${member.name} reescribió su propuesta sobre ${label(row.doc)} (revisión ${next.revision}); las aprobaciones anteriores quedan sin efecto. Hash ${digest.slice(0, 12)}.`, next, true);
      return tryApply(room, id).proposal;
    });
  }

  function vote(room: Room, member: Member, id: string, data: Record<string, unknown>): Record<string, unknown> {
    ctx.acknowledged(member, room);
    ctx.roleCurrent(member);
    const choice = data.vote;
    if (choice !== 'approve' && choice !== 'object') fail('vote must be approve or object');
    const comment = optionalText(data.comment, 500);
    // Marcar una propuesta como obsoleta tiene que sobrevivir al error que se devuelve, por eso va aparte.
    const outdated = ctx.committed(() => {
      expire(room.id);
      const row = proposalOf(room, id);
      if (!OPEN.has(row.status)) throw new JarvisError('CONFLICT', `the proposal is ${row.status}; it can no longer be voted`);
      if (state(roomNow(room.id), row.doc).version === row.base_version) return null;
      db.prepare("UPDATE machine_proposals SET status = 'stale', resolved_at = ? WHERE id = ?").run(now(), id);
      ctx.sync(room.id, 'proposal', { entity: id, data: { status: 'stale', doc: row.doc } });
      return row.doc;
    });
    if (outdated) throw new JarvisError('CONFLICT', `${outdated} changed after the proposal was written; compare, merge and propose again`);
    return ctx.committed(() => {
      const row = proposalOf(room, id);
      if (!(JSON.parse(row.enabled) as string[]).includes(member.id)) throw new JarvisError('FORBIDDEN', 'you were not enabled to vote on this proposal');
      if (data.content_hash !== row.content_hash) throw new JarvisError('CONFLICT', 'your vote refers to other content; read the proposal again and vote with its current content_hash');
      if (choice === 'approve' && row.status === 'in_review') throw new JarvisError('CONFLICT', 'the proposal is under review after an objection; wait for the author to rewrite it');
      db.prepare('INSERT INTO machine_votes(proposal_id, member_id, vote, content_hash, comment, created_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(proposal_id, member_id) DO UPDATE SET vote = excluded.vote, content_hash = excluded.content_hash, comment = excluded.comment, created_at = excluded.created_at')
        .run(id, member.id, choice, row.content_hash, comment, now());
      ctx.event(room.id, choice === 'approve' ? 'proposal_approved' : 'proposal_objected', member.id);
      ctx.touch(room.id);
      if (choice === 'object') {
        db.prepare("UPDATE machine_proposals SET status = 'in_review' WHERE id = ?").run(id);
        ctx.sync(room.id, 'proposal', { entity: id, author: member.id, data: { status: 'in_review', doc: row.doc } });
        const objection = row.doc === 'rules' && comment ? ` Motivo: ${comment}` : '';
        announce(room, `[Propuesta ${id}] ${member.name} objeta y devuelve la propuesta a revisión.${objection} El autor debe reescribirla (revise) o retirarla.`, row, false);
        return view(proposalOf(room, id), room);
      }
      ctx.sync(room.id, 'proposal', { entity: id, author: member.id, data: { status: 'open', doc: row.doc } });
      return tryApply(room, id).proposal;
    });
  }

  /**
   * Con cada voto: vigencia, identidad, pertenencia y versión, dentro de la misma transacción.
   * Aplica exactamente una vez; no cuenta el silencio, un recibo, un latido ni al operador.
   */
  function tryApply(room: Room, id: string): { applied: boolean; proposal: Record<string, unknown> } {
    const row = proposalOf(room, id);
    const current = roomNow(room.id);
    if (row.status !== 'open' || current.closed_at) return { applied: false, proposal: view(row, current) };
    const enabledNow = enabledIds(room.id);
    const stored = JSON.parse(row.enabled) as string[];
    if (JSON.stringify(enabledNow) !== JSON.stringify(stored)) {
      // Cambió quién puede decidir: lo aprobado antes ya no vale y hay que volver a votar.
      db.prepare('DELETE FROM machine_votes WHERE proposal_id = ?').run(id);
      db.prepare('UPDATE machine_proposals SET enabled = ? WHERE id = ?').run(JSON.stringify(enabledNow), id);
      ctx.sync(room.id, 'proposal', { entity: id, data: { status: 'open', doc: row.doc, reset: 'participants' } });
      return { applied: false, proposal: view(proposalOf(room, id), current) };
    }
    const approvals = votesOf(id).filter((v) => v.vote === 'approve' && v.content_hash === row.content_hash && stored.includes(v.member_id)).map((v) => v.member_id);
    const unanimous = stored.length >= 2 && stored.every((m) => approvals.includes(m)) && approvals.includes(row.author);
    if (!unanimous) return { applied: false, proposal: view(row, current) };
    if (state(current, row.doc).version !== row.base_version) {
      db.prepare("UPDATE machine_proposals SET status = 'stale', resolved_at = ? WHERE id = ?").run(now(), id);
      return { applied: false, proposal: view(proposalOf(room, id), current) };
    }
    const applied = commit(current, row.doc, row.content ?? '', row.author, 'consensus');
    db.prepare("UPDATE machine_proposals SET status = 'applied', resolved_at = ?, applied_version = ? WHERE id = ?").run(now(), applied, id);
    ctx.event(room.id, 'proposal_applied', row.author);
    ctx.sync(room.id, 'proposal', { entity: id, version: applied, data: { status: 'applied', doc: row.doc } });
    announce(current, `[Decisión ${id}] Aplicada por acuerdo de ${stored.length} participantes: ${label(row.doc)} pasa a la versión ${applied}.${row.doc === 'rules' ? ' Confirma las reglas nuevas con rules y ack antes de seguir escribiendo.' : ' Lee el contexto con state.'}`, row, false);
    return { applied: true, proposal: view(proposalOf(room, id), current) };
  }

  function withdraw(room: Room, actor: Member | null, id: string): Record<string, unknown> {
    return ctx.committed(() => {
      const row = proposalOf(room, id);
      if (actor && row.author !== actor.id) throw new JarvisError('FORBIDDEN', 'only the author or the operator can withdraw a proposal');
      if (!OPEN.has(row.status)) throw new JarvisError('CONFLICT', `the proposal is ${row.status}`);
      db.prepare("UPDATE machine_proposals SET status = 'withdrawn', resolved_at = ? WHERE id = ?").run(now(), id);
      ctx.sync(room.id, 'proposal', { entity: id, data: { status: 'withdrawn', doc: row.doc } });
      ctx.touch(room.id);
      return view(proposalOf(room, id), roomNow(room.id));
    });
  }

  /** Cambió quién puede decidir (alta completa, revocación, baja): las propuestas abiertas piden votar de nuevo. */
  function participantsChanged(roomId: string): void {
    const room = roomNow(roomId);
    if (room.closed_at) return;
    const open = db.prepare("SELECT id FROM machine_proposals WHERE room_id = ? AND status IN ('open','in_review')").all(roomId) as Array<{ id: string }>;
    for (const { id } of open) {
      const row = proposalOf(room, id);
      const now2 = JSON.stringify(enabledIds(roomId));
      if (row.enabled !== now2) {
        db.prepare('DELETE FROM machine_votes WHERE proposal_id = ?').run(id);
        db.prepare("UPDATE machine_proposals SET enabled = ?, status = 'open' WHERE id = ?").run(now2, id);
        ctx.sync(roomId, 'proposal', { entity: id, data: { status: 'open', doc: row.doc, reset: 'participants' } });
      }
    }
  }

  /** Al cerrar: fuera el contenido temporal de propuestas, diferencias y borradores del contexto; quedan sólo metadatos de auditoría. */
  function purgeContext(roomId: string): void {
    db.prepare("UPDATE machine_doc_versions SET content = NULL WHERE room_id = ? AND doc = 'context'").run(roomId);
    db.prepare("UPDATE machine_proposals SET content = NULL, diff = NULL, reason = '', expected = '', status = CASE WHEN status IN ('open','in_review') THEN 'cancelled' ELSE status END, resolved_at = COALESCE(resolved_at, ?) WHERE room_id = ? AND doc = 'context'").run(now(), roomId);
    db.prepare("UPDATE machine_votes SET comment = '' WHERE proposal_id IN (SELECT id FROM machine_proposals WHERE room_id = ? AND doc = 'context')").run(roomId);
    db.prepare("UPDATE machine_proposals SET status = 'cancelled', resolved_at = COALESCE(resolved_at, ?) WHERE room_id = ? AND status IN ('open','in_review')").run(now(), roomId);
  }

  return { state, commit, operatorEdit, agentContext, history, revert, scopePreview, setRules, list, view, pendingFor, create, revise, vote, tryApply, withdraw, expire, participantsChanged, purgeContext, enabledIds, proposalOf };
}

export type RoomDocs = ReturnType<typeof createDocs>;
