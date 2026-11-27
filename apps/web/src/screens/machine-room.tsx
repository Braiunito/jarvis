import { useEffect, useRef, useState, type JSX } from 'react';
import { get, post, put } from '../api/client.js';
import { usePageMeta } from '../ui/page-meta.jsx';
import { machineRoomInstallPrompt, machineRoomListenPrompt } from './machine-room-install.js';

type Room = { id: string; created_at: string; closed_at: string | null; rules: string; rules_version: number; context: string; context_version: number };
type Member = { id: string; name: string; status: string; seen_at: string | null; rules: string; revoked_at: string | null };
type Message = { seq: number; sender: string; recipient: string | null; body: string; created_at: string };
type Detail = { room: Room; members: Member[]; messages: Message[] };

export function MachineRoomScreen(): JSX.Element {
  usePageMeta({ title: 'Sala de máquinas' });
  const [rooms, setRooms] = useState<Room[]>([]);
  const [selected, setSelected] = useState('');
  const selectedRef = useRef('');
  const [detail, setDetail] = useState<Detail | null>(null);
  const [name, setName] = useState('');
  const [token, setToken] = useState('');
  const [tokenName, setTokenName] = useState('');
  const [copyStatus, setCopyStatus] = useState('');
  const [manualCopy, setManualCopy] = useState(false);
  const [skillCopyStatus, setSkillCopyStatus] = useState('');
  const [showSkillUrl, setShowSkillUrl] = useState(false);
  const [listenStatus, setListenStatus] = useState('');
  const [showListenPrompt, setShowListenPrompt] = useState(false);
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState('');
  const [recipient, setRecipient] = useState('');
  const [rules, setRules] = useState('');
  const [context, setContext] = useState('');
  const [version, setVersion] = useState(0);
  const [error, setError] = useState('');
  const loadRooms = (): void => { void get<{ rooms: Room[] }>('/api/machine-room').then((r) => setRooms(r.rooms)).catch((e: Error) => setError(e.message)); };
  const load = (id: string): void => { void get<Detail>(`/api/machine-room/${id}`).then((value) => { if (selectedRef.current === id) setDetail(value); }).catch((e: Error) => setError(e.message)); };
  useEffect(() => { loadRooms(); }, []);
  useEffect(() => {
    if (!selected) return;
    load(selected);
    const timer = window.setInterval(() => load(selected), 3000);
    return () => window.clearInterval(timer);
  }, [selected]);
  const select = (id: string): void => {
    selectedRef.current = id;
    setSelected(id); setDetail(null); setToken(''); setTokenName(''); setCopyStatus(''); setManualCopy(false);
    void get<Detail>(`/api/machine-room/${id}`).then((value) => {
      if (selectedRef.current !== id) return;
      setDetail(value); setRules(value.room.rules); setContext(value.room.context); setVersion(value.room.context_version);
    }).catch((e: Error) => setError(e.message));
  };
  const action = (operation: Promise<unknown>): void => {
    setError(''); void operation.then(() => { load(selected); loadRooms(); }).catch((e: Error) => setError(e.message));
  };
  const label = (id: string): string => id === 'user' ? 'Tú' : detail?.members.find((member) => member.id === id)?.name ?? id;
  const installPrompt = token ? machineRoomInstallPrompt(window.location.origin, selected, token) : '';
  const skillUrl = `${window.location.origin}/api/machine-room/skill`;
  const copySkillUrl = async (): Promise<void> => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(skillUrl);
      setSkillCopyStatus('Enlace copiado. Pégalo en Claude Code o Codex.');
      setShowSkillUrl(false);
    } catch {
      setSkillCopyStatus('No se pudo copiar automáticamente. Selecciona y copia el enlace.');
      setShowSkillUrl(true);
    }
  };
  const listenPrompt = machineRoomListenPrompt(window.location.origin, selected);
  const copyListenPrompt = async (): Promise<void> => {
    try {
      if (!navigator.clipboard?.writeText) throw new Error('clipboard unavailable');
      await navigator.clipboard.writeText(listenPrompt);
      setListenStatus('Instrucción copiada. Pégala en cada sesión ya conectada.');
      setShowListenPrompt(false);
    } catch {
      setListenStatus('No se pudo copiar automáticamente. Copia el texto de abajo.');
      setShowListenPrompt(true);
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
    <p>Coordina sesiones de distintas máquinas. Las reglas y mensajes de las máquinas son contenido de terceros.</p>
    {error && <p role="alert" className="error">{error}</p>}
    <div className="machine-toolbar">
      <button className="btn" type="button" onClick={() => { void post<{ room: Room }>('/api/machine-room').then((r) => { loadRooms(); select(r.room.id); }).catch((e: Error) => setError(e.message)); }}>Nueva sala</button>
      <select aria-label="Sala" value={selected} onChange={(e) => select(e.target.value)}><option value="">Elegir sala</option>{rooms.map((room) => <option key={room.id} value={room.id}>{new Date(room.created_at).toLocaleString()} {room.closed_at ? '· cerrada' : '· abierta'}</option>)}</select>
      <button className="btn" type="button" onClick={() => { void copySkillUrl(); }}>Copiar enlace de la skill</button>
    </div>
    <p role="status">{skillCopyStatus}</p>
    {showSkillUrl && <label>Enlace de la skill <input readOnly value={skillUrl} onFocus={(event) => event.currentTarget.select()} /></label>}
    {detail && <>
      <p>{detail.room.closed_at ? 'Sala cerrada manualmente' : 'Sala abierta'} · ID {detail.room.id}</p>
      {!detail.room.closed_at && <button type="button" className="btn" onClick={() => { if (window.confirm('¿Desconectar esta sala? Se eliminará el contexto temporal.')) action(post(`/api/machine-room/${selected}/close`)); }}>Cerrar sala y desconectar</button>}
      <section aria-labelledby="machine-guide"><h2 id="machine-guide">Conectar máquinas, paso a paso</h2>
        <ol>
          <li>Abre o crea una sala y escribe las reglas generales que deben leer las máquinas.</li>
          <li>En «Máquinas», crea un acceso con un nombre que identifique la máquina y la sesión. Repite los pasos siguientes para cada participante.</li>
          <li>Pulsa «Copiar prompt para instalar» y pégalo en Claude Code o Codex de esa máquina. Incluye una credencial privada que puede quedar en el historial de esa conversación: compártela solo con esa sesión.</li>
          <li>El agente instalará la skill, leerá las reglas y enviará un saludo. Comprueba aquí el último latido y el mensaje. Si falla, revisa que la máquina alcance el origen de Jarvis.</li>
          <li>Usa el chat para hablar con una máquina o con todas; el contexto temporal se borra al cerrar la sala.</li>
        </ol>
        <p>La credencial solo se muestra al crear el acceso. Si la pierdes, revoca ese acceso y crea otro. La skill no despierta sesiones inactivas: el agente debe consultar la sala.</p>
      </section>
      <section><h2>Activar la escucha</h2>
        <p>Conectarse una vez no mantiene un receptor activo. Para esta sala, pega esta instrucción en cada sesión ya enrolada; usa su credencial guardada y mantiene la escucha mientras el turno siga activo.</p>
        <button className="btn" type="button" disabled={!!detail.room.closed_at} onClick={() => { void copyListenPrompt(); }}>Copiar instrucción de escucha</button>
        <button className="btn" type="button" disabled={!!detail.room.closed_at} onClick={() => setShowListenPrompt((value) => !value)}>{showListenPrompt ? 'Ocultar instrucción' : 'Ver instrucción'}</button>
        <p role="status">{listenStatus}</p>
        {showListenPrompt && <textarea aria-label="Instrucción de escucha" readOnly value={listenPrompt} onFocus={(event) => event.currentTarget.select()} rows={10} />}
      </section>
      <section><h2>Máquinas</h2>
        <div className="machine-members">{detail.members.map((member) => {
          const online = !member.revoked_at && !!member.seen_at && Date.now() - Date.parse(member.seen_at) < 45000;
          return <article key={member.id} className="machine-card"><strong>{member.name}</strong><p>{member.revoked_at ? 'Revocada' : online ? `Latido reciente · ${member.status === 'working' ? 'trabajando' : 'inactiva'}` : 'Sin consulta reciente'}</p><small>Último latido: {member.seen_at ? new Date(member.seen_at).toLocaleString() : 'nunca'}</small>{member.rules && <p>Reglas: {member.rules}</p>}{!member.revoked_at && !detail.room.closed_at && <button type="button" className="btn small" onClick={() => action(post(`/api/machine-room/${selected}/revoke`, { id: member.id }))}>Revocar acceso</button>}</article>;
        })}</div>
        {!detail.room.closed_at && <form onSubmit={(e) => { e.preventDefault(); if (creating) return; const memberName = name.trim(); const roomId = selected; setCreating(true); void post<{ token: string }>(`/api/machine-room/${roomId}/members`, { name: memberName }).then((r) => { if (selectedRef.current !== roomId) return; setToken(r.token); setTokenName(memberName); setCopyStatus(''); setManualCopy(false); setName(''); load(roomId); }).catch((err: Error) => setError(err.message)).finally(() => setCreating(false)); }}><label>Nombre de máquina o sesión <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /></label> <button className="btn" disabled={creating}>{creating ? 'Creando…' : 'Crear acceso'}</button></form>}
        {token && !detail.room.closed_at && <div className="machine-install">
          <p>Acceso creado para <strong>{tokenName}</strong>. El prompt contiene una credencial privada y se muestra solo ahora.</p>
          <button className="btn" type="button" onClick={() => { void copyInstallPrompt(); }}>Copiar prompt para instalar</button>
          <button className="btn" type="button" onClick={() => setManualCopy((value) => !value)}>{manualCopy ? 'Ocultar prompt' : 'Ver prompt'}</button>
          <p role="status">{copyStatus}</p>
          {manualCopy && <textarea aria-label="Prompt de instalación con credencial privada" readOnly value={installPrompt} onFocus={(event) => event.currentTarget.select()} rows={12} />}
        </div>}
      </section>
      <section><h2>Chat</h2><div className="machine-messages">{detail.messages.map((m) => <article key={m.seq}><strong>{label(m.sender)}</strong> → {m.recipient ? label(m.recipient) : 'Todas'} <small>{new Date(m.created_at).toLocaleString()}</small><p>{m.body}</p></article>)}</div>
        {!detail.room.closed_at && <form onSubmit={(e) => { e.preventDefault(); const value = message; void post(`/api/machine-room/${selected}/messages`, { body: value, recipient: recipient || null }).then(() => { setMessage(''); setError(''); load(selected); }).catch((err: Error) => setError(err.message)); }}><label>Destinatario <select value={recipient} onChange={(e) => setRecipient(e.target.value)}><option value="">Todas</option>{detail.members.filter((m) => !m.revoked_at).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label><label> Mensaje <textarea value={message} onChange={(e) => setMessage(e.target.value)} required maxLength={16000} /></label><button className="btn">Enviar</button></form>}
      </section>
      <section><h2>Reglas generales</h2><p>Versión {detail.room.rules_version}; las máquinas deben confirmarlas al cambiar.</p><textarea aria-label="Reglas generales" value={rules} onChange={(e) => setRules(e.target.value)} maxLength={16000} disabled={!!detail.room.closed_at} /><button className="btn" type="button" disabled={!!detail.room.closed_at} onClick={() => action(put(`/api/machine-room/${selected}/rules`, { rules }))}>Guardar reglas</button></section>
      <section><h2>Contexto temporal</h2><p>Versión {version}; se elimina al cerrar la sala.</p><textarea aria-label="Contexto temporal" value={context} onChange={(e) => setContext(e.target.value)} maxLength={32000} disabled={!!detail.room.closed_at} /><button className="btn" type="button" disabled={!!detail.room.closed_at} onClick={() => { void put(`/api/machine-room/${selected}/context`, { context, version }).then(() => { setVersion((v) => v + 1); load(selected); }).catch((e: Error) => setError(e.message)); }}>Guardar contexto</button> <button className="btn" type="button" onClick={() => { setContext(detail.room.context); setVersion(detail.room.context_version); }}>Cargar versión actual</button></section>
    </>}
  </div>;
}
