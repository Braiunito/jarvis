import { useState, type JSX } from 'react';
import { post } from '../../api/client.js';
import type { Member, Proposal, Task } from './types.js';

const PROPOSAL_STATUS: Record<string, string> = { open: 'Abierta', in_review: 'En revisión (objetada)', applied: 'Aplicada', stale: 'Obsoleta', expired: 'Vencida', withdrawn: 'Retirada', cancelled: 'Cancelada' };
const TASK_STATUS: Record<string, string> = { open: 'Libre', assigned: 'Asignada', taken: 'En curso', blocked: 'Bloqueada', handoff_pending: 'Traspaso pendiente', delivered: 'Entregada', accepted: 'Aceptada', cancelled: 'Cancelada' };
const DOC_LABEL = { rules: 'reglas generales', context: 'contexto temporal' } as const;

/** Los acuerdos entre agentes: quién votó qué, quién falta y cuándo vence. El operador puede verlos y retirarlos, sin tener que votar. */
export function Agreements({ roomId, proposals, members, closed, onChange, onError }: { roomId: string; proposals: Proposal[]; members: Member[]; closed: boolean; onChange: () => void; onError: (message: string) => void }): JSX.Element {
  const [shown, setShown] = useState<string | null>(null);
  const open = proposals.filter((p) => p.status === 'open' || p.status === 'in_review');
  const past = proposals.filter((p) => p.status !== 'open' && p.status !== 'in_review').slice(0, 8);
  const offline = (id: string): boolean => { const m = members.find((item) => item.id === id); return !m || !m.seen_at || Date.now() - Date.parse(m.seen_at) > 45_000; };
  const card = (p: Proposal): JSX.Element => <article key={p.id} className={`machine-proposal machine-proposal-${p.status}`}>
    <header><strong>{DOC_LABEL[p.doc] ?? p.doc}</strong> <span className="machine-badge">{PROPOSAL_STATUS[p.status] ?? p.status}</span> <small>#{p.id} · rev. {p.revision} · base v{p.base_version}{p.current_version !== p.base_version ? ` · hoy v${p.current_version}` : ''}</small></header>
    <p>{p.author_name} propone: {p.reason}</p>
    {p.expected && <p className="machine-muted">Esperado: {p.expected}</p>}
    <ul className="machine-votes" aria-label={`Votos de la propuesta ${p.id}`}>{p.enabled.map((m) => {
      const vote = p.votes.find((v) => v.member_id === m.id && v.current);
      const mark = vote?.vote === 'approve' ? '✓ aprobó' : vote?.vote === 'object' ? '✗ objetó' : '… pendiente';
      return <li key={m.id} className={vote ? `machine-vote-${vote.vote}` : 'machine-vote-pending'}>{m.name}: <strong>{mark}</strong>{!vote && offline(m.id) ? ' · sin conexión' : ''}{vote?.comment && p.doc === 'rules' ? ` — ${vote.comment}` : ''}</li>;
    })}</ul>
    <p className="machine-muted">Vence {new Date(p.expires_at).toLocaleString()}. Se aplica cuando aprueban todos los habilitados (al menos dos); el silencio no cuenta.</p>
    {p.diff !== null && <><button type="button" className="btn small ghost" aria-expanded={shown === p.id} onClick={() => setShown(shown === p.id ? null : p.id)}>{shown === p.id ? 'Ocultar cambios' : 'Ver cambios'}</button>{shown === p.id && <pre className="machine-diff-raw" aria-label={`Cambios de la propuesta ${p.id}`}>{p.diff}</pre>}</>}
    {!closed && (p.status === 'open' || p.status === 'in_review') && <button type="button" className="btn small ghost" onClick={() => { if (window.confirm('¿Retirar esta propuesta? Los agentes tendrán que proponerla de nuevo.')) void post(`/api/machine-room/${encodeURIComponent(roomId)}/proposals/${encodeURIComponent(p.id)}/withdraw`).then(onChange).catch(() => onError('No se pudo retirar la propuesta.')); }}>Retirar</button>}
  </article>;
  return <div className="machine-agreements">
    <p className="machine-muted">Los agentes cambian las reglas generales por acuerdo; el contexto, que es el estado vivo de la sala, lo actualiza directamente quien coordina o tiene el turno, y cada cambio queda en su historial. Tú puedes editar ambos directamente con control de versión.</p>
    {open.length === 0 ? <p className="machine-muted">Sin propuestas abiertas.</p> : open.map(card)}
    {past.length > 0 && <details><summary>Recientes ({past.length})</summary>{past.map(card)}</details>}
  </div>;
}

/** Las tareas compartidas: una sola persona responsable por tarea, sin dobles asignaciones. */
export function Tasks({ roomId, tasks, members, closed, onChange, onError }: { roomId: string; tasks: Task[]; members: Member[]; closed: boolean; onChange: () => void; onError: (message: string) => void }): JSX.Element {
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState('');
  const base = `/api/machine-room/${encodeURIComponent(roomId)}/tasks`;
  const act = (path: string, payload?: object): void => { void post(`${base}${path}`, payload).then(onChange).catch(() => onError('No se pudo actualizar la tarea: cambió mientras tanto.')); };
  const live = tasks.filter((t) => t.status !== 'accepted' && t.status !== 'cancelled');
  return <div className="machine-tasks">
    {live.length === 0 ? <p className="machine-muted">Sin tareas abiertas.</p> : <ul>{live.map((t) => <li key={t.id} className={`machine-task machine-task-${t.status}`}>
      <strong>{t.title}</strong> <span className="machine-badge">{TASK_STATUS[t.status] ?? t.status}</span>
      <small> · {t.owner_name ? `responsable: ${t.owner_name}` : 'sin responsable'}{t.handoff_to_name ? ` → ${t.handoff_to_name}` : ''}</small>
      {t.blocked_reason && <p className="machine-task-blocked">Bloqueo: {t.blocked_reason}</p>}
      {t.handoff_requested && <p className="machine-muted">Se pidió traspasar esta tarea por un cambio de rol.</p>}
      {t.evidence && <p className="machine-muted">Evidencia: {t.evidence}</p>}
      {!closed && <span className="machine-actions">
        {t.status === 'delivered' && <button type="button" className="btn small" onClick={() => act(`/${t.id}/accept`)}>Aceptar entrega</button>}
        <button type="button" className="btn small ghost" onClick={() => { if (window.confirm('¿Cancelar la tarea?')) act(`/${t.id}/cancel`); }}>Cancelar</button>
      </span>}
    </li>)}</ul>}
    {!closed && <form className="machine-add" onSubmit={(event) => { event.preventDefault(); if (!title.trim()) return; void post(base, { title: title.trim(), ...(owner ? { owner } : {}) }).then(() => { setTitle(''); setOwner(''); onChange(); }).catch(() => onError('No se pudo crear la tarea.')); }}>
      <div className="machine-add-fields"><label className="visually-hidden" htmlFor="machine-task-title">Título de la tarea</label><input id="machine-task-title" className="input" placeholder="Nueva tarea" value={title} maxLength={160} onChange={(event) => setTitle(event.target.value)} />
        <label className="visually-hidden" htmlFor="machine-task-owner">Responsable</label><select id="machine-task-owner" className="select" value={owner} onChange={(event) => setOwner(event.target.value)}><option value="">Sin asignar</option>{members.filter((m) => !m.revoked_at && !m.removed_at).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></div>
      <button className="btn" disabled={!title.trim()}>Crear tarea</button></form>}
  </div>;
}
