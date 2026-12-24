/**
 * El stream de eventos de un run, compartido.
 *
 * `EventSource` reconecta solo y manda `Last-Event-ID`, que es exactamente el contrato del
 * servidor. El navegador deduplica por `(runId, seq)` como defensa: el servidor no debe producir
 * duplicados, pero una interfaz que los mostrara sería peor que una que los ignora.
 *
 * Hay **una** conexión por trabajo, la miren cuantos la miren: el hilo, la barra de «ahora» y la
 * lista de sesiones enseñan el mismo trabajo a la vez, y antes cada uno abría la suya. Los eventos
 * se entregan juntos una vez por fotograma: al abrir un trabajo largo llegan cientos seguidos, y
 * pintar uno a uno congelaba el teléfono varios segundos.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import type { RunEvent } from '@jarvis/contracts';

export interface RunStreamState {
  events: RunEvent[];
  connected: boolean;
  ended: boolean;
}

const EMPTY: RunStreamState = { events: [], connected: false, ended: false };

/** Cuánto se mantiene abierta la conexión sin nadie mirando: ir y volver no la reabre. */
const LINGER_MS = 4000;
/** Espera entre intentos cuando el servidor cortó de verdad: crece hasta el último. */
const RETRY_MS = [1000, 2500, 5000, 10_000, 20_000];
/** Trabajos terminados que se recuerdan: sus eventos ya no cambian. */
const REMEMBERED = 24;

interface Channel {
  state: RunStreamState;
  listeners: Set<() => void>;
  open: () => void;
  close: () => void;
  leave: number | undefined;
}

const channels = new Map<string, Channel>();

function createChannel(runId: string, client: QueryClient): Channel {
  const seen = new Set<number>();
  let source: EventSource | null = null;
  let pending: RunEvent[] = [];
  let scheduled = false;
  let failures = 0;
  let retry: number | undefined;

  const publish = (patch: Partial<RunStreamState>): void => {
    channel.state = { ...channel.state, ...patch };
    for (const listener of channel.listeners) listener();
  };
  const flush = (): void => {
    scheduled = false;
    if (!pending.length) return;
    const events = channel.state.events.concat(pending);
    pending = [];
    // Tras una reconexión pueden llegar huecos rellenados: el orden lo manda `seq`, no la llegada.
    if (events.some((event, index) => index > 0 && event.seq < events[index - 1]!.seq)) events.sort((a, b) => a.seq - b.seq);
    publish({ events });
  };
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    // En una pestaña oculta no hay fotogramas, y el trabajo sigue: ahí manda el reloj.
    if (document.hidden || typeof window.requestAnimationFrame !== 'function') window.setTimeout(flush, 60);
    else window.requestAnimationFrame(flush);
  };
  const refresh = (): void => {
    void client.invalidateQueries({ queryKey: ['run', runId] });
    void client.invalidateQueries({ queryKey: ['runs'] });
    void client.invalidateQueries({ queryKey: ['workspace'] });
  };

  const channel: Channel = {
    state: EMPTY,
    listeners: new Set(),
    leave: undefined,
    open: () => {
      window.clearTimeout(retry);
      if (source || channel.state.ended || typeof EventSource === 'undefined') return;
      source = new EventSource(`/events/runs/${runId}`);
      source.onopen = () => { failures = 0; publish({ connected: true }); };
      source.addEventListener('run.event', (message) => {
        const event = JSON.parse((message as MessageEvent<string>).data) as RunEvent;
        if (seen.has(event.seq)) return;
        seen.add(event.seq);
        pending.push(event);
        schedule();
        // Un cambio de estado se ve en el stream antes que en ninguna consulta: refrescarlo aquí
        // es lo que evita que el resto de la pantalla siga diciendo «en cola».
        if (event.type === 'run.status') refresh();
      });
      source.addEventListener('run.ended', () => {
        flush();
        source?.close();
        source = null;
        publish({ ended: true, connected: false });
        refresh();
        // Lo que se habló ya está en la sesión: el índice tarda en verlo, pero hay que preguntarle.
        void client.invalidateQueries({ queryKey: ['transcript'] });
        prune();
      });
      // Un error aquí casi siempre es una reconexión en curso: `EventSource` lo reintenta solo con
      // el último id, así que no se pinta como fallo. Pero si lo que llegó fue una respuesta de
      // error —el proxy mientras se despliega—, el navegador lo cierra y no vuelve a probar nunca.
      source.onerror = () => {
        if (channel.state.ended) return;
        publish({ connected: false });
        if (source?.readyState !== EventSource.CLOSED) return;
        source = null;
        retry = window.setTimeout(() => { if (channel.listeners.size) channel.open(); }, RETRY_MS[Math.min(failures, RETRY_MS.length - 1)]);
        failures += 1;
      };
    },
    close: () => {
      window.clearTimeout(retry);
      source?.close();
      source = null;
    },
  };
  return channel;
}

/** Los terminados que ya nadie mira se olvidan del más viejo al más nuevo. */
function prune(): void {
  const idle = [...channels].filter(([, channel]) => channel.listeners.size === 0 && channel.state.ended);
  for (const [id] of idle.slice(0, Math.max(0, idle.length - REMEMBERED))) channels.delete(id);
}

function subscribe(runId: string, client: QueryClient, listener: () => void): () => void {
  let channel = channels.get(runId);
  if (!channel) { channel = createChannel(runId, client); channels.set(runId, channel); }
  const own = channel;
  window.clearTimeout(own.leave);
  own.listeners.add(listener);
  own.open();
  return () => {
    own.listeners.delete(listener);
    if (own.listeners.size > 0) return;
    own.leave = window.setTimeout(() => {
      if (own.listeners.size > 0) return;
      own.close();
      // Sin terminar, lo recibido caduca: al volver se pide desde el principio y no falta nada.
      if (!own.state.ended && channels.get(runId) === own) channels.delete(runId);
    }, LINGER_MS);
  };
}

export function useRunStream(runId: string | null): RunStreamState {
  const client = useQueryClient();
  return useSyncExternalStore(
    useCallback((listener: () => void) => (runId ? subscribe(runId, client, listener) : () => undefined), [runId, client]),
    () => (runId ? channels.get(runId)?.state ?? EMPTY : EMPTY),
  );
}

/** Para las pruebas: cada una empieza sin nada recordado. */
export function resetRunStreams(): void {
  for (const channel of channels.values()) { window.clearTimeout(channel.leave); channel.close(); }
  channels.clear();
}
