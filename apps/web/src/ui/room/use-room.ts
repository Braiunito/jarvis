/**
 * Lo que se sabe de una sala, al día.
 *
 * El flujo en vivo sólo avisa de que algo cambió; aquí se vuelve a leer y se junta con lo que ya
 * había, sin repetir mensajes y sin dejar huecos si se estuvo fuera un rato. Quien lo usa va con
 * `key` por sala: cambiar de sala es empezar de cero.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { get } from '../../api/client.js';
import { readRoomCursor } from '../room-follow.js';
import { roomError } from './format.js';
import type { Detail } from './types.js';
import { useRoomLive, type LiveState } from './use-room-live.js';

/** Lo que no cambió conserva su identidad: así no se vuelve a pintar toda la conversación. */
const keep = <T,>(before: T | undefined, now: T): T => (before !== undefined && JSON.stringify(before) === JSON.stringify(now) ? before : now);

export function mergeRoomDetail(previous: Detail | null, incoming: Detail): Detail {
  if (!previous || previous.room.id !== incoming.room.id) return incoming;
  const messages = new Map(previous.messages.map((message) => [message.seq, message]));
  for (const message of incoming.messages) messages.set(message.seq, keep(messages.get(message.seq), message));
  const receipts = new Map((previous.receipts ?? []).map((receipt) => [`${receipt.message_seq}:${receipt.member_id}`, receipt]));
  for (const receipt of incoming.receipts ?? []) receipts.set(`${receipt.message_seq}:${receipt.member_id}`, receipt);
  return {
    ...previous, ...incoming,
    room: keep(previous.room, incoming.room), members: keep(previous.members, incoming.members),
    messages: [...messages.values()].sort((a, b) => a.seq - b.seq), receipts: [...receipts.values()],
  };
}

export interface RoomData {
  detail: Detail | null;
  /** Ya se cargó todo lo que quedaba sin leer: se puede situar la vista. */
  ready: boolean;
  /** Sube cada vez que hubo que rellenar un hueco y hay que volver a situarla. */
  epoch: number;
  live: LiveState;
  /** Dos lecturas seguidas fallaron: lo que se ve puede no ser lo último. */
  stale: string;
  refreshedAt: number;
  error: string;
  setError: (message: string) => void;
  reload: () => void;
  olderAvailable: boolean;
  loadingOlder: boolean;
  loadOlder: (beforeMerge: () => void) => void;
  highlight: number | null;
  setHighlight: (seq: number | null) => void;
  /** Trae la página donde está un mensaje y lo señala. */
  reveal: (seq: number) => void;
}

export function useRoom(id: string): RoomData {
  const base = `/api/machine-room/${encodeURIComponent(id)}`;
  const [detail, setDetail] = useState<Detail | null>(null);
  const [ready, setReady] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const [olderAvailable, setOlderAvailable] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [highlight, setHighlight] = useState<number | null>(null);
  const [error, setError] = useState('');
  const [stale, setStale] = useState('');
  const [refreshedAt, setRefreshedAt] = useState(Date.now());
  const alive = useRef(true);
  const loaded = useRef(false);
  const busy = useRef(false);
  const again = useRef(false);
  const failures = useRef(0);
  const newest = useRef(0);
  const retry = useRef<() => void>(() => undefined);

  const fresh = (): void => { failures.current = 0; setStale(''); setRefreshedAt(Date.now()); };
  const page = useCallback(async (query = ''): Promise<Detail | null> => {
    const result = await get<Detail>(`${base}${query}`);
    return alive.current ? result : null;
  }, [base]);
  const before = useCallback(async (from: Detail): Promise<Detail | null> => {
    const seq = from.messages[0]!.seq;
    const older = await page(`?before=${seq}`);
    if (older?.messages.some((message) => message.seq >= seq)) throw new Error('La página de historial no avanzó.');
    return older;
  }, [page]);

  const refresh = useCallback(async (): Promise<void> => {
    // Un aviso que llega a media lectura no se pierde: esa lectura pudo salir antes que él.
    if (busy.current) { again.current = true; return; }
    busy.current = true;
    let bridging = false;
    try {
      let next = await page();
      if (!next) return;
      const latest = next;
      const pages = [next];
      // Si se estuvo fuera más de una página, se rellena el hueco antes de enseñar lo último.
      while (newest.current > 0 && next.has_older && next.messages.length > 0 && next.messages[0]!.seq > newest.current) {
        if (!bridging) { bridging = true; setReady(false); setEpoch((value) => value + 1); }
        next = await before(next);
        if (!next) return;
        pages.push(next);
      }
      setDetail((previous) => pages.reduce<Detail | null>((merged, one) => mergeRoomDetail(merged, one), previous));
      newest.current = Math.max(newest.current, latest.messages.at(-1)?.seq ?? 0);
      fresh();
    } catch (e) {
      if (!alive.current) return;
      failures.current += 1;
      if (failures.current >= 2) setStale(`${roomError('No se pudo actualizar la sala', e)} Se intentará de nuevo.`);
    } finally {
      busy.current = false;
      if (alive.current) {
        if (bridging) setReady(true);
        if (again.current) { again.current = false; void refresh(); }
      }
    }
  }, [page, before]);

  useEffect(() => {
    alive.current = true;
    loaded.current = false;
    const open = async (): Promise<void> => {
      if (busy.current) return;
      busy.current = true;
      try {
        // Un enlace a un mensaje (desde una alerta) abre la ventana que lo contiene, aunque ya sea viejo.
        const target = new URLSearchParams(window.location.search).get('message');
        const around = target && /^\d+$/.test(target) ? `?around=${target}` : '';
        const first = await page(around);
        if (!first) return;
        let next = first;
        const newestSeq = first.messages.at(-1)?.seq ?? 0;
        setDetail((previous) => mergeRoomDetail(previous, first));
        setOlderAvailable(Boolean(next.has_older));
        const cursor = readRoomCursor(id);
        while (!around && cursor !== null && next.has_older && next.messages.length > 0 && next.messages[0]!.seq > cursor) {
          const older = await before(next);
          if (!older) return;
          next = older;
          setDetail((previous) => mergeRoomDetail(previous, older));
          setOlderAvailable(Boolean(older.has_older));
        }
        newest.current = newestSeq;
        loaded.current = true;
        setReady(true);
        fresh();
        if (around) setHighlight(Number(target));
      } catch (e) {
        if (alive.current) setStale(`${roomError('No se pudo cargar la sala', e)} Se intentará de nuevo.`);
      } finally { busy.current = false; }
    };
    retry.current = () => { if (loaded.current) void refresh(); else void open(); };
    void open();
    return () => { alive.current = false; };
  }, [id, page, before, refresh]);

  // En vivo: el flujo avisa y se vuelve a leer; sin flujo, o como red de seguridad, se sondea.
  const { state: live, pollMs } = useRoomLive(`${base}/stream`, () => { if (loaded.current) void refresh(); }, () => undefined);
  useEffect(() => {
    const timer = window.setInterval(() => retry.current(), pollMs);
    return () => window.clearInterval(timer);
  }, [pollMs]);

  const loadOlder = (beforeMerge: () => void): void => {
    if (!detail?.messages.length || loadingOlder) return;
    setLoadingOlder(true);
    void before(detail).then((older) => {
      if (!older) return;
      beforeMerge();
      setDetail((previous) => (previous ? mergeRoomDetail(previous, older) : previous));
      setOlderAvailable(Boolean(older.has_older));
    }).catch((e: unknown) => setError(roomError('No se pudieron cargar los mensajes anteriores', e))).finally(() => setLoadingOlder(false));
  };
  const reveal = useCallback((seq: number): void => {
    void page(`?around=${seq}`).then((found) => {
      if (!found) return;
      setDetail((previous) => (previous ? mergeRoomDetail(previous, found) : previous));
      setHighlight(seq);
    }).catch((e: unknown) => setError(roomError('No se pudo abrir el mensaje original', e)));
  }, [page]);

  return { detail, ready, epoch, live, stale, refreshedAt, error, setError, reload: useCallback(() => retry.current(), []), olderAvailable, loadingOlder, loadOlder, highlight, setHighlight, reveal };
}
