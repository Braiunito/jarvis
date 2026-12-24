/**
 * Una conversación, para leer. Los ficheros no se bajan solos: cada uno se trae al tocarlo, porque bajar
 * de más es lo que hace que una cuenta llame la atención.
 */
import type { JSX } from 'react';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { WhatsappAccount, WhatsappChat, WhatsappMessage } from '@jarvis/contracts';
import { conversationTextUrl, fetchWhatsappFile, useWhatsappMessages } from '../../api/whatsapp.js';
import { dayHeading } from '../../screens/alerts.jsx';
import { announce } from '../announce.jsx';
import { Empty, ErrorNote, Loading } from '../bits.jsx';
import { formatBytes } from '../chat/turn.jsx';
import { ACTION_ICON, Glyph, WHATSAPP_MEDIA_ICON } from '../icons.jsx';
import { WHATSAPP_MEDIA } from '../labels.js';
import { FilterChip } from '../primitives.jsx';
import { TopBar } from '../top-bar.jsx';

export function Conversation({ account, jid, onAsk }: { account: WhatsappAccount; jid: string; onAsk: (chat: WhatsappChat) => void }): JSX.Element {
  const [files, setFiles] = useState(false);
  const list = useWhatsappMessages(account.id, jid, files);
  const chat = list.data?.pages[0]?.chat;
  // Las páginas se cuentan desde lo último: si entra un mensaje entre dos, uno sale repetido.
  const messages = useMemo(() => [...new Map((list.data?.pages ?? []).flatMap((page) => page.messages).map((message) => [message.id, message])).values()].reverse(), [list.data]);
  const byId = useMemo(() => new Map(messages.map((message) => [message.id, message])), [messages]);

  const thread = useRef<HTMLDivElement>(null);
  const kept = useRef<{ first: string | undefined; last: string | undefined; height: number }>({ first: undefined, last: undefined, height: 0 });
  useLayoutEffect(() => {
    const box = thread.current;
    if (!box || !messages.length) return;
    const { first, last, height } = kept.current;
    const nearEnd = height - box.scrollTop - box.clientHeight < 120;
    // Lo que llega por arriba no mueve lo que se está leyendo; lo que llega por abajo se sigue si se estaba allí.
    if (first === undefined || (messages.at(-1)!.id !== last && nearEnd)) box.scrollTop = box.scrollHeight;
    else if (messages[0]!.id !== first && messages.at(-1)!.id === last) box.scrollTop += box.scrollHeight - height;
    kept.current = { first: messages[0]!.id, last: messages.at(-1)!.id, height: box.scrollHeight };
  }, [messages]);
  const filter = (): void => { kept.current = { first: undefined, last: undefined, height: 0 }; setFiles((value) => !value); };

  const days: Array<{ day: string; items: WhatsappMessage[] }> = [];
  for (const message of messages) {
    const day = dayHeading(message.at);
    if (days.at(-1)?.day === day) days.at(-1)!.items.push(message); else days.push({ day, items: [message] });
  }

  return <section className="wa-conversation" aria-label={chat ? `Conversación con ${chat.name}` : 'Conversación'}>
    <TopBar title={chat?.name ?? 'Conversación'} documentTitle="WhatsApp" subtitle={account.name} back={{ to: `/whatsapp/${account.id}`, label: 'Volver a los chats' }} tools={false} actions={<>
      <FilterChip active={files} icon={ACTION_ICON.attach} onClick={filter}>Archivos</FilterChip>
      <a className="icon-btn" href={conversationTextUrl(account.id, jid)} download aria-label="Descargar la conversación como texto" title="Descargar la conversación como texto"><Glyph icon={ACTION_ICON.download} size={18} /></a>
      <button type="button" className="btn small primary phone-icon" aria-label="Pedir a Jarvis" disabled={!chat} onClick={() => { if (chat) onAsk(chat); }}><Glyph icon={ACTION_ICON.aiSearch} size={17} /><span>Pedir a Jarvis</span></button>
    </>} />
    <div className="wa-thread" ref={thread} tabIndex={0} role="region" aria-label="Mensajes">
      {list.isLoading ? <Loading rows={5} shape="text" label="Abriendo la conversación…" /> : null}
      <ErrorNote error={list.error} onRetry={() => void list.refetch()} />
      {list.hasNextPage ? <button type="button" className="list-note linklike" disabled={list.isFetchingNextPage} onClick={() => void list.fetchNextPage()}>{list.isFetchingNextPage ? 'Cargando…' : 'Ver anteriores'}</button> : null}
      {list.data && !messages.length ? <Empty tight icon={files ? ACTION_ICON.attach : ACTION_ICON.empty} title={files ? 'En este chat no hay archivos' : 'Todavía no hay mensajes de este chat'}
        hint={files ? 'Aquí salen las fotos, vídeos, audios y documentos que se mandaron.' : 'El teléfono va mandando el historial poco a poco después de vincularlo.'} /> : null}
      {days.map(({ day, items }) => <section key={day} aria-label={day}>
        <h2 className="wa-day">{day}</h2>
        <ol className="wa-messages">{items.map((message, index) => (
          <Bubble key={message.id} message={message} quoted={message.replyTo ? byId.get(message.replyTo) : undefined} account={account.id} jid={jid}
            who={chat?.kind === 'group' && !message.mine && (index === 0 || items[index - 1]!.sender !== message.sender || items[index - 1]!.mine)} />
        ))}</ol>
      </section>)}
    </div>
  </section>;
}

function Bubble({ message, quoted, who, account, jid }: { message: WhatsappMessage; quoted: WhatsappMessage | undefined; who: boolean; account: string; jid: string }): JSX.Element {
  const time = new Date(message.at);
  return (
    <li className={`wa-message ${message.mine ? 'own' : ''}`}>
      <span className="visually-hidden">{message.mine ? 'Tú' : message.sender}: </span>
      {who ? <p className="wa-who" aria-hidden="true">{message.sender}</p> : null}
      {quoted ? <blockquote className="clamp-2">{quoted.text || (quoted.media ? WHATSAPP_MEDIA[quoted.media.kind] : '')}</blockquote> : null}
      {message.media ? <Media message={message} media={message.media} account={account} jid={jid} /> : null}
      {message.call ? <p className="wa-call"><Glyph icon={ACTION_ICON.call} />Llamada</p> : null}
      {message.text ? <p className="wa-text">{message.text}</p> : null}
      <p className="wa-foot">{message.reactions.length ? <span>{[...new Set(message.reactions)].join('')}</span> : null}
        <time dateTime={message.at} title={time.toLocaleString('es')}>{time.toLocaleTimeString('es', { hour: '2-digit', minute: '2-digit' })}</time></p>
    </li>
  );
}

function Media({ message, media, account, jid }: { message: WhatsappMessage; media: NonNullable<WhatsappMessage['media']>; account: string; jid: string }): JSX.Element {
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const kind = WHATSAPP_MEDIA[media.kind];
  const shows = ['image', 'sticker', 'video', 'audio'].includes(media.kind);
  const name = media.name ?? `${kind.toLowerCase()} ${message.at.slice(0, 16).replace(/[T:]/g, '-')}`;

  const bring = (): void => {
    setBusy(true); setError(null);
    fetchWhatsappFile(account, jid, message.id, name).then((ready) => {
      setUrl(ready);
      if (shows) { announce(`${kind} en pantalla`); return; }
      const link = document.createElement('a');
      link.href = ready; link.download = name;
      document.body.append(link); link.click(); link.remove();
      announce('Descargando');
    }, setError).finally(() => setBusy(false));
  };

  return <div className="wa-media">
    {url && shows ? <>
      {media.kind === 'video' ? <video src={`${url}&view=1`} controls playsInline preload="metadata" aria-label={name} />
        : media.kind === 'audio' ? <audio src={`${url}&view=1`} controls preload="metadata" aria-label={name} />
          : <img src={`${url}&view=1`} alt={message.text || `${kind} de ${message.mine ? 'ti' : message.sender}`} />}
      <a className="linklike" href={url} download={name}>Descargar</a>
    </> : (
      <button type="button" className="wa-file" disabled={busy} onClick={bring}>
        <Glyph icon={busy ? ACTION_ICON.timer : WHATSAPP_MEDIA_ICON[media.kind]} size={20} />
        <span><strong className="truncate">{media.name ?? kind}</strong><small>{busy ? 'Trayéndolo…' : `${media.kind === 'audio' ? 'Tocar para oírlo' : shows ? 'Tocar para verlo' : 'Tocar para descargar'}${media.bytes ? `, ${formatBytes(media.bytes)}` : ''}`}</small></span>
      </button>
    )}
    <ErrorNote error={error} onRetry={bring} />
  </div>;
}
