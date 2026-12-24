/**
 * Una sala por dentro: la conversación entre las máquinas y tú.
 *
 * En el teléfono la conversación es toda la pantalla y lo demás está a un toque; en el escritorio lo
 * acordado y los participantes van al lado. Va montada con `key` por sala.
 */
import type { JSX } from 'react';
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { post } from '../../api/client.js';
import { goBack, navigate } from '../../router.js';
import { Empty, Loading } from '../bits.jsx';
import { ACTION_ICON, Glyph, IMPORTANCE_ICON, NAV_ICON } from '../icons.jsx';
import { useMedia, WIDE } from '../media.js';
import { readRoomCursor, useRoomFollow } from '../room-follow.js';
import { askText, Sheet } from '../sheet.jsx';
import { TopBar } from '../top-bar.jsx';
import { useVisibleHeight } from '../use-visible-height.js';
import { dayKey, dayLabel, fullTime, isPresent, mentionTokens, receiptSummary, roomError, roomIdentities, roomName } from './format.js';
import { RoomMessage } from './message.jsx';
import { Problem } from './problem.jsx';
import { closeRoom, deleteRoom, renameRoom, type Outcome } from './room-actions.js';
import { RoomComposer } from './room-composer.jsx';
import { RoomInfo, type Shown } from './room-info.jsx';
import type { Member, Message, Receipt } from './types.js';
import { FAST_MS } from './use-room-live.js';
import { useRoom } from './use-room.js';
import { useSeenSections } from './use-seen.js';

const NO_MEMBERS: Member[] = [];
const NO_MESSAGES: Message[] = [];
const NO_RECEIPTS: Receipt[] = [];

export function RoomView({ id, linked, panel }: {
  id: string;
  /** El mensaje de un enlace: una alerta tocada con la sala ya abierta. */
  linked: string | null;
  /** En el teléfono, si se está mirando quién hay en vez de la conversación. */
  panel: boolean;
}): JSX.Element {
  const room = useRoom(id);
  const { detail, reveal, setHighlight, setError, reload } = room;
  const messages = detail?.messages ?? NO_MESSAGES;
  const members = detail?.members ?? NO_MEMBERS;
  const receipts = detail?.receipts ?? NO_RECEIPTS;
  const { messagesRef, unread, onScroll, showLatest } = useRoomFollow(id, messages, room.ready, room.epoch);
  const wide = useMedia(WIDE);
  const [aside, setAside] = useState(true);
  const [full, setFull] = useState(false);
  const [options, setOptions] = useState(false);
  const [onlyImportant, setOnlyImportant] = useState(false);
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [away, setAway] = useState(false);
  // Hasta dónde se había leído al entrar: ahí va la raya de «Mensajes nuevos».
  const [openedAt] = useState(() => readRoomCursor(id));
  const [open, setOpen] = useState<Shown>(null);
  useVisibleHeight();

  const closed = Boolean(detail?.room.closed_at);
  const here = `/machine-room/${encodeURIComponent(id)}`;
  const showInfo = wide ? aside && !full : panel;
  const unseen = useSeenSections(detail, open);
  const news = !showInfo && Object.values(unseen).some(Boolean);

  const identities = useMemo(() => (detail ? roomIdentities(id, members, messages) : {}), [id, members, messages]);
  const names = useMemo(() => new Map(members.map((member) => [member.id, member.name])), [members]);
  const nameOf = useCallback((who: string): string => (who === 'user' ? 'Tú' : who === 'system' ? 'La sala' : names.get(who) ?? 'Alguien que ya no está'), [names]);
  const mentions = useMemo(() => mentionTokens(members).map((entry) => `${entry.id}\t${entry.token}`).join('\n'), [members]);
  const bySeq = useMemo(() => new Map(messages.map((message) => [message.seq, message])), [messages]);
  const received = useMemo(() => {
    const grouped = new Map<number, Receipt[]>();
    for (const receipt of receipts) grouped.set(receipt.message_seq, [...(grouped.get(receipt.message_seq) ?? []), receipt]);
    return new Map(messages.map((message) => [message.seq, receiptSummary(grouped.get(message.seq) ?? [], nameOf)]));
  }, [messages, receipts, nameOf]);

  // Al cargar mensajes anteriores la posición no se mueve: se conserva la distancia al final.
  const anchor = useRef<number | null>(null);
  useLayoutEffect(() => {
    const box = messagesRef.current;
    if (anchor.current !== null && box) { box.scrollTop = box.scrollHeight - anchor.current; anchor.current = null; }
  }, [messages[0]?.seq, messagesRef]);
  const loadOlder = (): void => room.loadOlder(() => { const box = messagesRef.current; anchor.current = box ? box.scrollHeight - box.scrollTop : null; });

  useEffect(() => {
    if (room.highlight === null) return undefined;
    messagesRef.current?.querySelector<HTMLElement>(`[data-room-seq="${room.highlight}"]`)?.scrollIntoView?.({ block: 'center' });
    const timer = window.setTimeout(() => setHighlight(null), 3000);
    return () => window.clearTimeout(timer);
  }, [room.highlight, messages.length, messagesRef, setHighlight]);
  const jumpTo = useCallback((seq: number): void => {
    if (messagesRef.current?.querySelector(`[data-room-seq="${seq}"]`)) setHighlight(seq); else reveal(seq);
  }, [messagesRef, reveal, setHighlight]);
  const handled = useRef('');
  useEffect(() => {
    if (!linked || !/^\d+$/.test(linked) || !room.ready || handled.current === linked) return;
    handled.current = linked;
    jumpTo(Number(linked));
  }, [linked, room.ready, jumpTo]);
  useEffect(() => {
    if (!full) return undefined;
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape' && !document.querySelector('dialog[open]')) setFull(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [full]);

  const act = async (work: Promise<Outcome>, done: () => void): Promise<void> => {
    setOptions(false);
    const outcome = await work;
    if (outcome === true) { setError(''); done(); } else if (outcome) setError(outcome);
  };
  /** Decidir lo que pidió una máquina: la respuesta le llega como mensaje dirigido. */
  const decide = useCallback((message: Message, decision: 'approve' | 'reject'): void => {
    void (async () => {
      const approve = decision === 'approve';
      const note = await askText({ title: approve ? 'Aprobar y que siga' : 'Rechazar', label: approve ? 'Un comentario o una condición, si quieres' : 'Por qué, o qué debe hacer en cambio, si quieres',
        body: message.important_reason ? <p>{message.important_reason}</p> : undefined, confirm: approve ? 'Aprobar' : 'Rechazar', danger: !approve, maxLength: 1000 });
      if (note === null) return;
      try { await post(`/api/machine-room/${encodeURIComponent(id)}/messages/${message.seq}/approval`, { decision, note }); setError(''); reload(); }
      catch (e) { setError(roomError(approve ? 'No se pudo aprobar' : 'No se pudo rechazar', e)); }
    })();
  }, [id, reload, setError]);
  const reply = useCallback((message: Message): void => setReplyTo(message), []);

  const back = panel && !wide ? { to: here, label: 'Volver a la conversación' } : { to: '/machine-room', label: 'Volver a las salas' };
  const toggleInfo = (): void => {
    if (wide) { setFull(false); setAside((value) => (full ? true : !value)); } else if (panel) goBack(here); else navigate(`${here}?panel=info`);
  };
  if (!detail) {
    return <div className="room"><TopBar title="Sala" tools={false} back={back} /><div className="page">{room.stale ? <Problem text={room.stale} /> : <Loading rows={5} shape="timeline" label="Abriendo la sala…" />}</div></div>;
  }

  const active = members.filter((member) => !member.removed_at && !member.revoked_at);
  const present = active.filter(isPresent).length;
  const shown = onlyImportant ? messages.filter((message) => message.important) : messages;
  const waiting = messages.filter((message) => message.approval === 'pending');
  const firstNew = openedAt === null ? undefined : shown.find((message) => message.seq > openedAt && message.sender !== 'user')?.seq;
  const state = closed ? { tone: '', text: 'Cerrada' } : room.stale ? { tone: 'warn', text: 'Desactualizada' } : room.live === 'live' ? { tone: 'ok', text: 'En vivo' }
    : room.live === 'connecting' ? { tone: 'warn', text: 'Reconectando…' } : { tone: '', text: `Sin flujo en vivo, se consulta cada ${FAST_MS / 1000} s` };

  return (
    <div className={`room ${showInfo ? 'with-info' : ''} ${full ? 'full' : ''}`}>
      <TopBar title={roomName(detail.room)} tools={false} back={back}
        subtitle={<><span className={`room-live tty-state ${state.tone}`} role="status" title={`Leído ${fullTime(new Date(room.refreshedAt).toISOString())}`}>{state.text}</span>{closed ? null : <>, {active.length === 0 ? 'sin máquinas' : `${active.length} ${active.length === 1 ? 'máquina' : 'máquinas'}${present ? `, ${present} ${present === 1 ? 'conectada' : 'conectadas'}` : ''}`}</>}</>}
        actions={<>
          <button type="button" className={`icon-btn ${showInfo ? 'on' : ''}`} aria-pressed={showInfo} aria-label={`Máquinas y acuerdos${news ? ', con cambios sin ver' : ''}`} title="Máquinas y acuerdos" onClick={toggleInfo}><Glyph icon={NAV_ICON.room} size={20} />{news ? <i className="dot" /> : null}</button>
          <button type="button" className="icon-btn" aria-label="Opciones de la sala" title="Opciones de la sala" aria-haspopup="dialog" onClick={() => setOptions(true)}><Glyph icon={ACTION_ICON.more} size={20} /></button>
        </>} />
      <div className="room-body">
        <section className="room-chat" aria-label="Conversación" hidden={!wide && panel}>
          {waiting.length > 0 ? <button type="button" className="room-waiting" onClick={() => jumpTo(waiting[0]!.seq)}><Glyph icon={IMPORTANCE_ICON.high} size={17} />
            <span className="truncate"><strong>{waiting.length === 1 ? `${nameOf(waiting[0]!.sender)} espera tu permiso` : `${waiting.length} pedidos esperan tu permiso`}</strong></span><span>Ver</span></button> : null}
          <div className="room-stream">
            <div className="room-messages" ref={messagesRef} tabIndex={0} role="log" aria-label="Mensajes" onScroll={(event) => { onScroll(); const box = event.currentTarget; setAway(box.scrollHeight - box.scrollTop - box.clientHeight > box.clientHeight * 0.6); }}>
              {room.olderAvailable ? <button type="button" className="btn small room-older" disabled={room.loadingOlder} onClick={loadOlder}>{room.loadingOlder ? 'Cargando…' : 'Cargar los anteriores'}</button> : null}
              {shown.length === 0 ? <Empty icon={ACTION_ICON.message} title={onlyImportant ? 'Nada importante por aquí' : 'Todavía no se ha dicho nada'}
                hint={onlyImportant ? 'En lo que está cargado no hay mensajes importantes.' : active.length ? 'Escribe a una máquina o a todas.' : 'Añade una máquina para empezar a hablar con ella.'}
                action={onlyImportant ? <button type="button" className="btn small" onClick={() => setOnlyImportant(false)}>Ver todos</button> : active.length || closed ? undefined : <button type="button" className="btn small primary" onClick={() => { if (!showInfo) toggleInfo(); }}><Glyph icon={ACTION_ICON.addMember} size={16} />Ver las máquinas</button>} /> : null}
              {shown.map((message, index) => {
                const previous = shown[index - 1];
                const newDay = !previous || dayKey(previous.created_at) !== dayKey(message.created_at);
                const isNew = message.seq === firstNew;
                const original = message.reply_to ? bySeq.get(message.reply_to) : undefined;
                const member = members.find((one) => one.id === message.sender);
                return <Fragment key={message.seq}>
                  {newDay ? <p className="room-day"><span>{dayLabel(message.created_at)}</span></p> : null}
                  {isNew ? <p className="room-new"><span>Mensajes nuevos</span></p> : null}
                  <RoomMessage message={message} name={nameOf(message.sender)} to={message.recipient ? (message.recipient === 'user' ? 'ti' : nameOf(message.recipient)) : null} slot={identities[message.sender] ?? 0}
                    joined={!newDay && !isNew && previous.sender === message.sender && previous.kind !== 'system'} last={index === shown.length - 1} present={member ? isPresent(member) : null}
                    receipt={received.get(message.seq)!.step} receiptLabel={received.get(message.seq)!.label} receiptDetail={received.get(message.seq)!.detail} quote={original ? `${nameOf(original.sender)}: ${original.body.slice(0, 120)}` : null} mentions={mentions} highlighted={room.highlight === message.seq} closed={closed}
                    onReply={reply} onJump={jumpTo} onDecide={decide} />
                </Fragment>;
              })}
            </div>
            {unread > 0 ? <button type="button" className="room-unread" onClick={showLatest}>{unread} {unread === 1 ? 'mensaje nuevo' : 'mensajes nuevos'}<Glyph icon={ACTION_ICON.latest} size={16} /></button>
              : away ? <button type="button" className="to-latest" aria-label="Bajar a lo último" title="Bajar a lo último" onClick={showLatest}><Glyph icon={ACTION_ICON.latest} size={20} /></button> : null}
          </div>
          <div className="room-dock">
            <Problem text={room.stale} quiet />
            <Problem text={room.error} onClose={() => setError('')} />
            {closed ? <p className="room-closed"><strong>Sala cerrada.</strong> Se puede consultar, pero ya no se escribe en ella.</p>
              : <RoomComposer roomId={id} members={members} nameOf={nameOf} replyTo={replyTo} onCancelReply={() => setReplyTo(null)} onSent={() => { showLatest(); reload(); }} onError={setError} />}
          </div>
        </section>
        <aside className="room-side" aria-label="Máquinas y acuerdos" hidden={!showInfo}>
          <RoomInfo detail={detail} shown={open} onShow={setOpen} unseen={unseen} colorOf={(who) => identities[who] ?? 0} nameOf={nameOf} onChange={reload} />
        </aside>
      </div>
      <Sheet open={options} onClose={() => setOptions(false)} title={roomName(detail.room)} description={<>Creada el {fullTime(detail.room.created_at)}. <span className="mono">{id.slice(0, 8)}</span></>}>
        <div className="options">
          <button type="button" className="option" aria-pressed={onlyImportant} onClick={() => { setOnlyImportant((value) => !value); setOptions(false); }}><Glyph icon={IMPORTANCE_ICON.high} size={18} /><span className="option-text"><strong>{onlyImportant ? 'Ver todos los mensajes' : 'Ver sólo lo importante'}</strong></span></button>
          {wide ? <button type="button" className="option" onClick={() => { setFull((value) => !value); setOptions(false); }}><Glyph icon={full ? ACTION_ICON.exitFullscreen : ACTION_ICON.fullscreen} size={18} /><span className="option-text"><strong>{full ? 'Salir de pantalla completa' : 'Conversación a pantalla completa'}</strong>{full ? null : <small>Escape para volver.</small>}</span></button> : null}
          <button type="button" className="option" onClick={() => void act(renameRoom(detail.room), reload)}><Glyph icon={ACTION_ICON.rename} size={18} /><span className="option-text"><strong>Cambiar el nombre</strong></span></button>
          {closed ? <button type="button" className="option danger" onClick={() => void act(deleteRoom(detail.room), () => navigate('/machine-room'))}><Glyph icon={ACTION_ICON.remove} size={18} /><span className="option-text"><strong>Eliminar la sala</strong><small>Con sus mensajes y accesos.</small></span></button>
            : <button type="button" className="option danger" onClick={() => void act(closeRoom(detail.room), reload)}><Glyph icon={ACTION_ICON.stop} size={18} /><span className="option-text"><strong>Cerrar la sala</strong><small>Se desconectan las máquinas y se borra el contexto.</small></span></button>}
        </div>
        <p className="field-help">Un mensaje dirigido lo ven sus participantes y tú. «Importante» avisa a los agentes; a tu teléfono sólo te avisan las máquinas.</p>
      </Sheet>
    </div>
  );
}
