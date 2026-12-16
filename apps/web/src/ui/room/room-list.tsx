import { useEffect, useRef, useState, type JSX } from 'react';
import { get } from '../../api/client.js';
import { useRoomLive } from './use-room-live.js';
import type { Room, RoomList } from './types.js';

export const roomName = (room: Room): string => room.name?.trim() || `Sala ${room.id.slice(0, 8)}`;
const CLOSED_PAGE = 20;
const readCursor = (id: string): number => { try { const v = window.localStorage.getItem(`jarvis.room.last-read.${id}`); return v && /^\d+$/.test(v) ? Number(v) : 0; } catch { return 0; } };

/**
 * Lo que se ve de una sala en la lista con lo que este navegador ya leyó: hay mensajes nuevos, y si
 * alguno importante quedó sin ver. El servidor no sabe qué leíste; lo sabe este navegador.
 */
export function roomBadges(room: Room): { unread: boolean; important: boolean } {
  const read = readCursor(room.id);
  const last = room.last_seq ?? 0;
  const important = room.last_important_seq ?? 0;
  return { unread: read > 0 ? last > read : (room.message_count ?? 0) > 0, important: important > 0 && important > read };
}

/**
 * La lista de salas: «Abiertas» arriba y «Cerradas» debajo, cada una con su contador y su paginación,
 * ordenadas por última actividad significativa (no cuentan consultas, latidos ni recibos).
 * Se actualiza en vivo con el flujo del operador y, sin él, por sondeo.
 */
export function useRoomList(query: string): { list: RoomList; error: string; reload: () => void; remove: (id: string) => void; moreClosed: () => void; loadingMore: boolean; live: string } {
  const [list, setList] = useState<RoomList>({ open: [], closed: [], openTotal: 0, closedTotal: 0 });
  const [error, setError] = useState('');
  const [loadingMore, setLoadingMore] = useState(false);
  const closedLoaded = useRef(CLOSED_PAGE);
  const latest = useRef(query); latest.current = query;
  const reload = (): void => {
    const asked = query;
    const search = asked.trim() ? `&q=${encodeURIComponent(asked.trim())}` : '';
    void get<{ rooms?: Room[]; open?: Room[]; closed?: Room[]; open_total?: number; closed_total?: number }>(`/api/machine-room?status=all&limit=${Math.max(CLOSED_PAGE, closedLoaded.current)}${search}`).then((r) => {
      if (latest.current !== asked) return; // una respuesta tardía de otra búsqueda no pisa la actual
      const all = r.rooms ?? [];
      const open = r.open ?? all.filter((room) => !room.closed_at);
      const closed = r.closed ?? all.filter((room) => room.closed_at);
      setList({ open, closed, openTotal: r.open_total ?? open.length, closedTotal: r.closed_total ?? closed.length });
      setError('');
    }).catch(() => setError('No se pudo cargar la lista de salas.'));
  };
  const reloadRef = useRef(reload); reloadRef.current = reload;
  const { state, pollMs } = useRoomLive('/api/machine-room/stream', () => reloadRef.current(), () => reloadRef.current());
  useEffect(() => { closedLoaded.current = CLOSED_PAGE; reload(); }, [query]);
  useEffect(() => { const timer = window.setInterval(() => reloadRef.current(), Math.max(pollMs, 10_000)); return () => window.clearInterval(timer); }, [pollMs]);
  /** Quitar una sala borrada sin esperar: el servidor no avisa de lo que ya no existe. */
  const remove = (id: string): void => setList((previous) => ({ open: previous.open.filter((r) => r.id !== id), closed: previous.closed.filter((r) => r.id !== id), openTotal: previous.open.some((r) => r.id === id) ? previous.openTotal - 1 : previous.openTotal, closedTotal: previous.closed.some((r) => r.id === id) ? previous.closedTotal - 1 : previous.closedTotal }));
  const moreClosed = (): void => {
    setLoadingMore(true);
    closedLoaded.current += CLOSED_PAGE;
    const search = query.trim() ? `&q=${encodeURIComponent(query.trim())}` : '';
    void get<{ closed?: Room[]; closed_total?: number }>(`/api/machine-room?status=closed&limit=${CLOSED_PAGE}&offset=${list.closed.length}${search}`).then((r) => {
      setList((previous) => ({ ...previous, closed: [...previous.closed, ...(r.closed ?? []).filter((room) => !previous.closed.some((known) => known.id === room.id))], closedTotal: r.closed_total ?? previous.closedTotal }));
    }).catch(() => setError('No se pudo cargar más salas cerradas.')).finally(() => setLoadingMore(false));
  };
  return { list, error, reload, remove, moreClosed, loadingMore, live: state };
}

export function GroupHeader({ title, count, total }: { title: string; count: number; total: number }): JSX.Element {
  return <div className="machine-section-head"><div><h3>{title}</h3></div><span className="machine-counter" aria-label={`${total} ${title.toLowerCase()}`}>{total}{count < total ? ` · ${count} a la vista` : ''}</span></div>;
}
