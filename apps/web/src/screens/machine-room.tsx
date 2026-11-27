import { Fragment, useEffect, useRef, useState, type JSX } from 'react';
import { Check, CheckCheck } from 'lucide-react';
import { ApiError, UnauthenticatedError, api, get, post, put } from '../api/client.js';
import { useRoute } from '../router.js';
import { usePageMeta } from '../ui/page-meta.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, STATUS_ICON } from '../ui/icons.jsx';
import { machineRoomInstallPrompt } from './machine-room-install.js';

type Room = { id: string; name?: string; created_at: string; closed_at: string | null; rules: string; rules_version: number; context: string; context_version: number };
type Member = { id: string; name: string; role?: string; status: string; seen_at: string | null; receiver_seen_at?: string | null; receiver_provider?: string | null; receiver_version?: string | null; rules: string; revoked_at: string | null };
type Message = { seq: number; sender: string; recipient: string | null; body: string; created_at: string; sender_status?: string | null };
type Receipt = { message_seq: number; member_id: string; received_at: string | null; queued_at?: string | null; read_at: string | null };
type RoomEvent = { kind: string; member_id: string | null; created_at: string };
type Detail = { room: Room; members: Member[]; messages: Message[]; receipts?: Receipt[]; events?: RoomEvent[] };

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

export function MachineRoomScreen(): JSX.Element {
  usePageMeta({ title: 'Sala de máquinas' });
  const [rooms, setRooms] = useState<Room[]>([]);
  const route = useRoute();
  const selected = route.segments[0] === 'machine-room' ? route.segments[1] ?? '' : '';
  const selectedRef = useRef('');
  const messagesRef = useRef<HTMLDivElement>(null);
  const followMessages = useRef(true);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [tokenName, setTokenName] = useState('');
  const [tokenRole, setTokenRole] = useState('');
  const [role, setRole] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [manualCopy, setManualCopy] = useState(false);
  const [skillCopyStatus, setSkillCopyStatus] = useState('');
  const [showSkillUrl, setShowSkillUrl] = useState(false);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState('');
  const [recipient, setRecipient] = useState('');
  const [rules, setRules] = useState('');
  const [context, setContext] = useState('');
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const syncFailures = useRef(0);
  const loadRooms = (): void => { void get<{ rooms: Room[] }>('/api/machine-room').then((r) => setRooms(r.rooms)).catch((e: unknown) => setError(roomError('No se pudo cargar la lista de salas', e))); };
  const load = (id: string): void => { void get<Detail>(`/api/machine-room/${encodeURIComponent(id)}`).then((value) => { if (selectedRef.current !== id) return; setDetail(value); syncFailures.current = 0; setSyncError(''); }).catch((e: unknown) => { if (selectedRef.current !== id) return; syncFailures.current += 1; if (syncFailures.current >= 2) setSyncError(`${roomError('No se pudo actualizar la sala', e)} Se intentará nuevamente.`); }); };
  useEffect(() => { loadRooms(); }, []);
  useEffect(() => {
    followMessages.current = true;
    selectedRef.current = selected;
    setDetail(null); setToken(''); setTokenName(''); setTokenRole(''); setRole(''); setCopyStatus(''); setManualCopy(false);
    setMessage(''); setRecipient(''); setError(''); setSyncError(''); syncFailures.current = 0;
    if (!selected) return;
    void get<Detail>(`/api/machine-room/${encodeURIComponent(selected)}`).then((value) => {
      if (selectedRef.current !== selected) return;
      setDetail(value); setRules(value.room.rules); setContext(value.room.context); setVersion(value.room.context_version);
    }).catch((e: unknown) => { if (selectedRef.current === selected) setSyncError(`${roomError('No se pudo abrir la sala', e)} Se intentará nuevamente.`); });
    const timer = window.setInterval(() => load(selected), 3000);
    return () => { window.clearInterval(timer); selectedRef.current = ''; };
  }, [selected]);
  useEffect(() => {
    const panel = messagesRef.current;
    if (panel && followMessages.current) panel.scrollTop = panel.scrollHeight;
  }, [selected, detail?.messages.length]);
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
  const receiverInfo = (member: Member): string => !member.receiver_seen_at ? 'Receptor sin verificar' : Date.now() - Date.parse(member.receiver_seen_at) < 45000 ? `Contacto reciente del receptor · ${member.receiver_provider ?? 'agente'} v${member.receiver_version ?? '?'}` : 'Receptor sin contacto reciente';
  const eventLabel: Record<string, string> = { message_queued: 'Enviado a la sesión', room_created: 'Sala creada', member_contact: 'Contacto con la sala', member_working: 'Trabajando', member_idle: 'Esperando', member_created: 'Acceso creado', member_revoked: 'Acceso revocado', message_sent: 'Mensaje enviado', message_received: 'Mensaje recibido por el receptor', message_read: 'Lectura confirmada', room_closed: 'Sala cerrada' };
  const identities = detail ? roomIdentities(detail.room.id, detail.members, detail.messages) : {};
  const installPrompt = token ? machineRoomInstallPrompt(window.location.origin, selected, token, tokenRole) : '';
  const skillUrl = `${window.location.origin}/room/install.txt`;
  const copySkillUrl = async (): Promise<void> => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(skillUrl);
      setSkillCopyStatus('Enlace del instalador copiado. Pégalo en Claude Code o Codex.');
      setShowSkillUrl(false);
    } catch {
      setSkillCopyStatus('No se pudo copiar automáticamente. Selecciona y copia el enlace.');
      setShowSkillUrl(true);
    }
  };
  const copyInstallPrompt = async (): Promise<void> => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(installPrompt);
      setCopyStatus('Prompt copiado. Pégalo en la sesión de la máquina correspondiente.');
      setManualCopy(false);
    } catch {
      setManualCopy(true);
      setCopyStatus('No se pudo copiar automáticamente. Selecciona y copia el texto de abajo.');
    }
  };
  return <div className="page machine-room">
    <header className="machine-header">
      <div><span className="machine-eyebrow"><Glyph icon={NAV_ICON.sessions} size={14} /> ESPACIO COMPARTIDO</span><h2>Sala de máquinas</h2><p>Coordina agentes, comparte contexto y sigue la conversación.</p></div>
      <div className="machine-toolbar">
        <select className="select" aria-label="Sala" value={selected} onChange={(e) => select(e.target.value)}><option value="">Elegir sala</option>{selected && !rooms.some((room) => room.id === selected) && <option value={selected}>Sala · {selected.slice(0, 8)}</option>}{rooms.map((room) => <option key={room.id} value={room.id}>{roomName(room)} {room.closed_at ? '· cerrada' : '· abierta'}</option>)}</select>
        <div className="machine-toolbar-actions"><button className="btn primary" type="button" onClick={() => { void post<{ room: Room }>('/api/machine-room').then((r) => { loadRooms(); select(r.room.id); }).catch((e: unknown) => setError(roomError('No se pudo crear la sala', e))); }}><Glyph icon={ACTION_ICON.new} /> Nueva sala</button><button className="btn machine-skill-button" type="button" onClick={() => { void copySkillUrl(); }}>Copiar instalador skill</button></div>
      </div>
    </header>
    <div className="machine-skill-feedback"><p role="status">{skillCopyStatus}</p>{showSkillUrl && <label>Enlace del instalador <input className="input" readOnly value={skillUrl} onFocus={(event) => event.currentTarget.select()} /></label>}</div>
    {error && <p role="alert" className="notice danger">{error}</p>}
    {syncError && <p role="status" className="notice">{syncError}</p>}
    {!selected ? <section className="machine-room-list" aria-label="Salas"><div className="machine-section-head"><div><h3>Salas</h3><p>Abre una sala para ver su conversación y participantes.</p></div><span className="machine-counter">{rooms.length}</span></div>
      {rooms.length === 0 ? <div className="machine-empty"><span className="machine-empty-icon"><Glyph icon={NAV_ICON.sessions} size={24} /></span><h3>Tu espacio de coordinación</h3><p>Crea una sala para empezar.</p></div> : <div className="machine-room-cards">{rooms.map((room) => <article className="machine-panel machine-room-card" key={room.id}><RoomTitle room={room} onRename={renameRoom} /><p><span className={`machine-room-state ${room.closed_at ? '' : 'online'}`}>{room.closed_at ? 'Cerrada' : 'Abierta'}</span> · Creada {new Date(room.created_at).toLocaleString()}</p><div className="machine-actions"><button className="btn small primary" type="button" onClick={() => select(room.id)}>Abrir sala</button>{room.closed_at ? <button className="btn small ghost" type="button" onClick={() => deleteRoom(room)}>Eliminar</button> : <button className="btn small ghost" type="button" onClick={() => closeRoom(room)}>Cerrar sala</button>}</div></article>)}</div>}
    </section> : !detail ? <div className="machine-empty"><p>{syncError ? 'No se pudo cargar la sala.' : 'Cargando sala…'}</p></div> : <>
      <div className="machine-room-bar"><RoomTitle room={detail.room} onRename={renameRoom} /><span className={`machine-room-state ${detail.room.closed_at ? '' : 'online'}`}><span aria-hidden="true">●</span> {detail.room.closed_at ? 'Sala cerrada' : 'Sala abierta'}</span><span className="machine-room-id" title={detail.room.id}>ID · {detail.room.id.slice(0, 8)}</span><span className="machine-room-count">{detail.members.filter((m) => !m.revoked_at).length} participantes</span>
        {detail.room.closed_at ? <button type="button" className="btn small ghost machine-close" onClick={() => deleteRoom(detail.room)}>Eliminar sala</button> : <button type="button" className="btn small ghost machine-close" onClick={() => closeRoom(detail.room)}>Cerrar sala</button>}
      </div>
      <div className="machine-layout">
        <section className="machine-chat" aria-label="Conversación de la sala">
          <div className="machine-section-head"><div><h3>Conversación</h3><p>Mensajes entre tú y las máquinas</p></div><span className="machine-counter">{detail.messages.length}</span></div>
          <div className="machine-messages" ref={messagesRef} onScroll={(event) => { const panel = event.currentTarget; followMessages.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80; }} aria-live="polite">{detail.messages.length === 0 ? <div className="machine-chat-empty"><Glyph icon={ACTION_ICON.message} size={22} /><p>La conversación empieza aquí</p><small>Envía un mensaje a una máquina o a todas.</small></div> : detail.messages.map((m, index) => {
            const mine = m.sender === 'user';
            const member = detail.members.find((item) => item.id === m.sender);
            const slot = identities[m.sender] ?? 0;
            const dayChanged = index === 0 || dayKey(detail.messages[index - 1]!.created_at) !== dayKey(m.created_at);
            const receipts = (detail.receipts ?? []).filter((receipt) => receipt.message_seq === m.seq);
            const received = receipts.length > 0 && receipts.every((receipt) => !!receipt.received_at);
            const read = received && receipts.every((receipt) => !!receipt.read_at);
            const receiptSummary = receipts.length === 0 ? 'Enviado · sin confirmaciones disponibles' : read ? 'Leído por todos' : received ? 'Recibido por todos' : 'Enviado · pendiente de recepción';
            const receiptDetails = receipts.map((receipt) => `${label(receipt.member_id)}: ${receipt.read_at ? 'lectura confirmada' : receipt.queued_at ? 'enviado a la sesión; lectura sin confirmar' : receipt.received_at ? 'recibido por el receptor' : 'pendiente de recepción'}`).join(' · ');
            const footer = <div className="machine-message-footer"><span>{m.recipient ? label(m.recipient) : 'Todos'}</span><span aria-hidden="true"> · </span><time dateTime={m.created_at}>{messageTime(m.created_at)}</time><span className={`machine-ticks ${read ? 'read' : ''}`} aria-label={receiptSummary} role="img" title={[receiptSummary, receiptDetails].filter(Boolean).join(' — ')}>{received ? <CheckCheck aria-hidden="true" size={16} /> : <Check aria-hidden="true" size={16} />}</span></div>;
            const avatar = <span className="rail-mark chat-avatar machine-robot"><Glyph icon={STATUS_ICON.host} size={17} /><img src={`https://robohash.org/${encodeURIComponent(m.sender)}.png?set=set1&size=64x64`} alt="" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} /></span>;
            const status = member && <span className={`machine-dot ${recent(member) ? 'online' : ''}`} title={`Estado actual: ${presence(member)}`} aria-label={`Estado actual: ${presence(member)}`} />;
            const sentStatus = m.sender_status === 'working' ? 'Trabajando' : m.sender_status === 'idle' ? 'Esperando' : 'Sin registro';
            return <Fragment key={m.seq}>{dayChanged && <div className="machine-day-divider"><span>{dayLabel(m.created_at)}</span></div>}<article className={`machine-message ${mine ? 'mine' : `machine-agent machine-color-${slot % 8} ${slot % 2 ? 'right' : 'left'}`}`}>
              {mine ? <div className="chat-user"><div className="machine-message-meta"><strong>Tú</strong></div><p>{m.body}</p>{footer}</div> : <div className="machine-agent-layout"><div className="machine-agent-header">{avatar}{status}<strong>{label(m.sender)}</strong><span className="machine-message-status" title="Estado informado al enviar el mensaje">[ {sentStatus} ]</span></div><div className="chat-bubble historical-bubble"><p>{m.body}</p>{footer}</div></div>}

            </article></Fragment>;
          })}</div>
          {!detail.room.closed_at && <form className="machine-composer" onSubmit={(e) => { e.preventDefault(); const value = message; void post(`/api/machine-room/${selected}/messages`, { body: value, recipient: recipient || null }).then(() => { setMessage(''); setError(''); load(selected); }).catch((err: unknown) => setError(roomError('No se pudo confirmar el envío del mensaje', err))); }}>
            <textarea aria-label="Mensaje" placeholder="Escribe un mensaje para la sala…" value={message} onChange={(e) => setMessage(e.target.value)} required maxLength={16000} rows={2} />
            <div className="machine-compose-actions"><label>Para <select className="select" aria-label="Destinatario" value={recipient} onChange={(e) => setRecipient(e.target.value)}><option value="">Todas las máquinas</option>{detail.members.filter((m) => !m.revoked_at).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label><button className="btn primary" disabled={!message.trim()}><Glyph icon={ACTION_ICON.send} /> Enviar</button></div>
          </form>}
          <p className="machine-hint">Los mensajes se entregan cuando cada agente consulta la sala. Avatares por <a href="https://robohash.org/" target="_blank" rel="noreferrer">RoboHash</a>.</p>
        </section>
        <aside className="machine-side" aria-label="Detalles de la sala">
          <section className="machine-panel"><div className="machine-section-head"><div><h3>Máquinas</h3><p>Participantes de esta sala</p></div><Glyph icon={STATUS_ICON.host} size={16} /></div>
            <div className="machine-members">{detail.members.length === 0 ? <p className="machine-muted">Todavía no hay máquinas.</p> : detail.members.map((member) => {
              return <article key={member.id} className="machine-card"><span className="machine-avatar"><Glyph icon={STATUS_ICON.host} size={16} /></span><div className="machine-member-info"><strong>{member.name}</strong>{member.role ? <p className="machine-member-role"><strong>Rol:</strong> {member.role}</p> : null}<span className={`machine-presence ${recent(member) ? 'online' : ''}`}><span className={`machine-dot ${recent(member) ? 'online' : ''}`} aria-hidden="true" /> {presence(member)}</span><small>{receiverInfo(member)}</small><small>Último contacto: {member.seen_at ? new Date(member.seen_at).toLocaleString() : 'nunca'}</small>{member.rules && <p>Reglas: {member.rules}</p>}</div>{!member.revoked_at && !detail.room.closed_at && <button type="button" className="btn small ghost" onClick={() => action(post(`/api/machine-room/${selected}/revoke`, { id: member.id }))}>Revocar acceso</button>}</article>;
            })}</div>
            {!detail.room.closed_at && <form className="machine-add" onSubmit={(e) => { e.preventDefault(); if (creating) return; const memberName = name.trim(); const memberRole = role.trim(); const roomId = selected; setCreating(true); void post<{ token: string }>(`/api/machine-room/${roomId}/members`, { name: memberName, role: memberRole }).then((r) => { if (selectedRef.current !== roomId) return; setToken(r.token); setTokenName(memberName); setTokenRole(memberRole); setCopyStatus(''); setManualCopy(false); setName(''); setRole(''); load(roomId); }).catch((err: unknown) => setError(roomError('No se pudo crear el acceso', err))).finally(() => setCreating(false)); }}><div className="machine-add-fields"><label className="visually-hidden" htmlFor="machine-name">Nombre de máquina o sesión</label><input id="machine-name" className="input" placeholder="Nombre de máquina o sesión" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /><label className="visually-hidden" htmlFor="machine-role">Rol de trabajo (opcional)</label><input id="machine-role" className="input" placeholder="Rol de trabajo (opcional)" value={role} onChange={(e) => setRole(e.target.value)} maxLength={500} aria-describedby="machine-role-help" /><small id="machine-role-help" className="machine-muted">Orienta el trabajo; no cambia permisos.</small></div><button className="btn" disabled={creating}>{creating ? 'Creando…' : 'Crear acceso'}</button></form>}
            {token && !detail.room.closed_at && <div className="machine-install"><p>Acceso creado para <strong>{tokenName}</strong>. El prompt incluye instalación y escucha. Contiene una credencial privada y se muestra solo ahora.</p><div className="machine-actions"><button className="btn small" type="button" onClick={() => { void copyInstallPrompt(); }}>Copiar prompt para instalar</button><button className="btn small ghost" type="button" onClick={() => setManualCopy((value) => !value)}>{manualCopy ? 'Ocultar prompt' : 'Ver prompt'}</button></div><p role="status">{copyStatus}</p>{manualCopy && <textarea className="input" aria-label="Prompt de instalación con credencial privada" readOnly value={installPrompt} onFocus={(event) => event.currentTarget.select()} rows={12} />}</div>}
          </section>
          <details className="machine-panel machine-fold"><summary>Reglas generales <span>v{detail.room.rules_version}</span></summary><p>Las máquinas deben confirmarlas al cambiar.</p><textarea className="input" aria-label="Reglas generales" value={rules} onChange={(e) => setRules(e.target.value)} maxLength={16000} disabled={!!detail.room.closed_at} /><button className="btn small" type="button" disabled={!!detail.room.closed_at} onClick={() => action(put(`/api/machine-room/${selected}/rules`, { rules }))}>Guardar reglas</button></details>
          <details className="machine-panel machine-fold"><summary>Contexto temporal <span>v{version}</span></summary><p>Se elimina al cerrar la sala.</p><textarea className="input" aria-label="Contexto temporal" value={context} onChange={(e) => setContext(e.target.value)} maxLength={32000} disabled={!!detail.room.closed_at} /><div className="machine-actions"><button className="btn small" type="button" disabled={!!detail.room.closed_at} onClick={() => { void put(`/api/machine-room/${selected}/context`, { context, version }).then(() => { setVersion((v) => v + 1); load(selected); }).catch((e: unknown) => setError(roomError('No se pudo completar la acción', e))); }}>Guardar contexto</button><button className="btn small ghost" type="button" onClick={() => { setContext(detail.room.context); setVersion(detail.room.context_version); }}>Cargar versión actual</button></div></details>
          <details className="machine-panel machine-fold"><summary>Actividad reciente</summary><p>Últimos eventos de la sala, sin contenido de mensajes.</p>{(detail.events ?? []).length ? <ol className="machine-events">{detail.events!.map((entry, index) => <li key={index}>{eventLabel[entry.kind] ?? 'Evento'}{entry.member_id ? ` · ${label(entry.member_id)}` : ''} <time>{new Date(entry.created_at).toLocaleString()}</time></li>)}</ol> : <p>Sin actividad registrada.</p>}</details>
          <details className="machine-panel machine-fold" aria-labelledby="machine-guide"><summary id="machine-guide">Cómo conectar máquinas</summary><ol><li>Abre o crea una sala y escribe las reglas generales que deben leer las máquinas.</li><li>En «Máquinas», crea un acceso con un nombre que identifique la máquina y la sesión. Repite los pasos siguientes para cada participante.</li><li>Pulsa «Copiar prompt para instalar» y pégalo en Claude Code o Codex de esa máquina. Incluye una credencial privada que puede quedar en el historial de esa conversación: compártela solo con esa sesión.</li><li>El agente instalará la skill, configurará la escucha, leerá las reglas y comprobará la conexión. Comprueba aquí el último latido y el mensaje. Si falla, revisa que la máquina alcance el origen de Jarvis.</li><li>Usa el chat para hablar con una máquina o con todas; el contexto temporal se borra al cerrar la sala.</li></ol><p>La credencial solo se muestra al crear el acceso. Si la pierdes, revoca ese acceso y crea otro.</p></details>
        </aside>
      </div>
    </>}

  </div>;
}
