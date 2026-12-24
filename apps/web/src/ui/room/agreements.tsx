import { useState, type JSX } from 'react';
import { post } from '../../api/client.js';
import { ErrorNote } from '../bits.jsx';
import { ACTION_ICON, Glyph, STATUS_ICON } from '../icons.jsx';
import { askConfirm } from '../sheet.jsx';
import { fullTime, isRecent } from './format.js';
import type { Member, Proposal, Task } from './types.js';

const PROPOSAL_STATUS: Record<string, string> = { open: 'Abierta', in_review: 'En revisión, con objeciones', applied: 'Aplicada', stale: 'Obsoleta', expired: 'Vencida', withdrawn: 'Retirada', cancelled: 'Cancelada' };
const TASK_STATUS: Record<string, { name: string; tone: string }> = {
  open: { name: 'Libre', tone: '' }, assigned: { name: 'Asignada', tone: 'accent' }, taken: { name: 'En curso', tone: 'running' }, blocked: { name: 'Bloqueada', tone: 'danger' },
  handoff_pending: { name: 'Traspaso pendiente', tone: 'warn' }, delivered: { name: 'Entregada', tone: 'ok' }, accepted: { name: 'Aceptada', tone: 'ok' }, cancelled: { name: 'Cancelada', tone: '' },
};
const DOC_LABEL = { rules: 'Cambiar las reglas generales', context: 'Cambiar el contexto' } as const;

export const isOpenProposal = (proposal: Proposal): boolean => proposal.status === 'open' || proposal.status === 'in_review';
export const isOpenTask = (task: Task): boolean => task.status !== 'accepted' && task.status !== 'cancelled';

/** Los acuerdos entre agentes: quién votó qué, quién falta y cuándo vence. Se pueden retirar sin votar. */
export function Agreements({ roomId, proposals, members, closed, onChange }: { roomId: string; proposals: Proposal[]; members: Member[]; closed: boolean; onChange: () => void }): JSX.Element {
  const [error, setError] = useState<unknown>(null);
  const open = proposals.filter(isOpenProposal);
  const past = proposals.filter((proposal) => !isOpenProposal(proposal)).slice(0, 8);
  const withdraw = async (proposal: Proposal): Promise<void> => {
    if (!await askConfirm({ title: '¿Retirar esta propuesta?', body: <p>Los agentes tendrán que volver a proponerla.</p>, confirm: 'Retirar la propuesta', danger: true })) return;
    try { await post(`/api/machine-room/${encodeURIComponent(roomId)}/proposals/${encodeURIComponent(proposal.id)}/withdraw`); setError(null); onChange(); } catch (e) { setError(e); }
  };
  const card = (proposal: Proposal): JSX.Element => (
    <article key={proposal.id} className="room-proposal">
      <header className="spread"><strong>{DOC_LABEL[proposal.doc] ?? proposal.doc}</strong><span className={`badge ${proposal.status === 'applied' ? 'ok' : proposal.status === 'in_review' ? 'warn' : proposal.status === 'open' ? 'running' : ''}`}>{PROPOSAL_STATUS[proposal.status] ?? proposal.status}</span></header>
      <p>{proposal.author_name} propone: {proposal.reason}</p>
      {proposal.expected ? <p className="muted">Se espera: {proposal.expected}</p> : null}
      <ul className="room-votes" aria-label={`Votos de la propuesta ${proposal.id}`}>{proposal.enabled.map((member) => {
        const vote = proposal.votes.find((entry) => entry.member_id === member.id && entry.current)?.vote ?? null;
        const comment = proposal.votes.find((entry) => entry.member_id === member.id && entry.current)?.comment;
        const here = isRecent(members.find((entry) => entry.id === member.id)?.seen_at);
        return <li key={member.id} className={vote ?? 'pending'}><Glyph icon={vote === 'approve' ? ACTION_ICON.approve : vote === 'object' ? ACTION_ICON.reject : STATUS_ICON.clock} size={15} />
          <span><strong>{member.name}</strong> {vote === 'approve' ? 'aprobó' : vote === 'object' ? 'objetó' : here ? 'no votó todavía' : 'no votó, y no está conectada'}{comment && proposal.doc === 'rules' ? `: ${comment}` : ''}</span></li>;
      })}</ul>
      {proposal.diff === null ? null : <details><summary>Ver los cambios</summary><pre className="room-diff">{proposal.diff.split('\n').map((line, index) => <span key={index} className={line.startsWith('+') ? 'add' : line.startsWith('-') || line.startsWith('−') ? 'remove' : undefined}>{line}{'\n'}</span>)}</pre></details>}
      <p className="row-meta">Sobre la versión {proposal.base_version}{proposal.current_version === proposal.base_version ? '' : `, y hoy ya va por la ${proposal.current_version}`}. {isOpenProposal(proposal) ? `Vence el ${fullTime(proposal.expires_at)}.` : ''}</p>
      {closed || !isOpenProposal(proposal) ? null : <button type="button" className="btn small" onClick={() => void withdraw(proposal)}>Retirar</button>}
    </article>
  );
  return <div className="stack">
    <ErrorNote error={error} />
    {open.length === 0 ? <p className="muted">No hay ninguna propuesta abierta.</p> : open.map(card)}
    <p className="field-help">Las reglas generales se cambian por acuerdo: hace falta que aprueben todas las máquinas con voto, al menos dos, y callar no cuenta como aprobar. El contexto lo actualiza directamente quien coordina. Tú puedes editar los dos.</p>
    {past.length > 0 ? <details className="room-past"><summary>Anteriores ({past.length})</summary>{past.map(card)}</details> : null}
  </div>;
}

/** Las tareas compartidas: un solo responsable por tarea, sin asignar dos veces lo mismo. */
export function Tasks({ roomId, tasks, members, closed, onChange }: { roomId: string; tasks: Task[]; members: Member[]; closed: boolean; onChange: () => void }): JSX.Element {
  const [title, setTitle] = useState('');
  const [owner, setOwner] = useState('');
  const [error, setError] = useState<unknown>(null);
  const base = `/api/machine-room/${encodeURIComponent(roomId)}/tasks`;
  const act = (path: string, payload?: object): Promise<boolean> => post(`${base}${path}`, payload).then(() => { setError(null); onChange(); return true; }, (e: unknown) => { setError(e); return false; });
  const cancel = async (task: Task): Promise<void> => { if (await askConfirm({ title: `¿Cancelar «${task.title}»?`, body: <p>Deja de contar como pendiente. Quien la llevaba recibe el aviso.</p>, confirm: 'Cancelar la tarea', cancel: 'Dejarla', danger: true })) await act(`/${task.id}/cancel`); };
  const live = tasks.filter(isOpenTask);
  return <div className="stack">
    <ErrorNote error={error} />
    {live.length === 0 ? <p className="muted">No hay tareas abiertas.</p> : <ul className="room-tasks">{live.map((task) => {
      const status = TASK_STATUS[task.status] ?? { name: task.status, tone: '' };
      return <li key={task.id}>
        <div className="spread"><strong>{task.title}</strong><span className={`badge ${status.tone}`}>{status.name}</span></div>
        <p className="row-meta">{task.owner_name ? `La lleva ${task.owner_name}` : 'Sin responsable'}{task.handoff_to_name ? `, y pasa a ${task.handoff_to_name}` : ''}{task.handoff_requested ? '. Se pidió traspasarla por un cambio de rol' : ''}</p>
        {task.blocked_reason ? <p className="room-blocked">La bloquea: {task.blocked_reason}</p> : null}
        {task.evidence ? <p className="muted">Prueba de que está: {task.evidence}</p> : null}
        {closed ? null : <div className="row">
          {task.status === 'delivered' ? <button type="button" className="btn small primary" onClick={() => void act(`/${task.id}/accept`)}>Aceptar la entrega</button> : null}
          <button type="button" className="btn small ghost" onClick={() => void cancel(task)}>Cancelar</button>
        </div>}
      </li>;
    })}</ul>}
    {closed ? null : <form className="room-new-task" onSubmit={(event) => { event.preventDefault(); if (title.trim()) void act('', { title: title.trim(), ...(owner ? { owner } : {}) }).then((ok) => { if (ok) { setTitle(''); setOwner(''); } }); }}>
      <label className="field"><span>Tarea nueva</span><input className="input" value={title} maxLength={160} placeholder="Qué hay que hacer" onChange={(event) => setTitle(event.target.value)} /></label>
      <label className="field"><span>Quién la lleva</span><select className="select" value={owner} onChange={(event) => setOwner(event.target.value)}><option value="">Quien la tome</option>{members.filter((member) => !member.revoked_at && !member.removed_at).map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label>
      <button className="btn" disabled={!title.trim()}>Crear la tarea</button>
    </form>}
  </div>;
}
