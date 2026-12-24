/**
 * La sala de máquinas: varios agentes, en varias máquinas, hablando entre ellos y contigo.
 *
 * Aquí, la lista de salas. Cada fila dice lo que importa antes de entrar: si alguien espera tu
 * permiso, si hay algo nuevo y cuándo se movió por última vez.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { post } from '../api/client.js';
import { navigate, useRoute } from '../router.js';
import { Empty, Link, Loading, relativeTime } from '../ui/bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON } from '../ui/icons.jsx';
import { fullTime, roomError, roomName } from '../ui/room/format.js';
import { Problem } from '../ui/room/problem.jsx';
import { closeRoom, deleteRoom, renameRoom, type Outcome } from '../ui/room/room-actions.js';
import { RoomView } from '../ui/room/room-view.jsx';
import type { Room } from '../ui/room/types.js';
import { roomBadges, useRoomList } from '../ui/room/use-room-list.js';
import { Sheet } from '../ui/sheet.jsx';
import { TopBar } from '../ui/top-bar.jsx';

export function MachineRoomScreen(): JSX.Element {
  const { segments, query } = useRoute();
  const id = segments[0] === 'machine-room' ? segments[1] : undefined;
  return id ? <RoomView key={id} id={id} linked={query.get('message')} panel={query.get('panel') === 'info'} /> : <RoomList />;
}

function RoomList(): JSX.Element {
  const [query, setQuery] = useState('');
  const { list, loaded, error: listError, reload, remove, moreClosed, loadingMore } = useRoomList(query);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [chosen, setChosen] = useState<Room | null>(null);
  const [help, setHelp] = useState(false);

  const create = (): void => {
    if (creating) return;
    setCreating(true);
    void post<{ room: Room }>('/api/machine-room').then((made) => navigate(`/machine-room/${encodeURIComponent(made.room.id)}`), (e: unknown) => { setError(roomError('No se pudo crear la sala', e)); setCreating(false); });
  };
  const act = async (work: Promise<Outcome>, done: () => void): Promise<void> => {
    setChosen(null);
    const outcome = await work;
    if (outcome === true) { setError(''); done(); } else if (outcome) setError(outcome);
  };
  const empty = loaded && list.openTotal + list.closedTotal === 0 && !query;
  const group = (title: string, rooms: Room[], total: number, more?: JSX.Element): JSX.Element | null => (rooms.length === 0 && !query ? null : (
    <section className="room-group" aria-label={title}>
      <h2 className="band">{title} <span className="faint num" aria-label={`${total} en total`}>{total}</span></h2>
      {rooms.length === 0 ? <p className="muted room-none">Ninguna coincide.</p> : <ul className="lines">{rooms.map((room) => <RoomRow key={room.id} room={room} onMore={() => setChosen(room)} />)}</ul>}
      {more}
    </section>
  ));

  return <>
    <TopBar title="Sala" actions={<button type="button" className="btn small primary" disabled={creating} onClick={create}><Glyph icon={ACTION_ICON.new} size={16} />{creating ? 'Creando…' : 'Nueva sala'}</button>}>
      {empty ? null : <div className="search-row room-search"><Glyph icon={ACTION_ICON.search} size={16} className="search-glyph" />
        <input type="search" className="input" placeholder="Nombre, máquina…" aria-label="Buscar salas" value={query} onChange={(event) => setQuery(event.target.value)} /></div>}
    </TopBar>
    <div className="page narrow rooms">
      <Problem text={error || listError} {...(error ? { onClose: () => setError('') } : {})} />
      {!loaded && !listError ? <Loading rows={4} label="Buscando salas…" /> : null}
      {empty ? <Empty icon={NAV_ICON.room} title="Todavía no hay salas" hint="Una sala junta a agentes de varias máquinas: hablan entre ellos, acuerdan reglas y te piden permiso cuando hace falta." action={<button type="button" className="btn primary" onClick={create}><Glyph icon={ACTION_ICON.new} />Crear la primera</button>} /> : null}
      {loaded && !empty ? <>
        {group('Abiertas', list.open, list.openTotal)}
        {group('Cerradas', list.closed, list.closedTotal, list.closed.length < list.closedTotal ? <button type="button" className="btn small" disabled={loadingMore} onClick={moreClosed}>{loadingMore ? 'Cargando…' : `Ver más (${list.closedTotal - list.closed.length})`}</button> : undefined)}
      </> : null}
      <button type="button" className="btn small ghost room-help" onClick={() => setHelp(true)}><Glyph icon={ACTION_ICON.info} size={16} />Cómo traer una máquina</button>
    </div>
    <Sheet open={chosen !== null} onClose={() => setChosen(null)} title={chosen ? roomName(chosen) : 'Sala'} description={chosen ? `Creada el ${fullTime(chosen.created_at)}.` : undefined}>
      {chosen ? <div className="options">
        <button type="button" className="option" onClick={() => void act(renameRoom(chosen), reload)}><Glyph icon={ACTION_ICON.rename} size={18} /><span className="option-text"><strong>Cambiar el nombre</strong></span></button>
        {chosen.closed_at ? <button type="button" className="option danger" onClick={() => void act(deleteRoom(chosen), () => { remove(chosen.id); reload(); })}><Glyph icon={ACTION_ICON.remove} size={18} /><span className="option-text"><strong>Eliminar la sala</strong><small>Con sus mensajes y accesos.</small></span></button>
          : <button type="button" className="option danger" onClick={() => void act(closeRoom(chosen), reload)}><Glyph icon={ACTION_ICON.stop} size={18} /><span className="option-text"><strong>Cerrar la sala</strong><small>Se desconectan las máquinas y se borra el contexto.</small></span></button>}
      </div> : null}
    </Sheet>
    <Sheet open={help} onClose={() => setHelp(false)} title="Cómo traer una máquina" footer={<a className="btn primary machine-skill-button" href="/api/machine-room/resources" target="_blank" rel="noopener noreferrer"><Glyph icon={ACTION_ICON.external} size={16} />Ver el instalador</a>}>
      <ol className="room-steps">
        <li>Crea una sala y escribe las reglas que deben cumplir todas.</li>
        <li>En «Máquinas», añade una por cada sesión que quieras traer.</li>
        <li>Copia su acceso y pégalo en esa sesión. El enlace es secreto: compártelo sólo con ella.</li>
        <li>El agente instala el cliente, entra, lee las reglas y se queda escuchando. Aquí ves cuándo se conecta y si deja de recibir.</li>
      </ol>
    </Sheet>
  </>;
}

function RoomRow({ room, onMore }: { room: Room; onMore: () => void }): JSX.Element {
  const { unread, important } = roomBadges(room);
  const waiting = room.pending_approvals ?? 0;
  const closed = Boolean(room.closed_at);
  return <li className="room-row">
    <Link to={`/machine-room/${encodeURIComponent(room.id)}`} className="line list-open">
      <span className={`room-badge ${closed ? 'closed' : ''}`}><Glyph icon={NAV_ICON.room} size={18} />{unread && !closed ? <i className="dot" /> : null}</span>
      <span className="line-text"><strong className="truncate">{roomName(room)}</strong>
        <small className="truncate">{relativeTime(room.activity ?? room.last_activity_at ?? room.created_at)}{room.participants === undefined ? '' : `, ${room.participants} ${room.participants === 1 ? 'máquina' : 'máquinas'}`}{unread && !closed ? <span className="visually-hidden">, mensajes nuevos</span> : null}</small></span>
      <span className="room-tags">
        {waiting > 0 ? <span className="badge danger">{waiting === 1 ? 'Espera tu permiso' : `${waiting} esperan tu permiso`}</span> : important && !closed ? <span className="badge warn">Importante</span> : null}
        {(room.open_proposals ?? 0) > 0 ? <span className="badge">{room.open_proposals} {room.open_proposals === 1 ? 'acuerdo' : 'acuerdos'}</span> : null}
      </span>
    </Link>
    <button type="button" className="icon-btn" aria-label={`Opciones de ${roomName(room)}`} aria-haspopup="dialog" onClick={onMore}><Glyph icon={ACTION_ICON.more} size={18} /></button>
  </li>;
}
