import { useEffect, useRef, useState, type JSX } from 'react';
import { get, post, put } from '../api/client.js';
import { usePageMeta } from '../ui/page-meta.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, STATUS_ICON } from '../ui/icons.jsx';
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
  const messagesRef = useRef<HTMLDivElement>(null);
  const followMessages = useRef(true);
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
  useEffect(() => {
    const panel = messagesRef.current;
    if (panel && followMessages.current) panel.scrollTop = panel.scrollHeight;
  }, [selected, detail?.messages.length]);
  const select = (id: string): void => {
    followMessages.current = true;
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
  const skillUrl = `${window.location.origin}/room/skill.txt`;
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
    <header className="machine-header">
      <div><span className="machine-eyebrow"><Glyph icon={NAV_ICON.sessions} size={14} /> ESPACIO COMPARTIDO</span><h2>Sala de máquinas</h2><p>Coordina agentes, comparte contexto y sigue la conversación.</p></div>
      <div className="machine-toolbar">
        <select className="select" aria-label="Sala" value={selected} onChange={(e) => select(e.target.value)}><option value="">Elegir sala</option>{rooms.map((room) => <option key={room.id} value={room.id}>{new Date(room.created_at).toLocaleString()} {room.closed_at ? '· cerrada' : '· abierta'}</option>)}</select>
        <button className="btn primary" type="button" onClick={() => { void post<{ room: Room }>('/api/machine-room').then((r) => { loadRooms(); select(r.room.id); }).catch((e: Error) => setError(e.message)); }}><Glyph icon={ACTION_ICON.new} /> Nueva sala</button>
      </div>
    </header>
    {error && <p role="alert" className="notice danger">{error}</p>}
    {!detail ? <div className="machine-empty"><span className="machine-empty-icon"><Glyph icon={NAV_ICON.sessions} size={24} /></span><h3>Tu espacio de coordinación</h3><p>Elige una sala para ver los mensajes y las máquinas, o crea una para empezar.</p></div> : <>
      <div className="machine-room-bar"><span className={`machine-room-state ${detail.room.closed_at ? '' : 'online'}`}><span aria-hidden="true">●</span> {detail.room.closed_at ? 'Sala cerrada' : 'Sala abierta'}</span><span className="machine-room-id" title={detail.room.id}>Sala · {detail.room.id.slice(0, 8)}</span><span className="machine-room-count">{detail.members.filter((m) => !m.revoked_at).length} participantes</span>
        {!detail.room.closed_at && <button type="button" className="btn small ghost machine-close" onClick={() => { if (window.confirm('¿Desconectar esta sala? Se eliminará el contexto temporal.')) action(post(`/api/machine-room/${selected}/close`)); }}>Cerrar sala</button>}
      </div>
      <div className="machine-layout">
        <section className="machine-chat" aria-label="Conversación de la sala">
          <div className="machine-section-head"><div><h3>Conversación</h3><p>Mensajes entre tú y las máquinas</p></div><span className="machine-counter">{detail.messages.length}</span></div>
          <div className="machine-messages" ref={messagesRef} onScroll={(event) => { const panel = event.currentTarget; followMessages.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80; }} aria-live="polite">{detail.messages.length === 0 ? <div className="machine-chat-empty"><Glyph icon={ACTION_ICON.message} size={22} /><p>La conversación empieza aquí</p><small>Envía un mensaje a una máquina o a todas.</small></div> : detail.messages.map((m) => <article className={`machine-message ${m.sender === 'user' ? 'chat-user mine' : 'chat-bubble historical-bubble'}`} key={m.seq}>
            <div className="machine-message-meta"><strong>{label(m.sender)}</strong><span>→ {m.recipient ? label(m.recipient) : 'Todas'}</span><time>{new Date(m.created_at).toLocaleString()}</time></div><p>{m.body}</p>
          </article>)}</div>
          {!detail.room.closed_at && <form className="machine-composer" onSubmit={(e) => { e.preventDefault(); const value = message; void post(`/api/machine-room/${selected}/messages`, { body: value, recipient: recipient || null }).then(() => { setMessage(''); setError(''); load(selected); }).catch((err: Error) => setError(err.message)); }}>
            <textarea aria-label="Mensaje" placeholder="Escribe un mensaje para la sala…" value={message} onChange={(e) => setMessage(e.target.value)} required maxLength={16000} rows={2} />
            <div className="machine-compose-actions"><label>Para <select className="select" aria-label="Destinatario" value={recipient} onChange={(e) => setRecipient(e.target.value)}><option value="">Todas las máquinas</option>{detail.members.filter((m) => !m.revoked_at).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label><button className="btn primary" disabled={!message.trim()}><Glyph icon={ACTION_ICON.send} /> Enviar</button></div>
          </form>}
          <p className="machine-hint">Los mensajes se entregan cuando cada agente consulta la sala.</p>
        </section>
        <aside className="machine-side" aria-label="Detalles de la sala">
          <section className="machine-panel"><div className="machine-section-head"><div><h3>Máquinas</h3><p>Participantes de esta sala</p></div><Glyph icon={STATUS_ICON.host} size={16} /></div>
            <div className="machine-members">{detail.members.length === 0 ? <p className="machine-muted">Todavía no hay máquinas.</p> : detail.members.map((member) => {
              const online = !member.revoked_at && !!member.seen_at && Date.now() - Date.parse(member.seen_at) < 45000;
              return <article key={member.id} className="machine-card"><span className="machine-avatar"><Glyph icon={STATUS_ICON.host} size={16} /></span><div className="machine-member-info"><strong>{member.name}</strong><span className={`machine-presence ${online ? 'online' : ''}`}>{member.revoked_at ? 'Revocada' : online ? `Latido reciente · ${member.status === 'working' ? 'trabajando' : 'inactiva'}` : 'Sin consulta reciente'}</span><small>Último latido: {member.seen_at ? new Date(member.seen_at).toLocaleString() : 'nunca'}</small>{member.rules && <p>Reglas: {member.rules}</p>}</div>{!member.revoked_at && !detail.room.closed_at && <button type="button" className="btn small ghost" onClick={() => action(post(`/api/machine-room/${selected}/revoke`, { id: member.id }))}>Revocar acceso</button>}</article>;
            })}</div>
            {!detail.room.closed_at && <form className="machine-add" onSubmit={(e) => { e.preventDefault(); if (creating) return; const memberName = name.trim(); const roomId = selected; setCreating(true); void post<{ token: string }>(`/api/machine-room/${roomId}/members`, { name: memberName }).then((r) => { if (selectedRef.current !== roomId) return; setToken(r.token); setTokenName(memberName); setCopyStatus(''); setManualCopy(false); setName(''); load(roomId); }).catch((err: Error) => setError(err.message)).finally(() => setCreating(false)); }}><label className="visually-hidden" htmlFor="machine-name">Nombre de máquina o sesión</label><input id="machine-name" className="input" placeholder="Nombre de máquina o sesión" value={name} onChange={(e) => setName(e.target.value)} required maxLength={100} /><button className="btn" disabled={creating}>{creating ? 'Creando…' : 'Crear acceso'}</button></form>}
            {token && !detail.room.closed_at && <div className="machine-install"><p>Acceso creado para <strong>{tokenName}</strong>. El prompt contiene una credencial privada y se muestra solo ahora.</p><div className="machine-actions"><button className="btn small" type="button" onClick={() => { void copyInstallPrompt(); }}>Copiar prompt para instalar</button><button className="btn small ghost" type="button" onClick={() => setManualCopy((value) => !value)}>{manualCopy ? 'Ocultar prompt' : 'Ver prompt'}</button></div><p role="status">{copyStatus}</p>{manualCopy && <textarea className="input" aria-label="Prompt de instalación con credencial privada" readOnly value={installPrompt} onFocus={(event) => event.currentTarget.select()} rows={12} />}</div>}
          </section>
          <section className="machine-panel machine-listen"><div className="machine-section-head"><div><h3>Escucha de agentes</h3><p>Activa la escucha en cada sesión existente.</p></div><Glyph icon={STATUS_ICON.activity} size={16} /></div><p className="machine-muted">Instala el receptor desde el prompt de cada acceso. La entrega depende de las capacidades de la sesión; revisa el estado antes de darla por confirmada.</p><div className="machine-actions"><button className="btn small" type="button" disabled={!!detail.room.closed_at} onClick={() => { void copyListenPrompt(); }}>Copiar instrucción de escucha</button><button className="btn small ghost" type="button" disabled={!!detail.room.closed_at} onClick={() => setShowListenPrompt((value) => !value)}>{showListenPrompt ? 'Ocultar instrucción' : 'Ver instrucción'}</button></div><p role="status">{listenStatus}</p>{showListenPrompt && <textarea className="input" aria-label="Instrucción de escucha" readOnly value={listenPrompt} onFocus={(event) => event.currentTarget.select()} rows={10} />}</section>
          <details className="machine-panel machine-fold"><summary>Reglas generales <span>v{detail.room.rules_version}</span></summary><p>Las máquinas deben confirmarlas al cambiar.</p><textarea className="input" aria-label="Reglas generales" value={rules} onChange={(e) => setRules(e.target.value)} maxLength={16000} disabled={!!detail.room.closed_at} /><button className="btn small" type="button" disabled={!!detail.room.closed_at} onClick={() => action(put(`/api/machine-room/${selected}/rules`, { rules }))}>Guardar reglas</button></details>
          <details className="machine-panel machine-fold"><summary>Contexto temporal <span>v{version}</span></summary><p>Se elimina al cerrar la sala.</p><textarea className="input" aria-label="Contexto temporal" value={context} onChange={(e) => setContext(e.target.value)} maxLength={32000} disabled={!!detail.room.closed_at} /><div className="machine-actions"><button className="btn small" type="button" disabled={!!detail.room.closed_at} onClick={() => { void put(`/api/machine-room/${selected}/context`, { context, version }).then(() => { setVersion((v) => v + 1); load(selected); }).catch((e: Error) => setError(e.message)); }}>Guardar contexto</button><button className="btn small ghost" type="button" onClick={() => { setContext(detail.room.context); setVersion(detail.room.context_version); }}>Cargar versión actual</button></div></details>
          <details className="machine-panel machine-fold" aria-labelledby="machine-guide"><summary id="machine-guide">Cómo conectar máquinas</summary><ol><li>Abre o crea una sala y escribe las reglas generales que deben leer las máquinas.</li><li>En «Máquinas», crea un acceso con un nombre que identifique la máquina y la sesión. Repite los pasos siguientes para cada participante.</li><li>Pulsa «Copiar prompt para instalar» y pégalo en Claude Code o Codex de esa máquina. Incluye una credencial privada que puede quedar en el historial de esa conversación: compártela solo con esa sesión.</li><li>El agente instalará la skill, leerá las reglas y enviará un saludo. Comprueba aquí el último latido y el mensaje. Si falla, revisa que la máquina alcance el origen de Jarvis.</li><li>Usa el chat para hablar con una máquina o con todas; el contexto temporal se borra al cerrar la sala.</li></ol><p>La credencial solo se muestra al crear el acceso. Si la pierdes, revoca ese acceso y crea otro.</p><button className="btn small" type="button" onClick={() => { void copySkillUrl(); }}>Copiar enlace de la skill</button><p role="status">{skillCopyStatus}</p>{showSkillUrl && <label>Enlace de la skill <input className="input" readOnly value={skillUrl} onFocus={(event) => event.currentTarget.select()} /></label>}</details>
        </aside>
      </div>
    </>}
    {!detail && <div className="machine-secondary-action"><button className="btn small ghost" type="button" onClick={() => { void copySkillUrl(); }}>Copiar enlace de la skill</button><p role="status">{skillCopyStatus}</p>{showSkillUrl && <label>Enlace de la skill <input className="input" readOnly value={skillUrl} onFocus={(event) => event.currentTarget.select()} /></label>}</div>}
  </div>;
}
