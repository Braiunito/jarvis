import { useEffect, useRef, useState } from 'react';

/**
 * Mantiene viva una pantalla de la sala.
 *
 * El flujo (`EventSource`) sólo avisa de que algo cambió; quien lo usa vuelve a leer por las rutas
 * normales. Si el navegador no lo soporta, se corta o el proxy lo retiene, la pantalla sigue con el
 * sondeo de siempre: `state` dice cuál de los dos caminos está activo para poder mostrarlo.
 *
 * - `live`: el flujo está abierto; el sondeo baja a una red de seguridad lenta.
 * - `connecting`: el navegador está reconectando solo (con `Last-Event-ID`).
 * - `polling`: no hay flujo; se sondea con el intervalo rápido.
 */
export type LiveState = 'live' | 'connecting' | 'polling';
const WATCHED = ['sync', 'hello', 'resync', 'closed', 'revoked'] as const;
const SLOW_MS = 30_000;
export const FAST_MS = 3000;

export function useRoomLive(streamUrl: string | null, onChange: () => void, onPoll: () => void): { state: LiveState; pollMs: number } {
  const [state, setState] = useState<LiveState>('polling');
  const change = useRef(onChange); change.current = onChange;
  const poll = useRef(onPoll); poll.current = onPoll;

  useEffect(() => {
    if (!streamUrl || typeof EventSource === 'undefined') { setState('polling'); return undefined; }
    let source: EventSource | null = null;
    let timer: number | undefined;
    let giveUp: number | undefined;
    // Un cambio rara vez llega solo: se agrupan los avisos seguidos en una sola lectura.
    const schedule = (): void => { if (timer === undefined) timer = window.setTimeout(() => { timer = undefined; change.current(); }, 40); };
    try {
      source = new EventSource(streamUrl);
    } catch { setState('polling'); return undefined; }
    setState('connecting');
    source.onopen = () => { window.clearTimeout(giveUp); setState('live'); };
    source.onerror = () => {
      setState(source?.readyState === 2 ? 'polling' : 'connecting');
      window.clearTimeout(giveUp);
      giveUp = window.setTimeout(() => setState((current) => (current === 'live' ? current : 'polling')), 10_000);
    };
    for (const name of WATCHED) source.addEventListener(name, schedule);
    return () => { window.clearTimeout(timer); window.clearTimeout(giveUp); source?.close(); };
  }, [streamUrl]);

  return { state, pollMs: state === 'live' ? SLOW_MS : FAST_MS };
}
