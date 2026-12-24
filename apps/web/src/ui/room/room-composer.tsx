/**
 * Escribir en la sala: a quién, si es importante y a quién se menciona, debajo del texto.
 *
 * Sin destinatario elegido, una respuesta conserva el alcance del mensaje al que contesta: ampliarla
 * a todos es una decisión que se toma, no algo que pasa por descuido.
 */
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import { post } from '../../api/client.js';
import { Composer } from '../composer.jsx';
import { ACTION_ICON, Glyph, IMPORTANCE_ICON } from '../icons.jsx';
import { mentionTokens, newOperation, roomError } from './format.js';
import type { Member, Message } from './types.js';

const draftKey = (roomId: string): string => `jarvis.room.draft.${roomId}`;
const readDraft = (roomId: string): string => { try { return window.localStorage.getItem(draftKey(roomId)) ?? ''; } catch { return ''; } };

export function RoomComposer({ roomId, members, nameOf, replyTo, onCancelReply, onSent, onError }: {
  roomId: string;
  members: Member[];
  nameOf: (id: string) => string;
  replyTo: Message | null;
  onCancelReply: () => void;
  onSent: () => void;
  onError: (message: string) => void;
}): JSX.Element {
  const [text, setText] = useState(() => readDraft(roomId));
  const [recipient, setRecipient] = useState('');
  const [widen, setWiden] = useState(false);
  const [important, setImportant] = useState(false);
  const [reason, setReason] = useState('');
  const [sending, setSending] = useState(false);
  const operation = useRef(newOperation());
  const box = useRef<HTMLDivElement>(null);
  const available = members.filter((member) => !member.revoked_at && !member.removed_at);

  useEffect(() => {
    try { if (text) window.localStorage.setItem(draftKey(roomId), text); else window.localStorage.removeItem(draftKey(roomId)); } catch { /* El borrador dura lo que la pestaña. */ }
  }, [roomId, text]);
  useEffect(() => { setWiden(false); if (replyTo) box.current?.querySelector('textarea')?.focus(); }, [replyTo]);

  const send = async (): Promise<void> => {
    if (important && !reason.trim()) {
      onError('Un mensaje importante necesita un motivo: qué está detenido y qué decisión hace falta.');
      box.current?.querySelector<HTMLInputElement>('.room-reason')?.focus();
      return;
    }
    // Con `op_id`, repetir el envío tras un corte no lo duplica.
    const payload: Record<string, unknown> = { body: text, op_id: operation.current };
    if (recipient) payload['recipient'] = recipient;
    if (replyTo) payload['reply_to'] = replyTo.seq;
    if (widen) payload['audience'] = 'all';
    if (important) { payload['important'] = true; payload['reason'] = reason.trim(); }
    setSending(true);
    try {
      await post(`/api/machine-room/${encodeURIComponent(roomId)}/messages`, payload);
      setText(''); setImportant(false); setReason(''); onCancelReply();
      operation.current = newOperation();
      onError(''); onSent();
    } catch (error) { onError(roomError('No se pudo confirmar el envío del mensaje', error)); }
    finally { setSending(false); }
  };
  const mention = (id: string): void => {
    const token = mentionTokens(members).find((entry) => entry.id === id)?.token;
    if (!token) return;
    setText((value) => `${value}${value && !/\s$/.test(value) ? ' ' : ''}${token} `);
    box.current?.querySelector('textarea')?.focus();
  };

  return (
    <div ref={box} className="room-composer">
      <Composer value={text} onChange={setText} onSubmit={() => void send()} submitting={sending} placeholder="Escribe a la sala" label="Mensaje" submitLabel="Enviar a la sala"
        before={replyTo || important ? <div className="room-before">
          {replyTo ? <div className="room-replying">
            <p className="truncate"><strong>{nameOf(replyTo.sender)}</strong> {replyTo.body.slice(0, 160)}</p>
            <button type="button" className="icon-btn" aria-label="Cancelar la respuesta" onClick={onCancelReply}><Glyph icon={ACTION_ICON.reject} size={16} /></button>
            {replyTo.recipient ? <label className="check-line"><input type="checkbox" checked={widen} onChange={(event) => setWiden(event.target.checked)} />Que la lean todas las máquinas</label> : null}
          </div> : null}
          {important ? <input className="input room-reason" aria-label="Motivo de la importancia" placeholder="Qué está detenido y qué hay que decidir" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /> : null}
        </div> : null}
        controls={<>
          <label className="picker room-pick" title="Quién lo lee"><span className="visually-hidden">Destinatario</span>
            <select aria-label="Destinatario" value={recipient} onChange={(event) => setRecipient(event.target.value)}>
              <option value="">{replyTo?.recipient && !widen ? 'A quien iba' : 'Para todas'}</option>
              {available.map((member) => <option key={member.id} value={member.id}>Para {member.name}</option>)}
            </select></label>
          {available.length ? <label className="icon-btn room-at" title="Mencionar a una máquina"><Glyph icon={ACTION_ICON.mention} size={18} />
            <select aria-label="Mencionar" value="" onChange={(event) => mention(event.target.value)}><option value="">Mencionar a…</option>{available.map((member) => <option key={member.id} value={member.id}>{member.name}</option>)}</select></label> : null}
          <label className={`icon-btn room-urgent ${important ? 'on' : ''}`} title="Importante: avisa a los agentes"><Glyph icon={IMPORTANCE_ICON.high} size={18} />
            <input type="checkbox" className="visually-hidden" aria-label="Importante" checked={important} onChange={(event) => setImportant(event.target.checked)} /></label>
          <span className="grow" />
        </>} />
    </div>
  );
}
