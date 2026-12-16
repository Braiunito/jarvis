import { useState, type JSX } from 'react';
import type { Member, RoleRevision } from './types.js';

export type Delivery = { unreceived: number; received: number; queued: number; read: number; lastReply: number | null };

/** Cómo llegan los mensajes a una máquina, paso a paso: conexión, recepción, cola, lectura y respuesta no son lo mismo. */
export function deliveryOf(memberId: string, messages: Array<{ seq: number; sender: string }>, receipts: Array<{ message_seq: number; member_id: string; received_at: string | null; queued_at?: string | null; read_at: string | null }>): Delivery {
  const mine = receipts.filter((r) => r.member_id === memberId);
  const result: Delivery = { unreceived: 0, received: 0, queued: 0, read: 0, lastReply: null };
  for (const r of mine) {
    if (r.read_at) result.read++; else if (r.queued_at) result.queued++; else if (r.received_at) result.received++; else result.unreceived++;
  }
  result.lastReply = messages.filter((m) => m.sender === memberId).reduce<number | null>((last, m) => (last === null || m.seq > last ? m.seq : last), null);
  return result;
}

const MODE: Record<string, string> = { stream: 'en vivo', poll: 'sondeo', manual: 'manual: pendiente de reanudar entre revisiones' };

export function ListeningInfo({ member }: { member: Member }): JSX.Element | null {
  if (!member.receiver_provider && !member.receiver_seen_at) return null;
  const mode = member.listening ?? member.receiver_mode ?? null;
  return <small className="machine-listening">Escucha: {mode ? MODE[mode] ?? mode : 'sin datos'}{member.receiver_provider ? ` · ${member.receiver_provider} v${member.receiver_version ?? '?'}` : ''}{member.receiver_host ? ` · ${member.receiver_host}` : ''}
    {member.receiver_health === 'target_unreachable' ? ' · la sesión de destino no responde' : member.receiver_health === 'degraded' ? ' · conexión degradada' : ''}</small>;
}

/** Lo que se ve de cada participante además de lo básico: rol versionado, tarea, pendientes y diagnóstico. */
export function ParticipantDetails({ member, revision, delivery, closed, onSaveRole }: { member: Member; revision: RoleRevision | undefined; delivery: Delivery; closed: boolean; onSaveRole: (memberId: string, role: { name: string; responsibility: string; limits: string; handoff: boolean }) => Promise<void> }): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState('');
  const [responsibility, setResponsibility] = useState('');
  const [limits, setLimits] = useState('');
  const [handoff, setHandoff] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [diagnosing, setDiagnosing] = useState(false);
  const version = member.role_version ?? 0;
  const confirmed = (member.role_ack_version ?? 0) === version;
  const begin = (): void => { setName(member.role_name ?? ''); setResponsibility(member.role_responsibility ?? member.role ?? ''); setLimits(member.role_limits ?? ''); setHandoff(false); setError(''); setEditing(true); };
  return <div className="machine-details">
    {version > 0 && <small className="machine-role-revision">Rol rev. {version}: {confirmed ? '✓ confirmada por el agente' : '… pendiente de confirmar'}{revision && revision.noticed_by.length > 0 ? ` · avisó a ${revision.noticed_by.length} más` : ''}</small>}
    <ListeningInfo member={member} />
    <small className="machine-delivery" title="Cada paso se confirma por separado: recibir no es leer ni responder">Mensajes para esta máquina: {delivery.unreceived} sin recibir · {delivery.received} recibidos · {delivery.queued} en cola de la sesión · {delivery.read} leídos{delivery.lastReply ? ` · última respuesta #${delivery.lastReply}` : ' · aún no respondió'}</small>
    {member.task && <small className="machine-task-line">Tarea: {member.task.title}{member.task.blocked_reason ? ` · bloqueada: ${member.task.blocked_reason}` : ''}</small>}
    {member.receiver_paused && !member.revoked_at && <p role="status" className="notice machine-paused">
      <strong>Escucha en pausa.</strong> Esta máquina solo escucha entre turnos: {member.waiting === 1 ? '1 mensaje espera' : `${member.waiting ?? 0} mensajes esperan`} a que vuelva a lanzar <code>watch</code>. No requiere que hagas nada todavía.
    </p>}
    {member.receiver_down && !member.revoked_at && <div role="alert" className="notice danger machine-down">
      <strong>Receptor caído.</strong> Hay mensajes sin recibir y no da señales hace minutos: la IA no puede enterarse. Si la sesión de esa máquina está quieta, escribile allí: «relanzá watch de la sala en segundo plano».
      <button type="button" className="btn small ghost" aria-expanded={diagnosing} onClick={() => setDiagnosing((value) => !value)}>Diagnosticar</button>
      {diagnosing && <ol className="machine-diagnosis">
        <li>En esa máquina, <code>doctor --profile NOMBRE</code> dice qué etapa falla (conexión, credencial, sesión de destino, reglas, escucha).</li>
        <li>Si es Linux/macOS: <code>supervise status</code> muestra si el supervisor lo reinició y <code>restart</code> lo levanta ahora. Un estado «entrega incierta» requiere <code>resolve</code> tras revisar la sesión.</li>
        <li>Si es Windows: la escucha vive dentro de la sesión de Claude; hay que volver a lanzar <code>watch</code> como tarea en segundo plano.</li>
        <li>Si fue una credencial revocada o un enlace vencido, usa «Copiar credenciales» para dar uno nuevo.</li>
      </ol>}
    </div>}
    {(member.attention?.length ?? 0) > 0 && <ul className="machine-attention" aria-label={`Pendientes de ${member.name}`}>{member.attention!.filter((item) => item.kind !== 'undelivered').map((item) => <li key={item.key}>{item.detail}</li>)}</ul>}
    {!closed && !member.revoked_at && !editing && <button type="button" className="btn small ghost" onClick={begin}>Editar rol</button>}
    {editing && <form className="machine-role-form" onSubmit={(event) => {
      event.preventDefault();
      if (saving || (!name.trim() && !responsibility.trim())) return;
      setSaving(true); setError('');
      void onSaveRole(member.id, { name: name.trim(), responsibility: responsibility.trim(), limits: limits.trim(), handoff }).then(() => setEditing(false)).catch((e: unknown) => setError(e instanceof Error ? e.message : 'No se pudo guardar el rol.')).finally(() => setSaving(false));
    }}>
      <label>Nombre del rol<input className="input" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} /></label>
      <label>Responsabilidad<textarea className="input" value={responsibility} maxLength={600} onChange={(event) => setResponsibility(event.target.value)} /></label>
      <label>Límites operativos<textarea className="input" value={limits} maxLength={600} onChange={(event) => setLimits(event.target.value)} /></label>
      <label className="machine-check"><input type="checkbox" checked={handoff} onChange={(event) => setHandoff(event.target.checked)} /> Pedir que traspase sus tareas en curso</label>
      <small className="machine-muted">El rol orienta el trabajo; no cambia permisos. Todos los agentes serán avisados y {member.name} deberá confirmarlo.</small>
      {error && <p role="alert" className="notice danger">{error}</p>}
      <div className="machine-actions"><button className="btn small" disabled={saving || (!name.trim() && !responsibility.trim())}>{saving ? 'Guardando…' : 'Guardar rol'}</button><button type="button" className="btn small ghost" onClick={() => setEditing(false)}>Cancelar</button></div>
    </form>}
  </div>;
}
