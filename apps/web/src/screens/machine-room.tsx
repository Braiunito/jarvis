import { Fragment, useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import { Bell, Check, CheckCheck, Info } from 'lucide-react';
import { ApiError, UnauthenticatedError, api, get, post, put } from '../api/client.js';
import { useRoute } from '../router.js';
import { isSubmitKey } from '../ui/submit-key.js';
import { usePageMeta } from '../ui/page-meta.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, STATUS_ICON } from '../ui/icons.jsx';
import { readRoomCursor, useRoomFollow } from '../ui/room-follow.js';
import type { Detail, Member, Message, Room } from '../ui/room/types.js';
import { FAST_MS, useRoomLive } from '../ui/room/use-room-live.js';
import { GroupHeader, roomBadges, roomName, useRoomList } from '../ui/room/room-list.js';
import { DocHistory, SharedDoc } from '../ui/room/shared-doc.js';
import { Agreements, Tasks } from '../ui/room/agreements.js';
import { ParticipantDetails, deliveryOf } from '../ui/room/participant-details.js';
import { InfoButton, Modal } from '../ui/room/modal.js';
import { useSeenSections, type Section } from '../ui/room/use-seen.js';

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
  const ids = [...members.map((member) => member.id), ...messages.map((message) => message.sender)].filter((id) => id !== 'user' && id !== 'system');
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
const ago = (date: string | null | undefined): string => {
  if (!date) return 'sin actividad';
  const seconds = Math.max(0, Math.round((Date.now() - Date.parse(date)) / 1000));
  if (seconds < 60) return 'hace instantes';
  if (seconds < 3600) return `hace ${Math.round(seconds / 60)} min`;
  if (seconds < 86400) return `hace ${Math.round(seconds / 3600)} h`;
  return new Date(date).toLocaleDateString();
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

const newOperation = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `op-${Date.now()}-${Math.random().toString(36).slice(2)}`);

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

/** El texto de un mensaje con las menciones por identidad (`@Nombre`, o `@Nombre#abcd` si hay dos iguales) resaltadas. */
function MessageBody({ text, members }: { text: string; members: Member[] }): JSX.Element {
  const active = members.filter((m) => !m.removed_at);
  const names = active.map((m) => ({ id: m.id, token: active.filter((o) => o.name === m.name).length > 1 ? `@${m.name}#${m.id.slice(0, 4)}` : `@${m.name}` }));
  if (names.length === 0 || !text.includes('@')) return <p>{text}</p>;
  const escaped = names.map((n) => n.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).sort((a, b) => b.length - a.length);
  const parts = text.split(new RegExp(`(${escaped.join('|')})(?![\\w#])`, 'g'));
  return <p>{parts.map((part, index) => { const hit = names.find((n) => n.token === part); return hit ? <mark key={index} className="machine-mention" data-member-id={hit.id} title="Mención por identidad">{part}</mark> : <Fragment key={index}>{part}</Fragment>; })}</p>;
}

const LIVE_TEXT: Record<string, string> = { live: 'En vivo', connecting: 'Reconectando…', polling: `Sin flujo en vivo · se consulta cada ${FAST_MS / 1000} s` };

export function MachineRoomScreen(): JSX.Element {
  usePageMeta({ title: 'Sala de máquinas' });
  const [query, setQuery] = useState('');
  const { list, error: listError, reload: loadRooms, remove: removeRoom, moreClosed, loadingMore } = useRoomList(query);
  const rooms = [...list.open, ...list.closed];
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
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [widen, setWiden] = useState(false);
  const [important, setImportant] = useState(false);
  const [reason, setReason] = useState('');
  const [onlyImportant, setOnlyImportant] = useState(false);
  const operation = useRef(newOperation());
  const [olderAvailable, setOlderAvailable] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const anchor = useRef<number | null>(null);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [panel, setPanel] = useState<'chat' | 'people'>('chat');
  const [shared, setShared] = useState<Section | 'activity' | null>(null);
  const [memberInfo, setMemberInfo] = useState<string | null>(null);
  const [sideHidden, setSideHidden] = useState(false);
  const [error, setError] = useState('');
  const [syncError, setSyncError] = useState('');
  const syncFailures = useRef(0);
  const latestLoadedSeq = useRef(0);
  const refreshInFlight = useRef(false);
  const ready = useRef(false);
  const retry = useRef<() => void>(() => undefined);
  const [lastRefresh, setLastRefresh] = useState(Date.now());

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
        syncFailures.current = 0; setSyncError(''); setLastRefresh(Date.now());
      } catch (e) {
        if (selectedRef.current !== id) return;
        syncFailures.current += 1;
        if (syncFailures.current >= 2) setSyncError(`${roomError('No se pudo actualizar la sala', e)} Se intentará nuevamente.`);
      } finally {
        if (selectedRef.current === id) { refreshInFlight.current = false; if (bridging) setHistoryReady(true); }
      }
    })();
  };

  // En vivo: el flujo avisa y se vuelve a leer; sin flujo, o como red de seguridad, se sondea.
  const { state: live, pollMs } = useRoomLive(selected ? `/api/machine-room/${encodeURIComponent(selected)}/stream` : null, () => { if (selectedRef.current && ready.current) load(selectedRef.current); }, () => undefined);

  useEffect(() => {
    setFullScreen(false);
    selectedRef.current = selected;
    setDetail(null); setHistoryReady(false); setCredentialCopy(null); setRole(''); setReplyTo(null); setWiden(false); setImportant(false); setReason(''); setOnlyImportant(false); setOlderAvailable(false); setPanel('chat'); setShared(null); setMemberInfo(null);
    setMessage(''); setRecipient(''); setError(''); setSyncError(''); syncFailures.current = 0; latestLoadedSeq.current = 0; refreshInFlight.current = false; ready.current = false;
    operation.current = newOperation();
    if (!selected) return undefined;
    let cancelled = false;
    let busy = false;
    const initialize = async (): Promise<void> => {
      if (busy) return;
      busy = true;
      try {
        // Un enlace a un mensaje (desde una alerta) abre la ventana que lo contiene, aunque esté fuera de los últimos 200.
        const target = new URLSearchParams(window.location.search).get('message');
        const around = target && /^\d+$/.test(target) ? `?around=${target}` : '';
        let page = await get<Detail>(`/api/machine-room/${encodeURIComponent(selected)}${around}`);
        if (cancelled || selectedRef.current !== selected) return;
        const initial = page;
        const newestSeq = initial.messages.at(-1)?.seq ?? 0;
        setDetail((previous) => mergeRoomDetail(previous, initial));
        setOlderAvailable(Boolean(initial.has_older));
        const cursor = readRoomCursor(selected);
        while (!cancelled && !around && cursor !== null && page.has_older && page.messages.length > 0 && page.messages[0]!.seq > cursor) {
          const before = page.messages[0]!.seq;
          page = await get<Detail>(`/api/machine-room/${encodeURIComponent(selected)}?before=${before}`);
          if (cancelled || selectedRef.current !== selected) return;
          if (page.messages.some((message) => message.seq >= before)) throw new Error('La página de historial no avanzó.');
          const loadedPage = page;
          setDetail((previous) => mergeRoomDetail(previous, loadedPage));
          setOlderAvailable(Boolean(loadedPage.has_older));
        }
        if (!cancelled) {
          latestLoadedSeq.current = newestSeq; ready.current = true; setHistoryReady(true); setSyncError(''); syncFailures.current = 0; setLastRefresh(Date.now());
          if (around) setHighlight(Number(target));
        }
      } catch (e) {
        if (!cancelled && selectedRef.current === selected) setSyncError(`${roomError('No se pudo cargar el historial de la sala', e)} Se intentará nuevamente.`);
      } finally { busy = false; }
    };
    retry.current = () => { if (ready.current) load(selected); else void initialize(); };
    void initialize();
    return () => { cancelled = true; selectedRef.current = ''; };
  }, [selected]);
  useEffect(() => {
    if (!selected) return undefined;
    const timer = window.setInterval(() => retry.current(), pollMs);
    return () => window.clearInterval(timer);
  }, [selected, pollMs]);
  useEffect(() => {
    if (!fullScreen) return;
    const onKey = (event: KeyboardEvent): void => { if (event.key === 'Escape') setFullScreen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [fullScreen]);

  // Al cargar mensajes anteriores la posición no se mueve: se conserva la distancia al final.
  useLayoutEffect(() => {
    const panelElement = messagesRef.current;
    if (anchor.current !== null && panelElement) { panelElement.scrollTop = panelElement.scrollHeight - anchor.current; anchor.current = null; }
  }, [detail?.messages[0]?.seq, messagesRef]);
  useEffect(() => {
    if (highlight === null) return undefined;
    const element = messagesRef.current?.querySelector<HTMLElement>(`[data-room-seq="${highlight}"]`);
    element?.scrollIntoView?.({ block: 'center' });
    const timer = window.setTimeout(() => setHighlight(null), 3000);
    return () => window.clearTimeout(timer);
  }, [highlight, detail?.messages.length, messagesRef]);

  const select = (id: string): void => {
    if (id !== selected) route.navigate(id ? `/machine-room/${encodeURIComponent(id)}` : '/machine-room');
  };
  const renameRoom = async (id: string, newName: string): Promise<boolean> => {
    setError('');
    try {
      const result = await put<{ room: Room }>(`/api/machine-room/${encodeURIComponent(id)}/name`, { name: newName });
      loadRooms();
      setDetail((previous) => previous?.room.id === id ? { ...previous, room: { ...previous.room, ...result.room } } : previous);
      return true;
    } catch (e) { setError(roomError('No se pudo renombrar la sala', e)); return false; }
  };
  const closeRoom = (room: Room): void => {
    if (!window.confirm(`¿Cerrar ${roomName(room)}? Se desconectarán sus participantes y se eliminará el contexto temporal y todo lo derivado de él.`)) return;
    setError(''); void post(`/api/machine-room/${encodeURIComponent(room.id)}/close`).then(() => { loadRooms(); if (selectedRef.current === room.id) load(room.id); }).catch((e: unknown) => setError(roomError('No se pudo cerrar la sala', e)));
  };
  const deleteRoom = (room: Room): void => {
    if (!window.confirm(`¿Eliminar ${roomName(room)}? Se borrarán sus mensajes y accesos de forma permanente.`)) return;
    setError(''); void api(`/api/machine-room/${encodeURIComponent(room.id)}`, { method: 'DELETE' }).then(() => {
      removeRoom(room.id);
      if (selectedRef.current === room.id) select('');
    }).catch((e: unknown) => setError(roomError('No se pudo eliminar la sala', e)));
  };
  const action = (operationPromise: Promise<unknown>): void => {
    setError(''); void operationPromise.then(() => { load(selected); loadRooms(); }).catch((e: unknown) => setError(roomError('No se pudo completar la acción', e)));
  };
  const label = (id: string): string => id === 'user' ? 'Tú' : id === 'system' ? 'Sala' : detail?.members.find((member) => member.id === id)?.name ?? id;
  const presence = (member: Member): string => member.revoked_at ? 'Acceso revocado' : !member.seen_at ? 'Sin conectar' : Date.now() - Date.parse(member.seen_at) < 45000 ? (member.status === 'working' ? 'Activo · Trabajando' : member.status === 'idle' ? 'Activo · Esperando' : 'Activo') : 'Sin contacto';
  const recent = (member: Member): boolean => !member.revoked_at && !!member.seen_at && Date.now() - Date.parse(member.seen_at) < 45000;
  const receiverInfo = (member: Member): string => !member.receiver_seen_at ? 'Receptor sin verificar' : Date.now() - Date.parse(member.receiver_seen_at) < 45000 ? `Contacto reciente del receptor · ${member.receiver_provider ?? 'agente'} v${member.receiver_version ?? '?'}${member.receiver_host ? ` en ${member.receiver_host}` : ''}` : `Receptor sin contacto reciente${member.receiver_host ? ` · último en ${member.receiver_host}` : ''}`;
  const eventLabel: Record<string, string> = { resource_link_created: 'Enlace de acceso creado', resource_link_used: 'Participante conectado mediante enlace', member_removed: 'Participante eliminado', message_queued: 'Enviado a la sesión', receiver_host_changed: 'Receptor en otra máquina', room_created: 'Sala creada', member_contact: 'Contacto con la sala', member_working: 'Trabajando', member_idle: 'Esperando', member_created: 'Acceso creado', member_revoked: 'Acceso revocado', message_sent: 'Mensaje enviado', message_received: 'Mensaje recibido por el receptor', message_read: 'Lectura confirmada', room_closed: 'Sala cerrada', role_changed: 'Rol modificado', role_confirmed: 'Rol confirmado', rules_changed: 'Reglas modificadas', context_changed: 'Contexto modificado', proposal_created: 'Propuesta creada', proposal_approved: 'Propuesta aprobada', proposal_objected: 'Propuesta objetada', proposal_applied: 'Acuerdo aplicado', task_created: 'Tarea creada', receiver_down: 'Receptor caído', receiver_back: 'Receptor de vuelta', credentials_rotated: 'Credenciales rotadas' };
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
  const rotateMember = (member: Member): void => {
    if (!window.confirm(`¿Rotar las credenciales de ${member.name}? Las actuales dejan de valer y se cortan sus conexiones; conserva identidad e historial.`)) return;
    setError(''); const roomId = selected;
    void post<{ path: string }>(`/api/machine-room/${encodeURIComponent(roomId)}/members/${encodeURIComponent(member.id)}/rotate`).then((result) => {
      if (selectedRef.current !== roomId) return;
      setCredentialCopy({ memberId: member.id, url: `${window.location.origin}${result.path}`, manual: true }); setMemberInfo(member.id); load(roomId);
    }).catch((e: unknown) => setError(roomError('No se pudo rotar la credencial', e)));
  };
  const saveRole = async (memberId: string, data: { name: string; responsibility: string; limits: string; handoff: boolean }): Promise<void> => {
    try { await put(`/api/machine-room/${encodeURIComponent(selected)}/members/${encodeURIComponent(memberId)}/role`, data); load(selected); }
    catch (e) { throw new Error(roomError('No se pudo guardar el rol', e)); }
  };

  const loadOlder = (): void => {
    const first = detail?.messages[0]?.seq;
    if (!first || loadingOlder) return;
    const id = selected;
    setLoadingOlder(true);
    void get<Detail>(`/api/machine-room/${encodeURIComponent(id)}?before=${first}`).then((page) => {
      if (selectedRef.current !== id) return;
      const element = messagesRef.current;
      anchor.current = element ? element.scrollHeight - element.scrollTop : null;
      setDetail((previous) => (previous ? mergeRoomDetail(previous, page) : previous));
      setOlderAvailable(Boolean(page.has_older));
    }).catch((e: unknown) => setError(roomError('No se pudieron cargar los mensajes anteriores', e))).finally(() => setLoadingOlder(false));
  };
  const jumpTo = (seq: number): void => {
    const element = messagesRef.current?.querySelector<HTMLElement>(`[data-room-seq="${seq}"]`);
    if (element) { element.scrollIntoView?.({ block: 'center' }); setHighlight(seq); return; }
    const id = selected;
    void get<Detail>(`/api/machine-room/${encodeURIComponent(id)}?around=${seq}`).then((page) => {
      if (selectedRef.current !== id) return;
      setDetail((previous) => (previous ? mergeRoomDetail(previous, page) : previous));
      setHighlight(seq);
    }).catch((e: unknown) => setError(roomError('No se pudo abrir el mensaje original', e)));
  };
  // Un enlace a un mensaje (una notificación tocada con la sala ya abierta) salta a él sin recargar.
  const linkedMessage = route.query.get('message');
  const handledLink = useRef('');
  useEffect(() => {
    if (!linkedMessage || !/^\d+$/.test(linkedMessage) || !historyReady || detail?.room.id !== selected) return;
    const key = `${selected}:${linkedMessage}`;
    if (handledLink.current === key) return;
    handledLink.current = key;
    jumpTo(Number(linkedMessage));
  }, [linkedMessage, selected, historyReady, detail?.room.id]);

  /** Aprobar o rechazar lo que pidió una IA: la respuesta le llega como mensaje dirigido. */
  const decide = (m: Message, decision: 'approve' | 'reject'): void => {
    const note = window.prompt(decision === 'approve' ? 'Aprobar. ¿Algún comentario o condición? (opcional)' : '¿Por qué lo rechazas o qué debe hacer en cambio? (opcional)', '');
    if (note === null) return;
    setError('');
    void post(`/api/machine-room/${encodeURIComponent(selected)}/messages/${m.seq}/approval`, { decision, note }).then(() => load(selected))
      .catch((e: unknown) => setError(roomError(decision === 'approve' ? 'No se pudo aprobar' : 'No se pudo rechazar', e)));
  };
  const pendingApprovals = (detail?.messages ?? []).filter((m) => m.approval === 'pending');

  const send = (): void => {
    const value = message;
    // Sin `recipient` la respuesta hereda el alcance del mensaje original; con `op_id`, un reintento no duplica.
    const payload: Record<string, unknown> = { body: value, op_id: operation.current };
    if (recipient) payload['recipient'] = recipient;
    if (replyTo) payload['reply_to'] = replyTo.seq;
    if (widen) payload['audience'] = 'all';
    if (important) { payload['important'] = true; payload['reason'] = reason.trim(); }
    void post(`/api/machine-room/${selected}/messages`, payload).then(() => {
      setMessage(''); setError(''); setReplyTo(null); setWiden(false); setImportant(false); setReason(''); operation.current = newOperation(); load(selected);
    }).catch((err: unknown) => setError(roomError('No se pudo confirmar el envío del mensaje', err)));
  };
  const mention = (member: Member): void => {
    const duplicated = (detail?.members ?? []).filter((m) => m.name === member.name && !m.removed_at).length > 1;
    setMessage((value) => `${value}${value && !value.endsWith(' ') ? ' ' : ''}@${member.name}${duplicated ? `#${member.id.slice(0, 4)}` : ''} `);
  };

  const visibleMessages = detail ? (onlyImportant ? detail.messages.filter((m) => m.important) : detail.messages) : [];
  const members = detail?.members ?? [];
  const activeMembers = members.filter((member) => !member.removed_at);
  const closed = Boolean(detail?.room.closed_at);
  const unseen = useSeenSections(detail?.room.id === selected ? detail : null, shared);
  const openProposals = (detail?.proposals ?? []).filter((p) => p.status === 'open' || p.status === 'in_review').length;
  const openTasks = (detail?.tasks ?? []).filter((t) => t.status !== 'accepted' && t.status !== 'cancelled').length;
  const sharedButton = (id: Section | 'activity', text: string, meta?: string): JSX.Element => {
    const changed = id !== 'activity' && unseen[id];
    return <button type="button" className={`btn small machine-shared-button ${changed ? 'changed' : ''}`} data-section={id} aria-haspopup="dialog" title={changed ? 'Hay cambios sin ver' : undefined} onClick={() => setShared(id)}>
      {text}{meta ? <span className="machine-shared-meta">{meta}</span> : null}{changed ? <span className="machine-notify"><Bell size={12} aria-hidden="true" /><span className="visually-hidden">con cambios sin ver</span></span> : null}
    </button>;
  };
  const liveText = syncError ? 'Desactualizado' : LIVE_TEXT[live] ?? '';

  return <div className="page machine-room" data-live={live}>
    <header className="machine-header">
      <div><span className="machine-eyebrow"><Glyph icon={NAV_ICON.sessions} size={14} /> ESPACIO COMPARTIDO</span><h2>Sala de máquinas</h2><p>Coordina agentes, comparte contexto y sigue la conversación.</p></div>
      <div className="machine-toolbar">
        <select className="select" aria-label="Sala" value={selected} onChange={(e) => select(e.target.value)}><option value="">Elegir sala</option>{selected && !rooms.some((room) => room.id === selected) && <option value={selected}>Sala · {selected.slice(0, 8)}</option>}
          <optgroup label={`Abiertas (${list.openTotal})`}>{list.open.map((room) => <option key={room.id} value={room.id}>{roomName(room)} · abierta</option>)}</optgroup>
          <optgroup label={`Cerradas (${list.closedTotal})`}>{list.closed.map((room) => <option key={room.id} value={room.id}>{roomName(room)} · cerrada</option>)}</optgroup></select>
        <div className="machine-toolbar-actions"><button className="btn primary" type="button" onClick={() => { void post<{ room: Room }>('/api/machine-room').then((r) => { loadRooms(); select(r.room.id); }).catch((e: unknown) => setError(roomError('No se pudo crear la sala', e))); }}><Glyph icon={ACTION_ICON.new} /> Nueva sala</button><a className="btn machine-skill-button" href="/api/machine-room/resources" target="_blank" rel="noopener noreferrer">Instalador skill</a></div>
      </div>
    </header>
    {error && <p role="alert" className="notice danger">{error}</p>}
    {listError && !selected && <p role="alert" className="notice danger">{listError}</p>}
    {syncError && <p role="status" className="notice">{syncError}</p>}
    {!selected ? <section className="machine-room-list" aria-label="Salas">
      <div className="machine-search"><label className="visually-hidden" htmlFor="machine-search">Buscar salas</label><input id="machine-search" type="search" className="input" placeholder="Buscar por nombre, participante o ID" value={query} onChange={(event) => setQuery(event.target.value)} /></div>
      {([['Abiertas', list.open, list.openTotal, false], ['Cerradas', list.closed, list.closedTotal, true]] as const).map(([title, group, total, isClosed]) => <section key={title} className={`machine-group machine-group-${isClosed ? 'closed' : 'open'}`} aria-label={title}>
        <GroupHeader title={title} count={group.length} total={total} />
        {group.length === 0 ? <div className="machine-empty"><p>{query ? 'Ninguna sala coincide con la búsqueda.' : isClosed ? 'No hay salas cerradas.' : 'No hay salas abiertas. Crea una para empezar.'}</p></div> : <div className="machine-room-cards">{group.map((room) => {
          const badges = roomBadges(room);
          return <article className="machine-panel machine-room-card" key={room.id}><RoomTitle room={room} onRename={renameRoom} />
            <p><span className={`machine-room-state ${room.closed_at ? '' : 'online'}`}>{room.closed_at ? 'Cerrada' : 'Abierta'}</span> · Creada {new Date(room.created_at).toLocaleString()}</p>
            <p className="machine-room-meta"><span>Último movimiento {ago(room.activity ?? room.last_activity_at ?? room.created_at)}</span>{room.participants !== undefined && <span> · {room.participants} participantes</span>}{badges.unread && <span className="machine-badge"> Mensajes nuevos</span>}{badges.important && <span className="machine-badge machine-badge-important"> Importante sin ver</span>}{(room.open_proposals ?? 0) > 0 && <span className="machine-badge"> {room.open_proposals} acuerdo(s) abiertos</span>}{(room.pending_approvals ?? 0) > 0 && <span className="machine-badge machine-badge-important"> {room.pending_approvals === 1 ? '1 pedido espera tu OK' : `${room.pending_approvals} pedidos esperan tu OK`}</span>}</p>
            <div className="machine-actions"><button className="btn small primary" type="button" onClick={() => select(room.id)}>Abrir sala</button>{room.closed_at ? <button className="btn small ghost" type="button" onClick={() => deleteRoom(room)}>Eliminar</button> : <button className="btn small ghost" type="button" onClick={() => closeRoom(room)}>Cerrar sala</button>}</div>
          </article>;
        })}</div>}
        {isClosed && group.length < total && <button type="button" className="btn small" disabled={loadingMore} onClick={moreClosed}>{loadingMore ? 'Cargando…' : `Ver más cerradas (${total - group.length})`}</button>}
      </section>)}
    </section> : !detail ? <div className="machine-empty"><p>{syncError ? 'No se pudo cargar la sala.' : 'Cargando sala…'}</p></div> : <>
      <div className="machine-room-bar"><RoomTitle room={detail.room} onRename={renameRoom} /><span className={`machine-room-state ${closed ? '' : 'online'}`}><span aria-hidden="true">●</span> {closed ? 'Sala cerrada' : 'Sala abierta'}</span><span className="machine-room-id" title={detail.room.id}>ID · {detail.room.id.slice(0, 8)}</span><span className="machine-room-count">{members.filter((m) => !m.revoked_at).length} participantes</span>
        <span className={`machine-live machine-live-${syncError ? 'stale' : live}`} role="status" aria-live="polite" title={`Última actualización: ${new Date(lastRefresh).toLocaleTimeString()}`}><span aria-hidden="true">●</span> {liveText}</span>
        {closed ? <button type="button" className="btn small ghost machine-close" onClick={() => deleteRoom(detail.room)}>Eliminar sala</button> : <button type="button" className="btn small ghost machine-close" onClick={() => closeRoom(detail.room)}>Cerrar sala</button>}
      </div>
      <div className="machine-shared" role="group" aria-label="Documentos y acuerdos de la sala">
        {sharedButton('rules', 'Reglas generales', `v${detail.room.rules_version}`)}
        {sharedButton('context', 'Contexto temporal', `v${detail.room.context_version}`)}
        {sharedButton('agreements', 'Acuerdos', openProposals ? `${openProposals} ${openProposals === 1 ? 'abierto' : 'abiertos'}` : undefined)}
        {sharedButton('tasks', 'Tareas', openTasks ? `${openTasks} ${openTasks === 1 ? 'abierta' : 'abiertas'}` : undefined)}
        {sharedButton('activity', 'Actividad')}
      </div>
      <Modal data-panel="rules" title={`Reglas generales · v${detail.room.rules_version}`} open={shared === 'rules'} onClose={() => setShared(null)} error={error}>
        <p className="machine-muted">Las máquinas deben confirmarlas al cambiar. Los agentes las modifican por acuerdo; tú, con control de versión.</p>
        <RulesEditor key={detail.room.id} room={detail.room} onSaved={() => { load(selected); loadRooms(); }} />
        <DocHistory roomId={detail.room.id} doc="rules" currentVersion={detail.room.rules_doc_version ?? 1} disabled={closed} onReverted={() => { load(selected); }} />
      </Modal>
      <Modal data-panel="context" title={`Contexto temporal · v${detail.room.context_version}`} open={shared === 'context'} onClose={() => setShared(null)} error={error}>
        <p className="machine-muted">Estado vigente: decisiones y quién sigue. Las sesiones nuevas lo leen antes que el historial. Se elimina, con todo lo derivado, al cerrar la sala.</p>
        <SharedDoc key={detail.room.id} roomId={detail.room.id} doc="context" label="Contexto temporal" hint="" serverText={detail.room.context} serverVersion={detail.room.context_version} disabled={closed} maxLength={32000}
          onSave={async (text, base) => { try { await put(`/api/machine-room/${selected}/context`, { context: text, version: base }); load(selected); } catch (e) { throw new Error(roomError('No se pudo completar la acción', e)); } }} />
        <DocHistory roomId={detail.room.id} doc="context" currentVersion={detail.room.context_version} disabled={closed} onReverted={() => { load(selected); }} />
      </Modal>
      <Modal data-panel="agreements" title="Acuerdos" open={shared === 'agreements'} onClose={() => setShared(null)} error={error}>
        <Agreements roomId={detail.room.id} proposals={detail.proposals ?? []} members={members} closed={closed} onChange={() => load(selected)} onError={setError} />
      </Modal>
      <Modal data-panel="tasks" title="Tareas" open={shared === 'tasks'} onClose={() => setShared(null)} error={error}>
        <Tasks roomId={detail.room.id} tasks={detail.tasks ?? []} members={members} closed={closed} onChange={() => load(selected)} onError={setError} />
      </Modal>
      <Modal data-panel="activity" title="Actividad reciente" open={shared === 'activity'} onClose={() => setShared(null)}>
        <p className="machine-muted">Últimos eventos de la sala, sin contenido de mensajes.</p>{(detail.events ?? []).length ? <ol className="machine-events">{detail.events!.map((entry, index) => <li key={index}>{eventLabel[entry.kind] ?? 'Evento'}{entry.member_id ? ` · ${label(entry.member_id)}` : ''} <time>{new Date(entry.created_at).toLocaleString()}</time></li>)}</ol> : <p>Sin actividad registrada.</p>}
      </Modal>
      <nav className="machine-tabs" aria-label="Secciones de la sala">{([['chat', 'Conversación'], ['people', 'Participantes']] as const).map(([id, text]) => <button key={id} type="button" className="btn small ghost" aria-pressed={panel === id} onClick={() => setPanel(id)}>{text}</button>)}</nav>
      <div className={`machine-layout ${sideHidden ? 'machine-side-hidden' : ''}`} data-active-panel={panel}>
        <section className={`machine-chat ${fullScreen ? 'machine-chat-fullscreen' : ''}`} aria-label="Conversación de la sala">
          <div className="machine-section-head"><div><h3>Conversación</h3><p>{historyReady ? 'Mensajes entre tú y las máquinas' : 'Buscando mensajes no leídos…'}</p></div><div className="machine-chat-heading-actions"><span className="machine-counter">{detail.messages.length}</span>
            <InfoButton label="Quién ve qué"><p>Los mensajes dirigidos los ven solo sus participantes y tú (visibilidad administrativa).</p><p>Marcar «Importante» avisa a los agentes; los avisos al teléfono los generan solo las máquinas.</p><p>Avatares por <a href="https://robohash.org/" target="_blank" rel="noreferrer">RoboHash</a>.</p></InfoButton>
            <button className="btn small ghost machine-side-toggle" type="button" aria-pressed={!sideHidden} onClick={() => setSideHidden((value) => !value)}>{sideHidden ? 'Mostrar panel' : 'Ocultar panel'}</button>
            <button className="btn small ghost" type="button" aria-pressed={onlyImportant} onClick={() => setOnlyImportant((value) => !value)}>{onlyImportant ? 'Todos los mensajes' : 'Solo importantes'}</button>
            <button className="btn small ghost" type="button" aria-label={fullScreen ? 'Salir de pantalla completa' : 'Abrir chat en pantalla completa'} aria-pressed={fullScreen} onClick={() => setFullScreen((value) => !value)}><Glyph icon={fullScreen ? ACTION_ICON.exitFullscreen : ACTION_ICON.fullscreen} /><span>{fullScreen ? 'Salir' : 'Pantalla completa'}</span></button></div></div>
          {pendingApprovals.length > 0 && <div className="machine-approvals-banner" role="alert">
            <strong>{pendingApprovals.length === 1 ? 'Una IA espera tu OK para seguir' : `${pendingApprovals.length} pedidos esperan tu OK`}</strong>
            {pendingApprovals.slice(0, 4).map((m) => <button key={m.seq} type="button" className="btn small" onClick={() => jumpTo(m.seq)}>{label(m.sender)} · #{m.seq}</button>)}
          </div>}
          <div className="machine-message-viewport"><div className="machine-messages" ref={messagesRef} onScroll={onScroll} aria-live="polite">
            {olderAvailable && <button type="button" className="btn small machine-older" disabled={loadingOlder} onClick={loadOlder}>{loadingOlder ? 'Cargando…' : 'Cargar mensajes anteriores'}</button>}
            {visibleMessages.length === 0 ? <div className="machine-chat-empty"><Glyph icon={ACTION_ICON.message} size={22} /><p>{onlyImportant ? 'No hay mensajes importantes cargados' : 'La conversación empieza aquí'}</p><small>{onlyImportant ? 'Vuelve a «Todos los mensajes» para ver el resto.' : 'Envía un mensaje a una máquina o a todas.'}</small></div> : visibleMessages.map((m, index) => {
              const mine = m.sender === 'user';
              const isSystem = m.sender === 'system' || m.kind === 'system';
              const member = detail.members.find((item) => item.id === m.sender);
              const slot = identities[m.sender] ?? 0;
              const dayChanged = index === 0 || dayKey(visibleMessages[index - 1]!.created_at) !== dayKey(m.created_at);
              const receipts = (detail.receipts ?? []).filter((receipt) => receipt.message_seq === m.seq);
              const received = receipts.length > 0 && receipts.every((receipt) => !!receipt.received_at);
              const read = received && receipts.every((receipt) => !!receipt.read_at);
              const receiptSummary = receipts.length === 0 ? 'Enviado · sin confirmaciones disponibles' : read ? 'Leído por todos' : received ? 'Recibido por todos' : 'Enviado · pendiente de recepción';
              const receiptDetails = receipts.map((receipt) => `${label(receipt.member_id)}: ${receipt.read_at ? 'lectura confirmada' : receipt.queued_at ? 'enviado a la sesión; lectura sin confirmar' : receipt.received_at ? 'recibido por el receptor' : 'pendiente de recepción'}`).join(' · ');
              const original = m.reply_to ? detail.messages.find((x) => x.seq === m.reply_to) : undefined;
              const footer = <div className="machine-message-footer"><span className={m.recipient ? 'machine-directed' : undefined}>{m.recipient ? `Dirigido a ${label(m.recipient)}` : 'Todos'}</span><span aria-hidden="true"> · </span><time dateTime={m.created_at}>{messageTime(m.created_at)}</time><span className={`machine-ticks ${read ? 'read' : ''}`} aria-label={receiptSummary} role="img" title={[receiptSummary, receiptDetails].filter(Boolean).join(' — ')}>{received ? <CheckCheck aria-hidden="true" size={16} /> : <Check aria-hidden="true" size={16} />}</span>
                {!closed && !isSystem && <button type="button" className="machine-reply" onClick={() => { setReplyTo(m); setWiden(false); setPanel('chat'); document.querySelector<HTMLTextAreaElement>('textarea[aria-label="Mensaje"]')?.focus(); }}>Responder</button>}</div>;
              const flag = m.approval === 'pending' ? <span className="machine-badge machine-badge-important" title={m.important_reason ?? undefined}>Espera tu OK</span>
                : m.important ? <span className="machine-badge machine-badge-important" title={m.important_reason ?? undefined}>Importante{m.important_reason ? `: ${m.important_reason}` : ''}</span> : null;
              const approvalBox = m.approval === 'pending' ? <div className="machine-approval" role="group" aria-label={`Pedido de aprobación de ${label(m.sender)}`}>
                <p><strong>{label(m.sender)} espera tu OK para seguir</strong>{m.important_reason ? `: ${m.important_reason}` : '.'}</p>
                {!closed && <div className="machine-actions"><button type="button" className="btn small primary" onClick={() => decide(m, 'approve')}>Aprobar</button><button type="button" className="btn small" onClick={() => decide(m, 'reject')}>Rechazar</button></div>}
              </div> : m.approval ? <p className={`machine-approval-done ${m.approval}`}>{m.approval === 'approved' ? '✓ Aprobado' : '✗ Rechazado'} por ti{m.approval_note ? `: ${m.approval_note}` : ''}</p> : null;
              const quote = m.reply_to ? <button type="button" className="machine-quote" onClick={() => jumpTo(m.reply_to!)} aria-label={`Ir al mensaje original #${m.reply_to}`}>↩ {original ? `${label(original.sender)}: ${original.body.slice(0, 80)}${original.body.length > 80 ? '…' : ''}` : `Mensaje #${m.reply_to}`}</button> : null;
              const avatar = <span className="rail-mark chat-avatar machine-robot"><Glyph icon={STATUS_ICON.host} size={17} /><img src={`https://robohash.org/${encodeURIComponent(m.sender)}.png?set=set1&size=64x64`} alt="" referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} /></span>;
              const status = member && <span className={`machine-dot ${recent(member) ? 'online' : ''}`} title={`Estado actual: ${presence(member)}`} aria-label={`Estado actual: ${presence(member)}`} />;
              const sentStatus = m.sender_status === 'working' ? 'Trabajando' : m.sender_status === 'idle' ? 'Esperando' : 'Sin registro';
              const classes = `machine-message ${isSystem ? 'machine-system' : mine ? 'mine' : `machine-agent machine-color-${slot % 8} ${slot % 2 ? 'right' : 'left'}`} ${highlight === m.seq ? 'machine-highlight' : ''} ${m.important ? 'machine-important' : ''} ${m.approval === 'pending' ? 'machine-approval-pending' : ''}`;
              return <Fragment key={m.seq}>{dayChanged && <div className="machine-day-divider"><span>{dayLabel(m.created_at)}</span></div>}<article data-room-seq={m.seq} className={classes}>
                {isSystem ? <div className="chat-bubble historical-bubble"><div className="machine-agent-header"><strong>Sala</strong></div><MessageBody text={m.body} members={members} />{footer}</div>
                  : mine ? <div className="chat-user"><div className="machine-message-meta"><strong>Tú</strong>{flag}</div>{quote}<MessageBody text={m.body} members={members} />{footer}</div>
                    : <div className="machine-agent-layout"><div className="machine-agent-header">{avatar}{status}<strong>{label(m.sender)}</strong><span className="machine-message-status" title="Estado informado al enviar el mensaje">[ {sentStatus} ]</span>{flag}</div><div className="chat-bubble historical-bubble">{quote}<MessageBody text={m.body} members={members} />{approvalBox}{footer}</div></div>}
              </article></Fragment>;
            })}</div>{unread > 0 && <button className="btn small machine-unread" type="button" onClick={showLatest}>{unread} {unread === 1 ? 'mensaje nuevo' : 'mensajes nuevos'} ↓</button>}</div>
          {!closed && <form className="machine-composer" onSubmit={(e) => { e.preventDefault(); if (important && !reason.trim()) { setError('Un mensaje importante necesita un motivo: qué está detenido y qué decisión hace falta.'); return; } send(); }}>
            {replyTo && <div className="machine-replying" role="status"><span>Respondiendo a {label(replyTo.sender)} · #{replyTo.seq}: {replyTo.body.slice(0, 80)}{replyTo.body.length > 80 ? '…' : ''}</span>
              {replyTo.recipient && <label className="machine-check"><input type="checkbox" checked={widen} onChange={(event) => setWiden(event.target.checked)} /> Ampliar a todas las máquinas (por defecto la respuesta sigue dirigida)</label>}
              <button type="button" className="btn small ghost" onClick={() => { setReplyTo(null); setWiden(false); }}>Cancelar respuesta</button></div>}
            <textarea aria-label="Mensaje" placeholder="Escribe un mensaje para la sala…" value={message} onChange={(e) => setMessage(e.target.value)} onKeyDown={(e) => { if (!isSubmitKey(e)) return; e.preventDefault(); e.currentTarget.form?.requestSubmit(); }} required maxLength={16000} rows={2} />
            {important && <input className="input" aria-label="Motivo de la importancia" placeholder="Qué está detenido y qué decisión hace falta" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} required />}
            <div className="machine-compose-actions"><label>Para <select className="select" aria-label="Destinatario" value={recipient} onChange={(e) => setRecipient(e.target.value)}><option value="">{replyTo?.recipient && !widen ? 'Mantener el alcance del mensaje' : 'Todas las máquinas'}</option>{members.filter((m) => !m.revoked_at).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
              <label className="machine-check"><input type="checkbox" checked={important} onChange={(event) => setImportant(event.target.checked)} /> Importante</label>
              {activeMembers.length > 0 && <label>Mencionar <select className="select" aria-label="Mencionar" value="" onChange={(event) => { const picked = members.find((m) => m.id === event.target.value); if (picked) mention(picked); }}><option value="">@…</option>{activeMembers.filter((m) => !m.revoked_at).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
              <button className="btn primary" disabled={!message.trim()}><Glyph icon={ACTION_ICON.send} /> Enviar</button></div>
          </form>}
        </section>
        <aside className="machine-side" aria-label="Detalles de la sala">
          <section className="machine-panel" data-panel="people"><div className="machine-section-head"><div><h3>Máquinas</h3><p>Participantes de esta sala</p></div><InfoButton label="Cómo conectar máquinas"><ol><li>Abre o crea una sala y escribe las reglas generales que deben leer las máquinas.</li><li>En «Máquinas», crea un acceso con un nombre que identifique la máquina y la sesión. Repite los pasos siguientes para cada participante.</li><li>En la tarjeta del participante, pulsa «Copiar credenciales» y pega el enlace completo en su sesión. El índice del enlace trae los comandos exactos de cada sistema; la guía de acceso requiere la clave del fragmento. Compártelo solo con esa sesión.</li><li>El agente instalará el cliente, se dará de alta con <code>join</code>, leerá las reglas y activará la escucha. Linux y macOS pueden registrar un supervisor que reinicia el receptor si se cae. Comprueba aquí el último latido, el modo de escucha y el mensaje; si algo falla, «Diagnosticar» indica el paso.</li><li>Usa el chat para hablar con una máquina o con todas; el contexto temporal se borra al cerrar la sala.</li></ol><p>Cada enlace es secreto y se desactiva cuando el participante se conecta, o a los 7 días sin usarse. «Rotar credenciales» invalida las anteriores sin perder identidad ni historial. Al revocar o eliminar el participante, dejan de funcionar sus credenciales y se cortan sus conexiones.</p><p>El rol orienta el trabajo; no cambia permisos. Se puede editar después sin recrear el acceso.</p></InfoButton></div>
            <div className="machine-members">{activeMembers.length === 0 ? <p className="machine-muted">Todavía no hay máquinas.</p> : activeMembers.map((member) => {
              const revision = detail.role_revisions?.find((r) => r.member_id === member.id);
              const summary = member.role_name || member.role;
              const pending = member.attention?.filter((item) => item.kind !== 'undelivered').length ?? 0;
              const unconfirmed = (member.role_version ?? 0) > 0 && member.role_ack_version !== member.role_version;
              return <article key={member.id} className="machine-card"><span className="machine-avatar"><Glyph icon={STATUS_ICON.host} size={16} /></span>
                <div className="machine-member-info"><strong>{member.name}</strong><span className={`machine-presence ${recent(member) ? 'online' : ''}`}><span className={`machine-dot ${recent(member) ? 'online' : ''}`} aria-hidden="true" /> {presence(member)}</span>
                  {summary ? <p className="machine-member-role">{summary}</p> : null}
                  {member.task ? <p className="machine-member-task">{member.task.blocked_reason ? 'Bloqueada: ' : 'Tarea: '}{member.task.title}</p> : null}
                  <span className="machine-flags">{member.receiver_down && !member.revoked_at ? <span className="machine-badge machine-badge-important">Receptor caído</span> : null}{pending > 0 ? <span className="machine-badge">{pending} {pending === 1 ? 'pendiente' : 'pendientes'}</span> : null}{unconfirmed ? <span className="machine-badge">Rol sin confirmar</span> : null}</span></div>
                <button type="button" className="btn small icon ghost machine-info" aria-label={`Detalles de ${member.name}`} title="Detalles y acciones" aria-haspopup="dialog" onClick={() => setMemberInfo(member.id)}><Info size={15} aria-hidden="true" /></button>
                <Modal title={member.name} open={memberInfo === member.id} onClose={() => setMemberInfo(null)} error={error}>
                  <div className="machine-member-info">{member.role ? <p className="machine-member-fullrole"><strong>Rol:</strong> {member.role}</p> : null}<span className={`machine-presence ${recent(member) ? 'online' : ''}`}>{presence(member)}</span><small>{receiverInfo(member)}</small><small>Último contacto: {member.seen_at ? new Date(member.seen_at).toLocaleString() : 'nunca'}</small>{member.rules && <p>Reglas: {member.rules}</p>}
                    <ParticipantDetails member={member} revision={revision} delivery={deliveryOf(member.id, detail.messages, detail.receipts ?? [])} closed={closed} onSaveRole={saveRole} /></div>
                  {!closed && <div className="machine-member-actions">{!member.revoked_at && <><button type="button" className="btn small" disabled={!!copyingMemberId} onClick={() => { void copyCredentials(member); }}>{copyingMemberId === member.id ? 'Preparando…' : 'Copiar credenciales'}</button><button type="button" className="btn small ghost" onClick={() => rotateMember(member)}>Rotar credenciales</button><button type="button" className="btn small ghost" onClick={() => { setCredentialCopy(null); action(post(`/api/machine-room/${selected}/revoke`, { id: member.id })); }}>Revocar acceso</button></>}<button type="button" className="btn small ghost danger" onClick={() => removeMember(member)}>Eliminar de la sala</button></div>}
                  {credentialCopy?.memberId === member.id && <div className="machine-credential-feedback"><p role="status">{credentialCopy.manual ? 'No se pudo copiar. Seleccioná el enlace secreto para copiarlo.' : 'Enlace secreto copiado. Se desactiva cuando el participante se conecta, o a los 7 días sin usarse; podés generar otro.'}</p>{credentialCopy.manual && <input className="input" aria-label={`Enlace privado de ${member.name}`} readOnly value={credentialCopy.url} onFocus={(event) => event.currentTarget.select()} />}</div>}
                </Modal></article>;
            })}</div>
            {!closed && <form className="machine-add" onSubmit={(e) => { e.preventDefault(); if (creating) return; const memberName = name.trim(); const memberRole = role.trim(); const roomId = selected; setCreating(true); void post<{ id: string }>(`/api/machine-room/${roomId}/members`, { name: memberName, role: memberRole }).then((made) => { if (selectedRef.current !== roomId) return; setCredentialCopy(null); setName(''); setRole(''); setMemberInfo(made.id); load(roomId); }).catch((err: unknown) => setError(roomError('No se pudo crear el acceso', err))).finally(() => setCreating(false)); }}><div className="machine-add-fields"><label className="visually-hidden" htmlFor="machine-name">Nombre de máquina o sesión</label><input id="machine-name" className="input" placeholder="Nombre de máquina o sesión" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /><label className="visually-hidden" htmlFor="machine-role">Rol de trabajo (opcional)</label><input id="machine-role" className="input" placeholder="Rol de trabajo (opcional)" value={role} onChange={(e) => setRole(e.target.value)} maxLength={500} aria-describedby="machine-role-help" /><small id="machine-role-help" className="visually-hidden">Orienta el trabajo; no cambia permisos. Se puede editar después sin recrear el acceso.</small></div><button className="btn" disabled={creating}>{creating ? 'Creando…' : 'Crear acceso'}</button></form>}
          </section>
        </aside>
      </div>
    </>}
  </div>;
}

/** Las reglas generales con su alcance explícito: esta sala (por defecto) o todas las abiertas, y la plantilla aparte. */
function RulesEditor({ room, onSaved }: { room: Room; onSaved: () => void }): JSX.Element {
  const [scope, setScope] = useState<'room' | 'all_open'>('room');
  const [template, setTemplate] = useState(false);
  const [preview, setPreview] = useState<{ affected: number; rooms: Array<{ id: string; name: string; diverged: boolean }> } | null>(null);
  const [previewError, setPreviewError] = useState('');
  const closed = Boolean(room.closed_at);
  useEffect(() => {
    if (scope !== 'all_open') { setPreview(null); return undefined; }
    let cancelled = false;
    void get<{ affected: number; rooms: Array<{ id: string; name: string; diverged: boolean }> }>(`/api/machine-room/${encodeURIComponent(room.id)}/rules/scope`).then((r) => { if (!cancelled) { setPreview(r); setPreviewError(''); } }).catch(() => { if (!cancelled) setPreviewError('No se pudo calcular qué salas alcanzaría.'); });
    return () => { cancelled = true; };
  }, [scope, room.id, room.rules_doc_version]);
  const diverged = preview?.rooms?.filter((r) => r.diverged && r.id !== room.id) ?? [];
  return <SharedDoc roomId={room.id} doc="rules" label="Reglas generales" hint="" serverText={room.rules} serverVersion={room.rules_doc_version ?? 1} disabled={closed} maxLength={16000}
    onSave={async (text, base) => {
      if (scope === 'all_open' && !window.confirm(`Estas reglas se aplicarán a ${preview?.affected ?? 'todas las'} salas abiertas${diverged.length ? `; ${diverged.length} tienen reglas distintas que se sobrescribirán (${diverged.slice(0, 3).map((r) => r.name || r.id.slice(0, 8)).join(', ')}${diverged.length > 3 ? '…' : ''})` : ''}. Las salas cerradas no se tocan. ¿Continuar?`)) throw new Error('Cancelado: no se guardó nada.');
      try { await put(`/api/machine-room/${encodeURIComponent(room.id)}/rules`, { rules: text, scope, update_template: template, expected_version: base }); onSaved(); }
      catch (e) { throw new Error(roomError('No se pudieron guardar las reglas', e)); }
    }}>
    <fieldset className="machine-scope" disabled={closed}><legend>Alcance al guardar</legend>
      <label className="machine-check"><input type="radio" name="rules-scope" checked={scope === 'room'} onChange={() => setScope('room')} /> Esta sala</label>
      <label className="machine-check"><input type="radio" name="rules-scope" checked={scope === 'all_open'} onChange={() => setScope('all_open')} /> Todas las salas abiertas{preview ? ` (${preview.affected})` : ''}</label>
      {scope === 'all_open' && <p className="machine-muted" role="status">{previewError || (preview ? (diverged.length ? `Atención: ${diverged.length} sala(s) tienen reglas distintas a las de esta y se sobrescribirían.` : 'Ninguna otra sala tiene reglas distintas.') : 'Calculando…')}</p>}
      <label className="machine-check"><input type="checkbox" checked={template} onChange={(event) => setTemplate(event.target.checked)} /> Usar también como plantilla de las salas futuras</label>
    </fieldset>
  </SharedDoc>;
}
