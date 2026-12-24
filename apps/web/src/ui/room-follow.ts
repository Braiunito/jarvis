import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react';

type RoomMessage = { seq: number; sender: string };

export function readRoomCursor(roomId: string): number | null {
  if (!roomId) return null;
  try {
    const stored = window.localStorage.getItem(`jarvis.room.last-read.${roomId}`);
    return stored !== null && /^\d+$/.test(stored) && Number.isSafeInteger(Number(stored)) ? Number(stored) : null;
  } catch { return null; }
}

/** La lectura se registra por sala y navegador, solo al mostrar mensajes en pantalla. */
export function useRoomFollow(roomId: string, messages: RoomMessage[], historyReady = true, historyEpoch = 0): {
  messagesRef: RefObject<HTMLDivElement | null>;
  unread: number;
  onScroll: () => void;
  showLatest: () => void;
} {
  const messagesRef = useRef<HTMLDivElement>(null);
  const room = useRef('');
  const initialized = useRef(false);
  const following = useRef(true);
  const lastRead = useRef<number | null>(null);
  const [readVersion, setReadVersion] = useState(0);

  const markRead = useCallback((seq: number): void => {
    if (!room.current || (lastRead.current !== null && seq <= lastRead.current)) return;
    lastRead.current = seq;
    try { window.localStorage.setItem(`jarvis.room.last-read.${room.current}`, String(seq)); } catch { /* Sigue funcionando durante esta visita. */ }
    setReadVersion((value) => value + 1);
  }, []);

  const markVisible = useCallback((): void => {
    const panel = messagesRef.current;
    // Detrás de otra cosa no se está leyendo: ni con la pestaña escondida ni con los participantes delante.
    if (!panel || panel.clientHeight <= 0 || document.visibilityState === 'hidden' || panel.closest('[hidden]')) return;
    const bounds = panel.getBoundingClientRect();
    let last = lastRead.current ?? 0;
    for (const element of panel.querySelectorAll<HTMLElement>('[data-room-seq]')) {
      const rect = element.getBoundingClientRect();
      if (rect.bottom > bounds.top && rect.top < bounds.bottom) last = Math.max(last, Number(element.dataset.roomSeq));
    }
    if (last > 0) markRead(last);
  }, [markRead]);

  useLayoutEffect(() => {
    if (room.current === roomId) return;
    room.current = roomId;
    initialized.current = false;
    following.current = true;
    lastRead.current = readRoomCursor(roomId);
    setReadVersion((value) => value + 1);
  }, [roomId]);

  useLayoutEffect(() => { initialized.current = false; }, [historyEpoch]);

  useLayoutEffect(() => {
    const panel = messagesRef.current;
    if (!historyReady) { initialized.current = false; return; }
    if (!panel || !roomId || room.current !== roomId) return;
    if (!initialized.current) {
      initialized.current = true;
      const firstUnread = lastRead.current === null ? undefined : messages.find((message) => message.seq > lastRead.current! && message.sender !== 'user');
      const anchor = firstUnread ? panel.querySelector<HTMLElement>(`[data-room-seq="${firstUnread.seq}"]`) : null;
      if (anchor) {
        panel.scrollTop += anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top;
        following.current = false;
      } else {
        panel.scrollTop = panel.scrollHeight;
        following.current = true;
      }
      markVisible();
      return;
    }
    if (following.current) panel.scrollTop = panel.scrollHeight;
    markVisible();
  }, [roomId, messages, markVisible, historyReady, historyEpoch]);

  const onScroll = useCallback((): void => {
    const panel = messagesRef.current;
    if (!panel || !initialized.current || !historyReady) return;
    following.current = panel.scrollHeight - panel.scrollTop - panel.clientHeight < 80;
    markVisible();
  }, [markVisible, historyReady]);

  const showLatest = useCallback((): void => {
    const panel = messagesRef.current;
    if (!panel || !historyReady) return;
    panel.scrollTop = panel.scrollHeight;
    following.current = true;
    markVisible();
  }, [markVisible, historyReady]);

  // Al expandir el chat, los mensajes que entran en el área visible cuentan como vistos.
  useLayoutEffect(() => {
    const panel = messagesRef.current;
    if (!panel || !historyReady || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (!initialized.current) return;
      if (following.current) panel.scrollTop = panel.scrollHeight;
      markVisible();
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, [roomId, historyReady, markVisible]);

  // Al recuperar el foco, solo se registran los mensajes visibles, no los del final oculto.
  useLayoutEffect(() => {
    const visible = (): void => { if (historyReady && initialized.current) markVisible(); };
    window.addEventListener('focus', visible);
    document.addEventListener('visibilitychange', visible);
    return () => { window.removeEventListener('focus', visible); document.removeEventListener('visibilitychange', visible); };
  }, [markVisible, historyReady]);

  void readVersion;
  const unread = !historyReady || lastRead.current === null ? 0 : messages.filter((message) => message.sender !== 'user' && message.seq > lastRead.current!).length;
  return { messagesRef, unread, onScroll, showLatest };
}
