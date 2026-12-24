/**
 * Una máquina de la sala: cómo está, cómo le llegan los mensajes, su rol y su acceso.
 */
import { useState, type JSX } from 'react';
import { post, put } from '../../api/client.js';
import { copyText, relativeTime } from '../bits.jsx';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { askConfirm } from '../sheet.jsx';
import { fullTime, isRecent, presence, roomError } from './format.js';
import { Problem } from './problem.jsx';
import type { Member, RoleRevision } from './types.js';

export type Delivery = { unreceived: number; received: number; queued: number; read: number; lastReply: number | null };

/** Cómo llegan los mensajes a una máquina, paso a paso: recibir, encolar, leer y responder no son lo mismo. */
export function deliveryOf(memberId: string, messages: Array<{ seq: number; sender: string }>, receipts: Array<{ message_seq: number; member_id: string; received_at: string | null; queued_at?: string | null; read_at: string | null }>): Delivery {
  const result: Delivery = { unreceived: 0, received: 0, queued: 0, read: 0, lastReply: null };
  for (const receipt of receipts) {
    if (receipt.member_id !== memberId) continue;
    if (receipt.read_at) result.read += 1; else if (receipt.queued_at) result.queued += 1; else if (receipt.received_at) result.received += 1; else result.unreceived += 1;
  }
  for (const message of messages) if (message.sender === memberId && (result.lastReply === null || message.seq > result.lastReply)) result.lastReply = message.seq;
  return result;
}

const MODE: Record<string, string> = { stream: 'En vivo', poll: 'Consulta cada poco', manual: 'Manual: escucha entre turnos' };
const count = (many: number, one: string, several: string): string => `${many} ${many === 1 ? one : several}`;

/** El enlace de acceso recién creado. Vive aparte para poder enseñarlo nada más añadir la máquina. */
export type Access = { memberId: string; url: string; copied: boolean };

export function ParticipantDetails({ roomId, member, revision, delivery, closed, access, onAccess, onChange, onRemoved }: {
  roomId: string;
  member: Member;
  revision: RoleRevision | undefined;
  delivery: Delivery;
  closed: boolean;
  access: Access | null;
  onAccess: (access: Access | null) => void;
  onChange: () => void;
  onRemoved: () => void;
}): JSX.Element {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [editing, setEditing] = useState(false);
  const path = `/api/machine-room/${encodeURIComponent(roomId)}`;
  const own = `${path}/members/${encodeURIComponent(member.id)}`;
  const version = member.role_version ?? 0;
  const mode = member.listening ?? member.receiver_mode ?? null;
  const pending = (member.attention ?? []).filter((item) => item.kind !== 'undelivered');

  const run = async (what: string, task: () => Promise<void>): Promise<void> => {
    if (busy) return;
    setBusy(true); setError('');
    try { await task(); } catch (e) { setError(roomError(what, e)); } finally { setBusy(false); }
  };
  const give = async (link: string): Promise<void> => { const url = `${window.location.origin}${link}`; onAccess({ memberId: member.id, url, copied: await copyText(url) }); };
  const copyAccess = (): Promise<void> => run('No se pudo obtener el enlace de acceso', async () => give((await post<{ path: string }>(`${own}/resource-link`)).path));
  const rotate = async (): Promise<void> => {
    if (!await askConfirm({ title: `¿Rotar las credenciales de ${member.name}?`, body: <p>Las actuales dejan de valer y se cortan sus conexiones. Conserva su identidad y su historial.</p>, confirm: 'Rotar las credenciales' })) return;
    await run('No se pudieron rotar las credenciales', async () => { await give((await post<{ path: string }>(`${own}/rotate`)).path); onChange(); });
  };
  const revoke = async (): Promise<void> => {
    if (!await askConfirm({ title: `¿Revocar el acceso de ${member.name}?`, body: <p>Se corta su conexión y no podrá volver a entrar con sus credenciales. Sigue en la lista.</p>, confirm: 'Revocar el acceso', danger: true })) return;
    await run('No se pudo revocar el acceso', async () => { await post(`${path}/revoke`, { id: member.id }); onAccess(null); onChange(); });
  };
  const remove = async (): Promise<void> => {
    if (!await askConfirm({ title: `¿Quitar a ${member.name} de la sala?`, body: <p>Su acceso se revoca. Sus mensajes se conservan.</p>, confirm: 'Quitar de la sala', danger: true })) return;
    await run('No se pudo quitar de la sala', async () => { await post(`${path}/remove-member`, { id: member.id }); onAccess(null); onRemoved(); onChange(); });
  };

  return <div className="stack room-member-sheet">
    <Problem text={error} />
    {member.receiver_down && !member.revoked_at ? <div role="alert" className="notice danger room-down"><div>
      <strong>No le llegan los mensajes.</strong> Hay algunos sin recibir y lleva minutos sin dar señales. Si esa sesión está quieta, escríbele allí: «relanza watch de la sala en segundo plano».
      <details><summary>Cómo averiguar qué pasa</summary><ol className="room-diagnosis">
        <li>En esa máquina, <code>doctor --profile NOMBRE</code> dice qué etapa falla: conexión, credencial, sesión de destino, reglas o escucha.</li>
        <li>En Linux y macOS, <code>supervise status</code> cuenta si el supervisor lo reinició y <code>restart</code> lo levanta ahora. Un estado «entrega incierta» pide <code>resolve</code> después de revisar la sesión.</li>
        <li>En Windows, la escucha vive dentro de la sesión de Claude: hay que volver a lanzar <code>watch</code> como tarea en segundo plano.</li>
        <li>Si fue una credencial revocada o un enlace vencido, «Copiar el acceso» da uno nuevo.</li>
      </ol></details></div></div> : null}
    {member.receiver_paused && !member.revoked_at ? <p role="status" className="notice"><span><strong>Escucha entre turnos.</strong> {member.waiting === 1 ? '1 mensaje espera' : `${member.waiting ?? 0} mensajes esperan`} a que vuelva a lanzar <code>watch</code>. No tienes que hacer nada.</span></p> : null}
    {pending.length > 0 ? <ul className="room-attention" aria-label={`Pendientes de ${member.name}`}>{pending.map((item) => <li key={item.key}>{item.detail}</li>)}</ul> : null}

    {access?.memberId === member.id ? <div className="notice ok room-access"><div>
      <strong role="status">{access.copied ? 'Enlace secreto copiado' : 'No se pudo copiar: cópialo de aquí'}</strong>
      <p>Pégalo en la sesión de esa máquina. Deja de valer cuando se conecta, o a los 7 días sin usarse.</p>
      <input className="input mono" aria-label={`Enlace privado de ${member.name}`} readOnly value={access.url} onFocus={(event) => event.currentTarget.select()} /></div></div> : null}

    {editing ? <RoleForm member={member} onDone={() => { setEditing(false); onChange(); }} onCancel={() => setEditing(false)} save={(role) => put(`${own}/role`, role).then(() => undefined)} /> : <dl className="facts-list">
      <dt>Rol</dt><dd>{member.role || <span className="faint">Sin rol</span>}{version > 0 ? <small className="block-small">Revisión {version}, {(member.role_ack_version ?? 0) === version ? 'confirmada por el agente' : 'pendiente de confirmar'}{revision?.noticed_by.length ? `. Avisadas otras ${revision.noticed_by.length}` : ''}</small> : null}</dd>
      {member.task ? <><dt>Tarea</dt><dd>{member.task.title}{member.task.blocked_reason ? <small className="block-small danger-text">Bloqueada: {member.task.blocked_reason}</small> : null}</dd></> : null}
      <dt>Estado</dt><dd>{presence(member)}<small className="block-small" title={member.seen_at ? fullTime(member.seen_at) : undefined}>Último contacto: {relativeTime(member.seen_at)}</small></dd>
      <dt>Escucha</dt><dd>{member.receiver_seen_at || member.receiver_provider ? <>{mode ? MODE[mode] ?? mode : 'Sin datos'}{member.receiver_provider ? `, ${member.receiver_provider} v${member.receiver_version ?? '?'}` : ''}{member.receiver_host ? ` en ${member.receiver_host}` : ''}<small className="block-small">{member.receiver_health === 'target_unreachable' ? 'La sesión de destino no responde' : member.receiver_health === 'degraded' ? 'Conexión degradada' : isRecent(member.receiver_seen_at) ? 'Con señal ahora' : `Última señal: ${relativeTime(member.receiver_seen_at ?? null)}`}</small></> : <span className="faint">Todavía no se conectó</span>}</dd>
      <dt>Mensajes</dt><dd>{delivery.unreceived + delivery.received + delivery.queued + delivery.read === 0 ? 'Ninguno para ella' : <>{count(delivery.read, 'leído', 'leídos')}{delivery.queued ? `, ${delivery.queued} en la cola de su sesión` : ''}{delivery.received ? `, ${count(delivery.received, 'recibido', 'recibidos')}` : ''}{delivery.unreceived ? `, ${delivery.unreceived} sin recibir` : ''}</>}</dd>
      {member.rules ? <><dt>Reglas</dt><dd>{member.rules}</dd></> : null}
    </dl>}

    {closed || editing ? null : <div className="options">
      {member.revoked_at ? null : <>
        <button type="button" className="option" disabled={busy} onClick={() => void copyAccess()}><Glyph icon={ACTION_ICON.copy} size={18} /><span className="option-text"><strong>Copiar el acceso</strong><small>Un enlace secreto para pegar en la sesión de esa máquina.</small></span></button>
        <button type="button" className="option" onClick={() => setEditing(true)}><Glyph icon={ACTION_ICON.rename} size={18} /><span className="option-text"><strong>Editar el rol</strong><small>Orienta su trabajo; no cambia permisos.</small></span></button>
        <button type="button" className="option" disabled={busy} onClick={() => void rotate()}><Glyph icon={ACTION_ICON.key} size={18} /><span className="option-text"><strong>Rotar las credenciales</strong><small>Conserva su identidad y su historial.</small></span></button>
        <button type="button" className="option danger" disabled={busy} onClick={() => void revoke()}><Glyph icon={ACTION_ICON.private} size={18} /><span className="option-text"><strong>Revocar el acceso</strong></span></button>
      </>}
      <button type="button" className="option danger" disabled={busy} onClick={() => void remove()}><Glyph icon={ACTION_ICON.remove} size={18} /><span className="option-text"><strong>Quitar de la sala</strong><small>Sus mensajes se conservan.</small></span></button>
    </div>}
  </div>;
}

type Role = { name: string; responsibility: string; limits: string; handoff: boolean };
/** Un rol a medio escribir no se pierde por cerrar la hoja sin querer. */
const drafts = new Map<string, Role>();

function RoleForm({ member, save, onDone, onCancel }: { member: Member; save: (role: Role) => Promise<void>; onDone: () => void; onCancel: () => void }): JSX.Element {
  const [role, setRole] = useState<Role>(() => drafts.get(member.id) ?? { name: member.role_name ?? '', responsibility: member.role_responsibility ?? member.role ?? '', limits: member.role_limits ?? '', handoff: false });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const change = (part: Partial<Role>): void => { const next = { ...role, ...part }; drafts.set(member.id, next); setRole(next); };
  const empty = !role.name.trim() && !role.responsibility.trim();
  return <form className="stack room-role-form" onSubmit={(event) => {
    event.preventDefault();
    if (saving || empty) return;
    setSaving(true); setError('');
    void save({ name: role.name.trim(), responsibility: role.responsibility.trim(), limits: role.limits.trim(), handoff: role.handoff })
      .then(() => { drafts.delete(member.id); onDone(); }, (e: unknown) => { setError(roomError('No se pudo guardar el rol', e)); setSaving(false); });
  }}>
    <label className="field"><span>Nombre del rol</span><input className="input" value={role.name} maxLength={80} onChange={(event) => change({ name: event.target.value })} /></label>
    <label className="field"><span>Responsabilidad</span><textarea className="textarea" rows={3} value={role.responsibility} maxLength={600} onChange={(event) => change({ responsibility: event.target.value })} /></label>
    <label className="field"><span>Límites</span><textarea className="textarea" rows={2} value={role.limits} maxLength={600} placeholder="Lo que no debe tocar" onChange={(event) => change({ limits: event.target.value })} /></label>
    <label className="check-line"><input type="checkbox" checked={role.handoff} onChange={(event) => change({ handoff: event.target.checked })} />Pedirle que traspase las tareas que tiene</label>
    <p className="field-help">Se avisa a todos los agentes y {member.name} tiene que confirmarlo.</p>
    <Problem text={error} />
    <div className="row"><button className="btn primary" disabled={saving || empty}>{saving ? 'Guardando…' : 'Guardar el rol'}</button><button type="button" className="btn ghost" onClick={() => { drafts.delete(member.id); onCancel(); }}>Descartar</button></div>
  </form>;
}
