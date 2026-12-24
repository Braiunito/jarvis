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
/** Cerrado del todo, cada cuánto se prueba otra vez: mientras tanto se sondea. */
const RETRY_MS = 15_000;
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
    let retry: number | undefined;
    const connect = (): void => {
      try { source = new EventSource(streamUrl); } catch { setState('polling'); return; }
      const own = source;
      own.onopen = () => { window.clearTimeout(giveUp); setState('live'); };
      own.onerror = () => {
        window.clearTimeout(giveUp);
        // Con una respuesta de error el navegador cierra el flujo y no insiste: hay que abrir otro.
        if (own.readyState === 2) { setState('polling'); window.clearTimeout(retry); retry = window.setTimeout(connect, RETRY_MS); return; }
        setState('connecting');
        giveUp = window.setTimeout(() => setState((current) => (current === 'live' ? current : 'polling')), 10_000);
      };
      for (const name of WATCHED) own.addEventListener(name, schedule);
    };
    setState('connecting');
    connect();
    return () => { window.clearTimeout(timer); window.clearTimeout(giveUp); window.clearTimeout(retry); source?.close(); };
  }, [streamUrl]);

  return { state, pollMs: state === 'live' ? SLOW_MS : FAST_MS };
}
