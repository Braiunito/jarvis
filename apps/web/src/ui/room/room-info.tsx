/**
 * Lo que acompaña a la conversación: lo acordado y quién está.
 *
 * Al lado en el escritorio; en el teléfono es la pantalla que hay detrás del botón de participantes,
 * como los datos de un grupo en cualquier chat. Lo largo se abre en su hoja.
 */
import type { JSX, ReactNode } from 'react';
import { useState } from 'react';
import { post, put } from '../../api/client.js';
import { ACTION_ICON, Glyph, NAV_ICON, STATUS_ICON, type LucideIcon } from '../icons.jsx';
import { Sheet } from '../sheet.jsx';
import { Agreements, isOpenProposal, isOpenTask, Tasks } from './agreements.jsx';
import { fullTime, isPresent, presence, roomError } from './format.js';
import { deliveryOf, ParticipantDetails, type Access } from './participant-details.jsx';
import { Problem } from './problem.jsx';
import { Robot } from './robot.jsx';
import { DocHistory, RulesEditor, SharedDoc } from './shared-doc.jsx';
import type { Detail, Member } from './types.js';
import type { Section } from './use-seen.js';

export type Shown = Section | 'activity' | null;

const EVENT_NAME: Record<string, string> = {
  resource_link_created: 'Enlace de acceso creado', resource_link_used: 'Se conectó con su enlace', member_removed: 'Quitada de la sala', message_queued: 'Mensaje enviado a su sesión',
  receiver_host_changed: 'Escucha desde otra máquina', room_created: 'Sala creada', member_contact: 'Contacto con la sala', member_working: 'Trabajando', member_idle: 'Esperando', member_created: 'Añadida a la sala',
  member_revoked: 'Acceso revocado', message_sent: 'Mensaje enviado', message_received: 'Mensaje recibido', message_read: 'Mensaje leído', room_closed: 'Sala cerrada', role_changed: 'Rol cambiado',
  role_confirmed: 'Rol confirmado', rules_changed: 'Reglas cambiadas', context_changed: 'Contexto cambiado', proposal_created: 'Propuesta nueva', proposal_approved: 'Propuesta aprobada', proposal_objected: 'Propuesta objetada',
  proposal_applied: 'Acuerdo aplicado', task_created: 'Tarea creada', receiver_down: 'Dejó de escuchar', receiver_back: 'Vuelve a escuchar', credentials_rotated: 'Credenciales rotadas',
};

const plural = (many: number, one: string, several: string): string => `${many} ${many === 1 ? one : several}`;

export function RoomInfo({ detail, shown, onShow, unseen, colorOf, nameOf, onChange }: {
  detail: Detail;
  /** Lo que está abierto en su hoja, y lo que cambió sin que se haya mirado. */
  shown: Shown;
  onShow: (what: Shown) => void;
  unseen: Record<Section, boolean>;
  colorOf: (id: string) => number;
  nameOf: (id: string) => string;
  onChange: () => void;
}): JSX.Element {
  const { room, members } = detail;
  const [memberId, setMemberId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [access, setAccess] = useState<Access | null>(null);
  const closed = Boolean(room.closed_at);
  const active = members.filter((member) => !member.removed_at);
  const member = active.find((one) => one.id === memberId) ?? null;
  const proposals = (detail.proposals ?? []).filter(isOpenProposal).length;
  const tasks = (detail.tasks ?? []).filter(isOpenTask).length;
  const close = (): void => onShow(null);

  const entry = (id: Section | 'activity', icon: LucideIcon, title: string, note: ReactNode): JSX.Element => {
    const news = id !== 'activity' && unseen[id];
    return <button type="button" className={`option room-entry ${news ? 'changed' : ''}`} data-section={id} aria-haspopup="dialog" onClick={() => onShow(id)}>
      <Glyph icon={icon} size={18} /><span className="option-text"><strong>{title}</strong></span>
      <span className="row-meta">{news ? <><i className="dot" /><span>Cambió</span></> : note}</span><Glyph icon={ACTION_ICON.chevron} size={15} /></button>;
  };

  return <div className="room-info">
    <section aria-label="Lo compartido">
      {entry('context', ACTION_ICON.context, 'Contexto', `versión ${room.context_version}`)}
      {entry('rules', ACTION_ICON.rules, 'Reglas', `versión ${room.rules_doc_version ?? room.rules_version}`)}
      {entry('agreements', ACTION_ICON.agreements, 'Acuerdos', proposals ? plural(proposals, 'abierto', 'abiertos') : '')}
      {entry('tasks', NAV_ICON.runs, 'Tareas', tasks ? plural(tasks, 'abierta', 'abiertas') : '')}
      {entry('activity', STATUS_ICON.activity, 'Actividad', '')}
    </section>
    <section className="room-members" aria-label="Máquinas">
      <div className="spread"><h2 className="band">Máquinas</h2>
        {closed ? null : <button type="button" className="btn small ghost" onClick={() => setAdding(true)}><Glyph icon={ACTION_ICON.addMember} size={16} />Añadir</button>}</div>
      {active.length === 0 ? <p className="muted room-none">Todavía no hay ninguna. Añade una y pega su enlace en la sesión que quieras traer.</p> : null}
      {active.map((one) => <MemberRow key={one.id} member={one} color={colorOf(one.id)} onOpen={() => setMemberId(one.id)} />)}
    </section>

    <Sheet open={shown === 'context'} onClose={close} title="Contexto" className="wide" description="Lo vigente: qué se decidió y quién sigue. Las máquinas nuevas lo leen antes que el historial. Se borra al cerrar la sala.">
      <div className="stack" data-panel="context">
        <SharedDoc roomId={room.id} doc="context" label="Contexto de la sala" placeholder="En qué punto está el trabajo" serverText={room.context} serverVersion={room.context_version} disabled={closed} maxLength={32000}
          onSave={async (text, base) => { try { await put(`/api/machine-room/${encodeURIComponent(room.id)}/context`, { context: text, version: base }); onChange(); } catch (e) { throw new Error(roomError('No se pudo guardar el contexto', e)); } }} />
        <DocHistory roomId={room.id} doc="context" currentVersion={room.context_version} disabled={closed} onReverted={onChange} />
      </div>
    </Sheet>
    <Sheet open={shown === 'rules'} onClose={close} title="Reglas" className="wide" description="Al cambiarlas, cada máquina tiene que confirmarlas antes de volver a escribir.">
      <div className="stack" data-panel="rules">
        <RulesEditor room={room} onSaved={onChange} />
        <DocHistory roomId={room.id} doc="rules" currentVersion={room.rules_doc_version ?? 1} disabled={closed} onReverted={onChange} />
      </div>
    </Sheet>
    <Sheet open={shown === 'agreements'} onClose={close} title="Acuerdos" className="wide"><Agreements roomId={room.id} proposals={detail.proposals ?? []} members={members} closed={closed} onChange={onChange} /></Sheet>
    <Sheet open={shown === 'tasks'} onClose={close} title="Tareas" className="wide"><Tasks roomId={room.id} tasks={detail.tasks ?? []} members={members} closed={closed} onChange={onChange} /></Sheet>
    <Sheet open={shown === 'activity'} onClose={close} title="Actividad" description="Lo último que pasó en la sala, sin el contenido de los mensajes.">
      {(detail.events ?? []).length ? <ol className="room-events">{detail.events!.map((event, index) => <li key={index}><span>{EVENT_NAME[event.kind] ?? 'Otro cambio'}{event.member_id ? <>, <strong>{nameOf(event.member_id)}</strong></> : null}</span><time dateTime={event.created_at}>{fullTime(event.created_at)}</time></li>)}</ol> : <p className="muted">Sin actividad registrada.</p>}
    </Sheet>
    <Sheet open={member !== null} onClose={() => { setMemberId(null); setAccess(null); }} title={member?.name ?? 'Máquina'}>
      {member ? <ParticipantDetails key={member.id} roomId={room.id} member={member} revision={detail.role_revisions?.find((one) => one.member_id === member.id)} delivery={deliveryOf(member.id, detail.messages, detail.receipts ?? [])}
        closed={closed} access={access} onAccess={setAccess} onChange={onChange} onRemoved={() => setMemberId(null)} /> : null}
    </Sheet>
    <AddMember open={adding} roomId={room.id} onClose={() => setAdding(false)} onAdded={(id) => { setAdding(false); setAccess(null); setMemberId(id); onChange(); }} />
  </div>;
}

function MemberRow({ member, color, onOpen }: { member: Member; color: number; onOpen: () => void }): JSX.Element {
  const here = isPresent(member);
  const pending = (member.attention ?? []).filter((item) => item.kind !== 'undelivered').length;
  const unconfirmed = (member.role_version ?? 0) > 0 && member.role_ack_version !== member.role_version;
  return <button type="button" className={`room-member crew-${color % 8}`} data-member={member.id} aria-haspopup="dialog" onClick={onOpen}>
    <span className={`room-face ${here ? 'online' : ''}`}><Robot id={member.id} size={32} /></span>
    <span className="room-member-text">
      <span className="spread"><strong className="truncate">{member.name}</strong><span className={`row-meta room-presence ${here ? 'online' : ''}`}>{presence(member)}</span></span>
      {member.role_name || member.role ? <span className="room-role truncate">{member.role_name || member.role}</span> : null}
      {member.task ? <span className="room-role truncate">{member.task.blocked_reason ? <span className="danger-text">Bloqueada: </span> : 'Con: '}{member.task.title}</span> : null}
      {(member.receiver_down && !member.revoked_at) || pending || unconfirmed ? <span className="room-flags">
        {member.receiver_down && !member.revoked_at ? <span className="badge danger">No recibe</span> : null}
        {pending ? <span className="badge warn">{plural(pending, 'pendiente', 'pendientes')}</span> : null}
        {unconfirmed ? <span className="badge">Rol sin confirmar</span> : null}</span> : null}
    </span>
  </button>;
}

/** Una máquina nueva: un nombre y, si se quiere, para qué está. Luego se le da su enlace. */
function AddMember({ open, roomId, onClose, onAdded }: { open: boolean; roomId: string; onClose: () => void; onAdded: (id: string) => void }): JSX.Element {
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const add = async (): Promise<void> => {
    if (busy || !name.trim()) return;
    setBusy(true); setError('');
    try {
      const made = await post<{ id: string }>(`/api/machine-room/${encodeURIComponent(roomId)}/members`, { name: name.trim(), role: role.trim() });
      setName(''); setRole(''); onAdded(made.id);
    } catch (e) { setError(roomError('No se pudo añadir la máquina', e)); } finally { setBusy(false); }
  };
  return <Sheet open={open} onClose={onClose} title="Añadir una máquina" description="Después copias su enlace secreto y lo pegas en la sesión que quieras traer a la sala.">
    <form className="stack" onSubmit={(event) => { event.preventDefault(); void add(); }}>
      <Problem text={error} />
      <label className="field"><span>Nombre</span><input id="machine-name" className="input" data-autofocus value={name} maxLength={100} placeholder="Qué máquina o sesión es" onChange={(event) => setName(event.target.value)} /></label>
      <label className="field"><span>Rol, si quieres</span><input id="machine-role" className="input" value={role} maxLength={500} placeholder="De qué se encarga" onChange={(event) => setRole(event.target.value)} /></label>
      <button className="btn primary" disabled={busy || !name.trim()}>{busy ? 'Añadiendo…' : 'Añadir'}</button>
    </form>
  </Sheet>;
}
