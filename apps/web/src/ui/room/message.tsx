/**
 * Un mensaje de la sala.
 *
 * Cada participante tiene su color, su cara y su lado; lo tuyo va siempre a la derecha y en morado.
 * Los seguidos de la misma máquina se agrupan bajo un solo nombre. Lo largo se pliega: se lee de qué
 * va y se abre si interesa.
 */
import type { JSX, ReactNode } from 'react';
import { memo, useMemo, useState } from 'react';
import { ACTION_ICON, Glyph, IMPORTANCE_ICON } from '../icons.jsx';
import { Markdown, MarkdownText } from '../markdown.jsx';
import { fullTime, messageTime } from './format.js';
import { Robot } from './robot.jsx';
import type { Message } from './types.js';

/** Desde aquí un mensaje se pliega: medio folio es mucho para repasar una conversación. */
const LONG = 1100;

export interface MessageProps {
  message: Message;
  name: string;
  /** A quién va, si no es para todos. */
  to: string | null;
  slot: number;
  /** Sigue a otro suyo: no se repite quién es. */
  joined: boolean;
  last: boolean;
  present: boolean | null;
  /** En piezas sueltas y no en un objeto: así un mensaje sólo se repinta si cambió lo suyo. */
  receipt: 'sent' | 'received' | 'read';
  receiptLabel: string;
  receiptDetail: string;
  quote: string | null;
  mentions: string;
  highlighted: boolean;
  closed: boolean;
  onReply: (message: Message) => void;
  onJump: (seq: number) => void;
  onDecide: (message: Message, decision: 'approve' | 'reject') => void;
}

/** Las menciones por identidad, resaltadas dentro del texto. `tokens` es `id\ttoken` por línea. */
function useMentions(tokens: string): ((text: string) => ReactNode) | null {
  return useMemo(() => {
    const known = tokens.split('\n').filter(Boolean).map((line) => { const at = line.indexOf('\t'); return { id: line.slice(0, at), token: line.slice(at + 1) }; });
    if (!known.length) return null;
    const pattern = new RegExp(`(${known.map((entry) => entry.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length).join('|')})(?![\\w#])`, 'g');
    return (text: string) => (text.includes('@') ? text.split(pattern).map((part, index) => {
      const hit = known.find((entry) => entry.token === part);
      return hit ? <mark key={index} className="room-mention" data-member-id={hit.id}>{part}</mark> : part;
    }) : text);
  }, [tokens]);
}

export const RoomMessage = memo(function RoomMessage({ message, name, to, slot, joined, last, present, receipt, receiptLabel, receiptDetail, quote, mentions, highlighted, closed, onReply, onJump, onDecide }: MessageProps): JSX.Element {
  const paint = useMentions(mentions);
  // Se decide al llegar y no cambia solo: plegar lo que alguien está leyendo sería quitárselo.
  const [folded, setFolded] = useState(message.body.length > LONG && !last && message.approval !== 'pending');
  const mine = message.sender === 'user';
  const flags = `${highlighted ? 'highlight' : ''} ${message.important ? 'important' : ''}`;

  if (message.sender === 'system' || message.kind === 'system') {
    return <article data-room-seq={message.seq} className={`room-msg system ${flags}`}><p><span className="visually-hidden">Aviso de la sala: </span>{message.body}</p><time dateTime={message.created_at} title={fullTime(message.created_at)}>{messageTime(message.created_at)}</time></article>;
  }
  const body = mine ? <p className="room-own">{paint ? paint(message.body) : message.body}</p> : <Markdown source={message.body} />;
  return (
    <article data-room-seq={message.seq} className={`room-msg ${mine ? 'mine-msg' : `agent crew-${slot % 8} ${slot % 2 ? 'right' : 'left'}`} ${joined ? 'joined' : ''} ${flags}`}>
      {mine || joined ? <span className="visually-hidden">{mine ? 'Tú' : name}: </span> : (
        <header className="room-who">
          <span className={`room-face ${present ? 'online' : ''}`}><Robot id={message.sender} /></span>
          <strong>{name}</strong>
          {message.sender_status === 'working' ? <span className="faint" title="Lo que hacía al enviarlo">trabajando</span> : null}
        </header>
      )}
      <div className="room-bubble">
        {to ? <p className="room-to"><Glyph icon={ACTION_ICON.private} size={13} />Sólo para {to}</p> : null}
        {message.approval === 'pending' ? null : message.important ? <p className="room-flag"><Glyph icon={IMPORTANCE_ICON.high} size={15} />Importante{message.important_reason ? `: ${message.important_reason}` : ''}</p> : null}
        {message.reply_to ? <button type="button" className="room-quote" onClick={() => onJump(message.reply_to!)} aria-label={`Ir al mensaje original: ${quote ?? `número ${message.reply_to}`}`}><span>{quote ?? `Mensaje ${message.reply_to}`}</span></button> : null}
        <div className={folded ? 'room-folded' : undefined}><MarkdownText.Provider value={paint}>{body}</MarkdownText.Provider></div>
        {message.body.length > LONG && (folded || !last) ? <button type="button" className="fold-btn room-fold" aria-expanded={!folded} onClick={() => setFolded((value) => !value)}>{folded ? 'Leer entero' : 'Plegar'}</button> : null}
        {message.approval === 'pending' ? (
          <div className="room-approval" role="group" aria-label={`Pedido de aprobación de ${name}`}>
            <p><Glyph icon={IMPORTANCE_ICON.high} size={16} /><span><strong>{name} espera tu permiso para seguir</strong>{message.important_reason ? <><br />{message.important_reason}</> : null}</span></p>
            {closed ? null : <div className="row"><button type="button" className="btn small primary" onClick={() => onDecide(message, 'approve')}>Aprobar</button><button type="button" className="btn small" onClick={() => onDecide(message, 'reject')}>Rechazar</button></div>}
          </div>
        ) : message.approval ? (
          <p className={`room-decided ${message.approval}`}><Glyph icon={message.approval === 'approved' ? ACTION_ICON.approve : ACTION_ICON.reject} size={15} />Lo {message.approval === 'approved' ? 'aprobaste' : 'rechazaste'}{message.approval_note ? `: ${message.approval_note}` : ''}</p>
        ) : null}
        <footer className="room-foot">
          {closed ? null : <button type="button" className="room-reply" onClick={() => onReply(message)} aria-label={`Responder a ${mine ? 'tu mensaje' : name}`} title="Responder"><Glyph icon={ACTION_ICON.reply} size={16} /></button>}
          <time dateTime={message.created_at} title={fullTime(message.created_at)}>{messageTime(message.created_at)}</time>
          <span className={`room-ticks ${receipt === 'read' ? 'read' : ''}`} role="img" aria-label={receiptLabel} title={[receiptLabel, receiptDetail].filter(Boolean).join('\n')}><Glyph icon={receipt !== 'sent' ? ACTION_ICON.markRead : ACTION_ICON.approve} size={15} /></span>
        </footer>
      </div>
    </article>
  );
});
