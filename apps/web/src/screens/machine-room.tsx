import { Fragment, useEffect, useRef, useState, type JSX } from 'react';
import { Check, CheckCheck } from 'lucide-react';
import { ApiError, UnauthenticatedError, api, get, post, put } from '../api/client.js';
import { useRoute } from '../router.js';
import { isSubmitKey } from '../ui/submit-key.js';
import { usePageMeta } from '../ui/page-meta.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, STATUS_ICON } from '../ui/icons.jsx';
import { readRoomCursor, useRoomFollow } from '../ui/room-follow.js';

type Room = { id: string; name?: string; created_at: string; closed_at: string | null; rules: string; rules_version: number; context: string; context_version: number };
type Member = { id: string; name: string; role?: string; status: string; seen_at: string | null; receiver_seen_at?: string | null; receiver_provider?: string | null; receiver_version?: string | null; receiver_host?: string | null; rules: string; revoked_at: string | null; removed_at?: string | null };
type Message = { seq: number; sender: string; recipient: string | null; body: string; created_at: string; sender_status?: string | null };
type Receipt = { message_seq: number; member_id: string; received_at: string | null; queued_at?: string | null; read_at: string | null };
type RoomEvent = { kind: string; member_id: string | null; created_at: string };
type Detail = { room: Room; members: Member[]; messages: Message[]; receipts?: Receipt[]; events?: RoomEvent[]; has_older?: boolean };

function mergeRoomDetail(previous: Detail | null, incoming: Detail): Detail {
  if (!previous || previous.room.id !== incoming.room.id) return incoming;
  const messages = new Map(previous.messages.map((message) => [message.seq, message]));
  for (const message of incoming.messages) messages.set(message.seq, message);
  const receipts = new Map((previous.receipts ?? []).map((receipt) => [`${receipt.message_seq}:${receipt.member_id}`, receipt]));
  for (const receipt of incoming.receipts ?? []) receipts.set(`${receipt.message_seq}:${receipt.member_id}`, receipt);
  return { ...previous, ...incoming, messages: [...messages.values()].sort((a, b) => a.seq - b.seq), receipts: [...receipts.values()] };
}

function roomIdentities(roomId: string, members: Member[], messages: Message[]): Record<string, number> {
  const key = `jarvis.room.identities.${roomId}`;
  const saved: Record<string, number> = {};
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [id, value] of Object.entries(parsed)) if (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < 10000 && !Object.values(saved).includes(value as number)) saved[id] = value as number;
    }
  } catch { /* Sin almacenamiento se usan las identidades de la conversación actual. */ }
  const ids = [...members.map((member) => member.id), ...messages.map((message) => message.sender)].filter((id) => id !== 'user');
  for (const id of ids) if (saved[id] === undefined) {
    let next = 0;
    while (Object.values(saved).includes(next)) next++;
    saved[id] = next;
  }
  try { window.localStorage.setItem(key, JSON.stringify(saved)); } catch { /* El chat sigue disponible. */ }
  return saved;
}

const dayKey = (date: string): string => new Date(date).toLocaleDateString('en-CA');
const dayLabel = (date: string): string => new Intl.DateTimeFormat('es-AR', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date(date));
const messageTime = (date: string): string => {
  const parts = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', second: '2-digit', hour12: true }).formatToParts(new Date(date));
  const part = (type: Intl.DateTimeFormatPartTypes): string => parts.find((item) => item.type === type)?.value ?? '';
  return `${part('hour')}:${part('minute')} ${part('dayPeriod')}`;
};

function roomError(action: string, error: unknown): string {
  if (error instanceof UnauthenticatedError) return `${action}: la sesión venció. Volvé a iniciar sesión.`;
  if (error instanceof ApiError) {
    const detail = error.status >= 500 ? 'el servidor no está disponible en este momento' : error.message;
    const request = error.requestId && error.requestId !== 'unknown' ? ` · referencia ${error.requestId}` : '';
    return `${action}: ${detail} (HTTP ${error.status}${request}).`;
  }
  return `${action}: no se pudo conectar con Jarvis. Comprobá tu conexión.`;
}

const roomName = (room: Room): string => room.name?.trim() || `Sala ${room.id.slice(0, 8)}`;

function RoomTitle({ room, onRename }: { room: Room; onRename: (id: string, name: string) => Promise<boolean> }): JSX.Element {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  if (editing) return <form className="machine-room-rename" onSubmit={(event) => { event.preventDefault(); if (!value.trim() || saving) return; setSaving(true); void onRename(room.id, value.trim()).then((ok) => { if (ok) setEditing(false); }).finally(() => setSaving(false)); }}>
    <input className="input" autoFocus aria-label="Nombre de la sala" maxLength={100} required value={value} onChange={(event) => setValue(event.target.value)} />
    <button className="btn small" disabled={saving || !value.trim()}>Guardar</button><button className="btn small ghost" type="button" onClick={() => setEditing(false)}>Cancelar</button>
  </form>;
  return <div className="machine-room-title"><strong>{roomName(room)}</strong><button className="btn small ghost" type="button" aria-label={`Renombrar ${roomName(room)}`} onClick={() => { setValue(room.name ?? ''); setEditing(true); }}><Glyph icon={ACTION_ICON.rename} /> Renombrar</button></div>;
}

function MemberRole({ role }: { role: string }): JSX.Element {
  const [expanded, setExpanded] = useState(false);
  const long = role.length > 200;
  return <p className="machine-member-role"><strong>Rol:</strong> {expanded || !long ? role : `${role.slice(0, 200)}…`}{long && <> <button className="machine-role-toggle" type="button" onClick={() => setExpanded((value) => !value)}>{expanded ? 'Contraer' : 'Ver más'}</button></>}</p>;
}

export function MachineRoomScreen(): JSX.Element {
  usePageMeta({ title: 'Sala de máquinas' });
  const [rooms, setRooms] = useState<Room[]>([]);
  const route = useRoute();
  const selected = route.segments[0] === 'machine-room' ? route.segments[1] ?? '' : '';
  const selectedRef = useRef('');
  const [fullScreen, setFullScreen] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [historyReady, setHistoryReady] = useState(false);
  const [historyEpoch, setHistoryEpoch] = useState(0);
  const { messagesRef, unread, onScroll, showLatest } = useRoomFollow(selected, detail?.room.id === selected ? detail.messages : [], historyReady && detail?.room.id === selected, historyEpoch);
  const [name, setName] = useState('');
  const [role, setRole] = useState('');
  const [credentialCopy, setCredentialCopy] = useState<{ memberId: string; url: string; manual: boolean } | null>(null);
  const [copyingMemberId, setCopyingMemberId] = useState<string | null>(null);
  const copyingCredential = useRef(false);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState('');
  const [recipient, setRecipient] = useState('');
  const [rules, setRules] = useState('');
  const [context, setContext] = useState('');
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const syncFailures = useRef(0);
  const latestLoadedSeq = useRef(0);
  const refreshInFlight = useRef(false);
  const loadRooms = (): void => { void get<{ rooms: Room[] }>('/api/machine-room').then((r) => setRooms(r.rooms)).catch((e: unknown) => setError(roomError('No se pudo cargar la lista de salas', e))); };
  const load = (id: string): void => {
    if (refreshInFlight.current) return;
    refreshInFlight.current = true;
    void (async () => {
      let bridging = false;
      try {
        let page = await get<Detail>(`/api/machine-room/${encodeURIComponent(id)}`);
        if (selectedRef.current !== id) return;
        const latest = page;
        const pages: Detail[] = [page];
        const prior = latestLoadedSeq.current;
        while (prior > 0 && page.has_older && page.messages.length > 0 && page.messages[0]!.seq > prior) {
          if (!bridging) { bridging = true; setHistoryReady(false); setHistoryEpoch((epoch) => epoch + 1); }
          const before = page.messages[0]!.seq;
          page = await get<Detail>(`/api/machine-room/${encodeURIComponent(id)}?before=${before}`);
          if (selectedRef.current !== id) return;
          if (page.messages.some((message) => message.seq >= before)) throw new Error('La página de historial no avanzó.');
          pages.push(page);
        }
        setDetail((previous) => pages.reduce((merged, next) => mergeRoomDetail(merged, next), previous));
        latestLoadedSeq.current = Math.max(prior, latest.messages.at(-1)?.seq ?? 0);
        syncFailures.current = 0; setSyncError('');
      } catch (e) {
        if (selectedRef.current !== id) return;
        syncFailures.current += 1;
        if (syncFailures.current >= 2) setSyncError(`${roomError('No se pudo actualizar la sala', e)} Se intentará nuevamente.`);
      } finally {
        if (selectedRef.current === id) { refreshInFlight.current = false; if (bridging) setHistoryReady(true); }
      }
    })();
  };
  useEffect(() => { loadRooms(); }, []);
  useEffect(() => {
    setFullScreen(false);
    selectedRef.current = selected;
    setDetail(null); setHistoryReady(false); setCredentialCopy(null); setRole('');
    setMessage(''); setRecipient(''); setError(''); setSyncError(''); syncFailures.current = 0; latestLoadedSeq.current = 0; refreshInFlight.current = false;
    if (!selected) return;
    let cancelled = false;
    let bootstrapped = false;
    let busy = false;
    const initialize = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        let page = await get<Detail>(`/api/machine-room/${encodeURIComponent(selected)}`);
        if (cancelled || selectedRef.current !== selected) return;
        const initial = page;
        const newestSeq = initial.messages.at(-1)?.seq ?? 0;
        setDetail((previous) => mergeRoomDetail(previous, initial));
        setRules(page.room.rules); setContext(page.room.context); setVersion(page.room.context_version);
        const cursor = readRoomCursor(selected);
        while (!cancelled && cursor !== null && page.has_older && page.messages.length > 0 && page.messages[0]!.seq > cursor) {
          const before = page.messages[0]!.seq;
          page = await get<Detail>(`/api/machine-room/${encodeURIComponent(selected)}?before=${before}`);
          if (cancelled || selectedRef.current !== selected) return;
          if (page.messages.some((message) => message.seq >= before)) throw new Error('La página de historial no avanzó.');
          const loadedPage = page;
          setDetail((previous) => mergeRoomDetail(previous, loadedPage));
        }
        if (!cancelled) { latestLoadedSeq.current = newestSeq; bootstrapped = true; setHistoryReady(true); setSyncError(''); syncFailures.current = 0; }
      } catch (e) {
        if (!cancelled && selectedRef.current === selected) setSyncError(`${roomError('No se pudo cargar el historial de la sala', e)} Se intentará nuevamente.`);
      } finally { busy = false; }
    };
    void initialize();
    const timer = window.setInterval(() => { if (bootstrapped) load(selected); else void initialize(); }, 3000);
    return () => { cancelled = true; window.clearInterval(timer); selectedRef.current = ''; };
  }, [selected]);
  useEffect(() => {
    if (!fullScreen) return;
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') setFullScreen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullScreen]);
  const select = (id: string): void => {
    if (id !== selected) route.navigate(id ? `/machine-room/${encodeURIComponent(id)}` : '/machine-room');
  };
  const renameRoom = async (id: string, name: string): Promise<boolean> => {
    setError('');
    try {
      const result = await put<{ room: Room }>(`/api/machine-room/${encodeURIComponent(id)}/name`, { name });
      setRooms((previous) => previous.map((room) => room.id === id ? result.room : room));
      setDetail((previous) => previous?.room.id === id ? { ...previous, room: result.room } : previous);
      return true;
    } catch (e) { setError(roomError('No se pudo renombrar la sala', e)); return false; }
  };
  const closeRoom = (room: Room): void => {
    if (!window.confirm(`¿Cerrar ${roomName(room)}? Se desconectarán sus participantes y se eliminará el contexto temporal.`)) return;
    setError(''); void post(`/api/machine-room/${encodeURIComponent(room.id)}/close`).then(() => { loadRooms(); if (selectedRef.current === room.id) load(room.id); }).catch((e: unknown) => setError(roomError('No se pudo cerrar la sala', e)));
  };
  const deleteRoom = (room: Room): void => {
    if (!window.confirm(`¿Eliminar ${roomName(room)}? Se borrarán sus mensajes y accesos de forma permanente.`)) return;
    setError(''); void api(`/api/machine-room/${encodeURIComponent(room.id)}`, { method: 'DELETE' }).then(() => {
      setRooms((previous) => previous.filter((item) => item.id !== room.id));
      if (selectedRef.current === room.id) select('');
    }).catch((e: unknown) => setError(roomError('No se pudo eliminar la sala', e)));
  };
  const action = (operation: Promise<unknown>): void => {
    setError(''); void operation.then(() => { load(selected); loadRooms(); }).catch((e: unknown) => setError(roomError('No se pudo completar la acción', e)));
  };
  const label = (id: string): string => id === 'user' ? 'Tú' : detail?.members.find((member) => member.id === id)?.name ?? id;
  const presence = (member: Member): string => member.revoked_at ? 'Acceso revocado' : !member.seen_at ? 'Sin conectar' : Date.now() - Date.parse(member.seen_at) < 45000 ? (member.status === 'working' ? 'Activo · Trabajando' : member.status === 'idle' ? 'Activo · Esperando' : 'Activo') : 'Sin contacto';
  const recent = (member: Member): boolean => !member.revoked_at && !!member.seen_at && Date.now() - Date.parse(member.seen_at) < 45000;
  const receiverInfo = (member: Member): string => !member.receiver_seen_at ? 'Receptor sin verificar' : Date.now() - Date.parse(member.receiver_seen_at) < 45000 ? `Contacto reciente del receptor · ${member.receiver_provider ?? 'agente'} v${member.receiver_version ?? '?'}${member.receiver_host ? ` en ${member.receiver_host}` : ''}` : `Receptor sin contacto reciente${member.receiver_host ? ` · último en ${member.receiver_host}` : ''}`;
  const eventLabel: Record<string, string> = { resource_link_created: 'Enlace de acceso creado', resource_link_used: 'Participante conectado mediante enlace', member_removed: 'Participante eliminado', message_queued: 'Enviado a la sesión', receiver_host_changed: 'Receptor en otra máquina', room_created: 'Sala creada', member_contact: 'Contacto con la sala', member_working: 'Trabajando', member_idle: 'Esperando', member_created: 'Acceso creado', member_revoked: 'Acceso revocado', message_sent: 'Mensaje enviado', message_received: 'Mensaje recibido por el receptor', message_read: 'Lectura confirmada', room_closed: 'Sala cerrada' };
  const identities = detail ? roomIdentities(detail.room.id, detail.members, detail.messages) : {};
  const copyCredentials = async (member: Member): Promise<void> => {
    if (copyingCredential.current) return;
    copyingCredential.current = true;
    setCopyingMemberId(member.id);
    const roomId = selected;
    try {
      setError('');
      const result = await post<{ path: string }>(`/api/machine-room/${encodeURIComponent(roomId)}/members/${encodeURIComponent(member.id)}/resource-link`);
      if (selectedRef.current !== roomId) return;
      const url = `${window.location.origin}${result.path}`;
      try {
        if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
        await navigator.clipboard.writeText(url);
        setCredentialCopy({ memberId: member.id, url, manual: false });
      } catch { setCredentialCopy({ memberId: member.id, url, manual: true }); }
    } catch (e) { setError(roomError('No se pudo obtener el enlace de acceso', e)); }
    finally { copyingCredential.current = false; setCopyingMemberId(null); }
  };
  const removeMember = (member: Member): void => {
    if (!window.confirm(`¿Eliminar a ${member.name} de la sala? Su acceso se revocará; sus mensajes se conservarán.`)) return;
    setCredentialCopy(null);
    action(post(`/api/machine-room/${encodeURIComponent(selected)}/remove-member`, { id: member.id }));
  };
  return <div className="page machine-room">
    <header className="machine-header">
      <div><span className="machine-eyebrow"><Glyph icon={NAV_ICON.sessions} size={14} /> ESPACIO COMPARTIDO</span><h2>Sala de máquinas</h2><p>Coordina agentes, comparte contexto y sigue la conversación.</p></div>
      <div className="machine-toolbar">
        <select className="select" aria-label="Sala" value={selected} onChange={(e) => select(e.target.value)}><option value="">Elegir sala</option>{selected && !rooms.some((room) => room.id === selected) && <option value={selected}>Sala · {selected.slice(0, 8)}</option>}{rooms.map((room) => <option key={room.id} value={room.id}>{roomName(room)} {room.closed_at ? '· cerrada' : '· abierta'}</option>)}</select>
        <div className="machine-toolbar-actions"><button className="btn primary" type="button" onClick={() => { void post<{ room: Room }>('/api/machine-room').then((r) => { loadRooms(); select(r.room.id); }).catch((e: unknown) => setError(roomError('No se pudo crear la sala', e))); }}><Glyph icon={ACTION_ICON.new} /> Nueva sala</button><a className="btn machine-skill-button" href="/api/machine-room/resources" target="_blank" rel="noopener noreferrer">Instalador skill</a></div>
      </div>
    </header>
    {error && <p role="alert" className="notice danger">{error}</p>}
    {syncError && <p role="status" className="notice">{syncError}</p>}
    {!selected ? <section className="machine-room-list" aria-label="Salas"><div className="machine-section-head"><div><h3>Salas</h3><p>Abre una sala para ver su conversación y participantes.</p></div><span className="machine-counter">{rooms.length}</span></div>
      {rooms.length === 0 ? <div className="machine-empty"><span className="machine-empty-icon"><Glyph icon={NAV_ICON.sessions} size={24} /></span><h3>Tu espacio de coordinación</h3><p>Crea una sala para empezar.</p></div> : <div className="machine-room-cards">{rooms.map((room) => <article className="machine-panel machine-room-card" key={room.id}><RoomTitle room={room} onRename={renameRoom} /><p><span className={`machine-room-state ${room.closed_at ? '' : 'online'}`}>{room.closed_at ? 'Cerrada' : 'Abierta'}</span> · Creada {new Date(room.created_at).toLocaleString()}</p><div className="machine-actions"><button className="btn small primary" type="button" onClick={() => select(room.id)}>Abrir sala</button>{room.closed_at ? <button className="btn small ghost" type="button" onClick={() => deleteRoom(room)}>Eliminar</button> : <button className="btn small ghost" type="button" onClick={() => closeRoom(room)}>Cerrar sala</button>}</div></article>)}</div>}
    </section> : !detail ? <div className="machine-empty"><p>{syncError ? 'No se pudo cargar la sala.' : 'Cargando sala…'}</p></div> : <>
      <div className="machine-room-bar"><RoomTitle room={detail.room} onRename={renameRoom} /><span className={`machine-room-state ${detail.room.closed_at ? '' : 'online'}`}><span aria-hidden="true">●</span> {detail.room.closed_at ? 'Sala cerrada' : 'Sala abierta'}</span><span className="machine-room-id" title={detail.room.id}>ID · {detail.room.id.slice(0, 8)}</span><span className="machine-room-count">{detail.members.filter((m) => !m.revoked_at).length} participantes</span>
        {detail.room.closed_at ? <button type="button" className="btn small ghost machine-close" onClick={() => deleteRoom(detail.room)}>Eliminar sala</button> : <button type="button" className="btn small ghost machine-close" onClick={() => closeRoom(detail.room)}>Cerrar sala</button>}
      </div>
      <div className="machine-layout">
        <section className={`machine-chat ${fullScreen ? 'machine-chat-fullscreen' : ''}`} aria-label="Conversación de la sala">
          <div className="machine-section-head"><div><h3>Conversación</h3><p>{historyReady ? 'Mensajes entre tú y las máquinas' : 'Buscando mensajes no leídos…'}</p></div><div className="machine-chat-heading-actions"><span className="machine-counter">{detail.messages.length}</span><button className="btn small ghost" type="button" aria-label={fullScreen ? 'Salir de pantalla completa' : 'Abrir chat en pantalla completa'} aria-pressed={fullScreen} onClick={() => setFullScreen((value) => !value)}><Glyph icon={fullScreen ? ACTION_ICON.exitFullscreen : ACTION_ICON.fullscreen} /><span>{fullScreen ? 'Salir' : 'Pantalla completa'}</span></button></div></div>
          <div className="machine-message-viewport"><div className="machine-messages" ref={messagesRef} onScroll={onScroll} aria-live="polite">{detail.messages.length === 0 ? <div className="machine-chat-empty"><Glyph icon={ACTION_ICON.message} size={22} /><p>La conversación empieza aquí</p><small>Envía un mensaje a una máquina o a todas.</small></div> : detail.messages.map((m, index) => {
            const mine = m.sender === 'user';
            const member = detail.members.find((item) => item.id === m.sender);
            const slot = identities[m.sender] ?? 0;
            const dayChanged = index === 0 || dayKey(detail.messages[index - 1]!.created_at) !== dayKey(m.created_at);
            const receipts = (detail.receipts ?? []).filter((receipt) => receipt.message_seq === m.seq);
            const received = receipts.length > 0 && receipts.every((receipt) => !!receipt.received_at);
            const read = received && receipts.every((receipt) => !!receipt.read_at);
            const receiptSummary = receipts.length === 0 ? 'Enviado · sin confirmaciones disponibles' : read ? 'Leído por todos' : received ? 'Recibido por todos' : 'Enviado · pendiente de recepción';
            const receiptDetails = receipts.map((receipt) => `${label(receipt.member_id)}: ${receipt.read_at ? 'lectura confirmada' : receipt.queued_at ? 'enviado a la sesión; lectura sin confirmar' : receipt.received_at ? 'recibido por el receptor' : 'pendiente de recepción'}`).join(' · ');
            const footer = <div className="machine-message-footer"><span className={m.recipient ? 'machine-directed' : undefined}>{m.recipient ? `Dirigido a ${label(m.recipient)}` : 'Todos'}</span><span aria-hidden="true"> · </span><time dateTime={m.created_at}>{messageTime(m.created_at)}</time><span className={`machine-ticks ${read ? 'read' : ''}`} aria-label={receiptSummary} role="img" title={[receiptSummary, receiptDetails].filter(Boolean).join(' — ')}>{received ? <CheckCheck aria-hidden="true" size={16} /> : <Check aria-hidden="true" size={16} />}</span></div>;
            const avatar = <span className="rail-mark chat-avatar machine-robot"><Glyph icon={STATUS_ICON.host} size={17} /><img src={`https://robohash.org/${encodeURIComponent(m.sender)}.png?set=set1&size=64x64`} alt="" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} /></span>;
            const status = member && <span className={`machine-dot ${recent(member) ? 'online' : ''}`} title={`Estado actual: ${presence(member)}`} aria-label={`Estado actual: ${presence(member)}`} />;
            const sentStatus = m.sender_status === 'working' ? 'Trabajando' : m.sender_status === 'idle' ? 'Esperando' : 'Sin registro';
            return <Fragment key={m.seq}>{dayChanged && <div className="machine-day-divider"><span>{dayLabel(m.created_at)}</span></div>}<article data-room-seq={m.seq} className={`machine-message ${mine ? 'mine' : `machine-agent machine-color-${slot % 8} ${slot % 2 ? 'right' : 'left'}`}`}>
              {mine ? <div className="chat-user"><div className="machine-message-meta"><strong>Tú</strong></div><p>{m.body}</p>{footer}</div> : <div className="machine-agent-layout"><div className="machine-agent-header">{avatar}{status}<strong>{label(m.sender)}</strong><span className="machine-message-status" title="Estado informado al enviar el mensaje">[ {sentStatus} ]</span></div><div className="chat-bubble historical-bubble"><p>{m.body}</p>{footer}</div></div>}

            </article></Fragment>;
          })}</div>{unread > 0 && <button className="btn small machine-unread" type="button" onClick={showLatest}>{unread} {unread === 1 ? 'mensaje nuevo' : 'mensajes nuevos'} ↓</button>}</div>
          {!detail.room.closed_at && <form className="machine-composer" onSubmit={(e) => { e.preventDefault(); const value = message; void post(`/api/machine-room/${selected}/messages`, { body: value, recipient: recipient || null }).then(() => { setMessage(''); setError(''); load(selected); }).catch((err: unknown) => setError(roomError('No se pudo confirmar el envío del mensaje', err))); }}>
            <textarea aria-label="Mensaje" placeholder="Escribe un mensaje para la sala…" value={message} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => { if (!isSubmitKey(e)) return; e.preventDefault(); e.currentTarget.form?.requestSubmit(); }} required maxLength={16000} rows={2} />
            <div className="machine-compose-actions"><label>Para <select className="select" aria-label="Destinatario" value={recipient} onChange={(e) => setRecipient(e.target.value)}><option value="">Todas las máquinas</option>{detail.members.filter((m) => !m.revoked_at).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label><button className="btn primary" disabled={!message.trim()}><Glyph icon={ACTION_ICON.send} /> Enviar</button></div>
          </form>}
          <p className="machine-hint">Los mensajes dirigidos se notifican al destinatario; todos los participantes pueden consultar el historial. Avatares por <a href="https://robohash.org/" target="_blank" rel="noreferrer">RoboHash</a>.</p>
        </section>
        <aside className="machine-side" aria-label="Detalles de la sala">
          <section className="machine-panel"><div className="machine-section-head"><div><h3>Máquinas</h3><p>Participantes de esta sala</p></div><Glyph icon={STATUS_ICON.host} size={16} /></div>
            <div className="machine-members">{detail.members.filter((member) => !member.removed_at).length === 0 ? <p className="machine-muted">Todavía no hay máquinas.</p> : detail.members.filter((member) => !member.removed_at).map((member) => {
              return <article key={member.id} className="machine-card"><span className="machine-avatar"><Glyph icon={STATUS_ICON.host} size={16} /></span><div className="machine-member-info"><strong>{member.name}</strong>{member.role ? <MemberRole role={member.role} /> : null}<span className={`machine-presence ${recent(member) ? 'online' : ''}`}><span className={`machine-dot ${recent(member) ? 'online' : ''}`} aria-hidden="true" /> {presence(member)}</span><small>{receiverInfo(member)}</small><small>Último contacto: {member.seen_at ? new Date(member.seen_at).toLocaleString() : 'nunca'}</small>{member.rules && <p>Reglas: {member.rules}</p>}</div>{!detail.room.closed_at && <div className="machine-member-actions"><button type="button" className="btn small ghost" onClick={() => removeMember(member)}>Eliminar de la sala</button>{!member.revoked_at && <><button type="button" className="btn small ghost" onClick={() => { setCredentialCopy(null); action(post(`/api/machine-room/${selected}/revoke`, { id: member.id })); }}>Revocar acceso</button><button type="button" className="btn small" disabled={!!copyingMemberId} onClick={() => { void copyCredentials(member); }}>{copyingMemberId === member.id ? 'Preparando…' : 'Copiar credenciales'}</button></>}</div>}{credentialCopy?.memberId === member.id && <div className="machine-credential-feedback"><p role="status">{credentialCopy.manual ? 'No se pudo copiar. Seleccioná el enlace secreto para copiarlo.' : 'Enlace secreto copiado. Se desactiva cuando el participante se conecta, o a los 7 días sin usarse; podés generar otro.'}</p>{credentialCopy.manual && <input className="input" aria-label={`Enlace privado de ${member.name}`} readOnly value={credentialCopy.url} onFocus={(event) => event.currentTarget.select()} />}</div>}</article>;
            })}</div>
            {!detail.room.closed_at && <form className="machine-add" onSubmit={(e) => { e.preventDefault(); if (creating) return; const memberName = name.trim(); const memberRole = role.trim(); const roomId = selected; setCreating(true); void post<{ id: string }>(`/api/machine-room/${roomId}/members`, { name: memberName, role: memberRole }).then(() => { if (selectedRef.current !== roomId) return; setCredentialCopy(null); setName(''); setRole(''); load(roomId); }).catch((err: unknown) => setError(roomError('No se pudo crear el acceso', err))).finally(() => setCreating(false)); }}><div className="machine-add-fields"><label className="visually-hidden" htmlFor="machine-name">Nombre de máquina o sesión</label><input id="machine-name" className="input" placeholder="Nombre de máquina o sesión" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /><label className="visually-hidden" htmlFor="machine-role">Rol de trabajo (opcional)</label><input id="machine-role" className="input" placeholder="Rol de trabajo (opcional)" value={role} onChange={(e) => setRole(e.target.value)} maxLength={500} aria-describedby="machine-role-help" /><small id="machine-role-help" className="machine-muted">Orienta el trabajo; no cambia permisos.</small></div><button className="btn" disabled={creating}>{creating ? 'Creando…' : 'Crear acceso'}</button></form>}

          </section>
          <details className="machine-panel machine-fold"><summary>Reglas generales <span>v{detail.room.rules_version}</span></summary><p>Las máquinas deben confirmarlas al cambiar.</p><textarea className="input" aria-label="Reglas generales" value={rules} onChange={(e) => setRules(e.target.value)} maxLength={16000} disabled={!!detail.room.closed_at} /><button className="btn small" type="button" disabled={!!detail.room.closed_at} onClick={() => action(put(`/api/machine-room/${selected}/rules`, { rules }))}>Guardar reglas</button></details>
          <details className="machine-panel machine-fold"><summary>Contexto temporal <span>v{version}</span></summary><p>Estado vigente: decisiones y quién sigue. Las sesiones nuevas lo leen antes que el historial. Se elimina al cerrar la sala.</p><textarea className="input" aria-label="Contexto temporal" value={context} onChange={(e) => setContext(e.target.value)} maxLength={32000} disabled={!!detail.room.closed_at} /><div className="machine-actions"><button className="btn small" type="button" disabled={!!detail.room.closed_at} onClick={() => { void put(`/api/machine-room/${selected}/context`, { context, version }).then(() => { setVersion((v) => v + 1); load(selected); }).catch((e: unknown) => setError(roomError('No se pudo completar la acción', e))); }}>Guardar contexto</button><button className="btn small ghost" type="button" onClick={() => { setContext(detail.room.context); setVersion(detail.room.context_version); }}>Cargar versión actual</button></div></details>
          <details className="machine-panel machine-fold"><summary>Actividad reciente</summary><p>Últimos eventos de la sala, sin contenido de mensajes.</p>{(detail.events ?? []).length ? <ol className="machine-events">{detail.events!.map((entry, index) => <li key={index}>{eventLabel[entry.kind] ?? 'Evento'}{entry.member_id ? ` · ${label(entry.member_id)}` : ''} <time>{new Date(entry.created_at).toLocaleString()}</time></li>)}</ol> : <p>Sin actividad registrada.</p>}</details>
          <details className="machine-panel machine-fold" aria-labelledby="machine-guide"><summary id="machine-guide">Cómo conectar máquinas</summary><ol><li>Abre o crea una sala y escribe las reglas generales que deben leer las máquinas.</li><li>En «Máquinas», crea un acceso con un nombre que identifique la máquina y la sesión. Repite los pasos siguientes para cada participante.</li><li>En la tarjeta del participante, pulsa «Copiar credenciales» y pega el enlace completo en su sesión. El índice explica qué recursos consultar; la guía de acceso requiere la clave del fragmento del enlace. Compártelo solo con esa sesión.</li><li>El agente instalará el cliente, se dará de alta con <code>join</code>, leerá las reglas y activará la escucha. Comprueba aquí el último latido y el mensaje. Si falla, revisa que la máquina alcance el origen de Jarvis.</li><li>Usa el chat para hablar con una máquina o con todas; el contexto temporal se borra al cerrar la sala.</li></ol><p>Cada enlace es secreto y se desactiva cuando el participante se conecta, o a los 7 días sin usarse. Al copiar de nuevo se genera otro y se invalida el anterior pendiente. Al revocar o eliminar el participante, dejan de funcionar sus credenciales.</p></details>
        </aside>
      </div>
    </>}

  </div>;
}
