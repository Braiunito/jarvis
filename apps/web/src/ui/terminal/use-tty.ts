/**
 * Una terminal de verdad pegada a la tmux de una máquina.
 *
 * La conversación vive al otro lado, así que perder la conexión no pierde nada: se vuelve a
 * enganchar sola. En un teléfono eso pasa a cada rato —basta con cambiar de aplicación— y hasta
 * ahora obligaba a pulsar «Reconectar» cada vez. Sólo se deja de intentar cuando la máquina dice
 * que esa terminal ya no existe.
 */
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import type { TerminalSession } from '@jarvis/contracts';
import { get } from '../../api/client.js';

export type TtyState = 'connecting' | 'connected' | 'waiting' | 'gone';

const RETRY_MS = [400, 1000, 2000, 4000, 8000, 15_000];
/** Un renglón arrastrado con el dedo. */
const LINE_PX = 18;
/** Lo que hay que arrastrar para pedirle a tmux una página de las suyas. */
const PAGE_PX = 130;

export interface Tty {
  state: TtyState;
  /** Teclear por la persona: una tecla que su teléfono no tiene. */
  press: (bytes: string) => void;
  paste: (text: string) => void;
  /** La próxima letra va con Ctrl. */
  ctrl: boolean;
  toggleCtrl: () => void;
  scroll: (action: 'up' | 'down' | 'end') => void;
  hold: (action: 'up' | 'down') => void;
  release: () => void;
  reconnect: () => void;
}

export function useTty(holder: RefObject<HTMLDivElement | null>, { host, name, fontSize }: { host: string; name: string; fontSize: number }): Tty {
  const [state, setState] = useState<TtyState>('connecting');
  const [ctrl, setCtrl] = useState(false);
  const term = useRef<Terminal | null>(null);
  const socket = useRef<WebSocket | null>(null);
  const refit = useRef<() => void>(() => undefined);
  const again = useRef<() => void>(() => undefined);
  const armed = useRef(false);
  const holding = useRef<{ wait?: number; repeat?: number }>({});
  const burst = useRef<number | undefined>(undefined);
  const size = useRef(fontSize);
  size.current = fontSize;

  const control = useCallback((message: object): void => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify(message));
  }, []);

  useEffect(() => {
    const box = holder.current;
    if (!box) return undefined;
    const terminal = new Terminal({
      fontSize: size.current,
      fontFamily: 'ui-monospace, "SF Mono", "Cascadia Mono", "JetBrains Mono", Menlo, Consolas, monospace',
      convertEol: false,
      cursorBlink: true,
      /*
       * Cuánto se recuerda aquí. Éste es el histórico que de verdad se mira: tmux sólo archiva lo
       * que se le va por arriba, y un agente que repinta su interfaz en el sitio apenas le manda
       * nada.
       */
      scrollback: 5000,
      theme: { background: '#0c1713', foreground: '#dfeae4', cursor: '#c4f0d8', cursorAccent: '#0c1713', selectionBackground: 'rgba(160, 210, 185, 0.35)' },
    });
    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(box);
    term.current = terminal;

    refit.current = () => {
      if (!box.clientWidth || !box.clientHeight) return;
      fit.fit();
      if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(JSON.stringify({ type: 'resize', cols: terminal.cols, rows: terminal.rows }));
    };
    refit.current();

    // ---- la conexión, que va y viene
    let closed = false;
    let attempt = 0;
    let timer: number | undefined;
    const connect = (): void => {
      window.clearTimeout(timer);
      if (closed || socket.current) return;
      setState((current) => (current === 'waiting' ? current : 'connecting'));
      const url = new URL('/events/terminal', window.location.href);
      url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
      url.searchParams.set('host', host);
      url.searchParams.set('name', name);
      url.searchParams.set('cols', String(terminal.cols));
      url.searchParams.set('rows', String(terminal.rows));
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      socket.current = ws;
      let since = 0;
      ws.onopen = () => { since = Date.now(); setState('connected'); refit.current(); };
      ws.onmessage = (event) => terminal.write(typeof event.data === 'string' ? event.data : new Uint8Array(event.data as ArrayBuffer));
      ws.onclose = () => {
        if (socket.current === ws) socket.current = null;
        if (closed) return;
        // Una conexión que duró es una que iba bien: se empieza a contar otra vez.
        if (since && Date.now() - since > 5000) attempt = 0;
        setState('waiting');
        const delay = RETRY_MS[Math.min(attempt, RETRY_MS.length - 1)]!;
        attempt += 1;
        void get<{ sessions: TerminalSession[] }>(`/api/terminal/sessions?host=${encodeURIComponent(host)}`)
          .then(({ sessions }) => sessions.some((session) => session.name === name), () => true)
          .then((alive) => {
            if (closed || socket.current) return;
            if (!alive) { setState('gone'); return; }
            // Con la pestaña escondida no se insiste: se vuelve en cuanto se vuelva a mirar.
            if (document.visibilityState === 'visible') timer = window.setTimeout(connect, delay);
          });
      };
    };
    again.current = () => { attempt = 0; connect(); };
    const back = (): void => { if (document.visibilityState === 'visible') again.current(); };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', back);
    connect();

    const typing = terminal.onData((data) => {
      let bytes = data;
      if (armed.current) {
        armed.current = false;
        setCtrl(false);
        const code = data.length === 1 ? data.toUpperCase().charCodeAt(0) : 0;
        if (code >= 64 && code <= 95) bytes = String.fromCharCode(code & 0x1f);
      }
      if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(bytes);
    });

    /*
     * El hueco cambia sin que cambie la ventana: se abre el teclado, se gira el teléfono, se cambia
     * la letra. Sin avisar a tmux, seguiría pintando al tamaño de antes. Los cambios llegan en
     * ráfaga; sólo interesa el tamaño en el que se queda.
     */
    let pending: number | undefined;
    const observer = new ResizeObserver(() => { window.clearTimeout(pending); pending = window.setTimeout(() => refit.current(), 80); });
    observer.observe(box);
    const drag = dragToScroll(box, (lines, page) => moveBy(terminal, box, lines, () => page && control({ type: 'scroll', action: lines < 0 ? 'up' : 'down' })));

    return () => {
      closed = true;
      window.clearTimeout(timer);
      window.clearTimeout(pending);
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('online', back);
      observer.disconnect();
      drag();
      typing.dispose();
      socket.current?.close();
      socket.current = null;
      terminal.dispose();
      term.current = null;
    };
  }, [holder, host, name, control]);

  useEffect(() => {
    if (!term.current || term.current.options.fontSize === fontSize) return;
    term.current.options.fontSize = fontSize;
    refit.current();
  }, [fontSize]);

  /**
   * Mirar hacia atrás sin escribir nada.
   *
   * Hay dos históricos: el de aquí —todo lo que tmux ha ido pintando, y que es instantáneo— y el
   * suyo, que se le pide sólo cuando el de aquí se agota.
   */
  const scroll = useCallback((action: 'up' | 'down' | 'end'): void => {
    const terminal = term.current;
    const box = holder.current;
    if (!terminal || !box) return;
    const captured = terminal.modes.mouseTrackingMode !== 'none';
    if (action === 'end') {
      terminal.scrollToBottom();
      control({ type: 'scroll', action: 'end' });
      /*
       * Si la vista desplazada es la de la aplicación de dentro, no hay un «ve al final» que
       * mandarle: se arrastra hasta abajo, espaciado para no atragantarla.
       */
      if (captured) {
        window.clearInterval(burst.current);
        let left = 30;
        burst.current = window.setInterval(() => {
          wheel(box, Math.max(120, Math.round(box.clientHeight * 0.75)));
          left -= 1;
          if (left <= 0) window.clearInterval(burst.current);
        }, 25);
      }
      return;
    }
    const sign = action === 'up' ? -1 : 1;
    if (captured) { wheel(box, sign * Math.max(120, Math.round(box.clientHeight * 0.75))); return; }
    const before = terminal.buffer.active.viewportY;
    terminal.scrollPages(sign);
    if (terminal.buffer.active.viewportY === before) control({ type: 'scroll', action });
  }, [control, holder]);

  const release = useCallback((): void => {
    window.clearTimeout(holding.current.wait);
    window.clearInterval(holding.current.repeat);
    holding.current = {};
  }, []);
  /** Un toque es un toque; mantenerlo sigue, como cualquier tecla mantenida. */
  const hold = useCallback((action: 'up' | 'down'): void => {
    release();
    scroll(action);
    holding.current.wait = window.setTimeout(() => { holding.current.repeat = window.setInterval(() => scroll(action), 90); }, 350);
  }, [release, scroll]);

  // Ningún temporizador sobrevive a la pantalla: seguiría moviendo una terminal que ya no está.
  useEffect(() => () => { release(); window.clearInterval(burst.current); }, [release]);

  const toggleCtrl = useCallback(() => { armed.current = !armed.current; setCtrl(armed.current); term.current?.focus(); }, []);
  const press = useCallback((bytes: string) => {
    if (socket.current?.readyState === WebSocket.OPEN) socket.current.send(bytes);
    armed.current = false;
    setCtrl(false);
    term.current?.focus();
  }, []);
  const paste = useCallback((text: string) => { term.current?.paste(text); term.current?.focus(); }, []);
  const reconnect = useCallback(() => again.current(), []);

  return { state, press, paste, ctrl, toggleCtrl, scroll, hold, release, reconnect };
}

/** Una rueda de ratón de verdad: cuál es su secuencia depende de lo que haya negociado la aplicación. */
function wheel(box: HTMLElement, deltaY: number): void {
  box.querySelector('.xterm-screen')?.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode: 0, bubbles: true, cancelable: true }));
}

/**
 * Mover la vista unos renglones, por el camino que toque.
 *
 * La rueda sólo se imita si la aplicación de dentro la está escuchando. Si no, xterm la traduciría
 * a flechas del cursor, y dentro de un agente eso le cambia lo que tiene escrito.
 */
function moveBy(terminal: Terminal, box: HTMLElement, lines: number, older: () => void): void {
  if (terminal.modes.mouseTrackingMode !== 'none') {
    for (let left = Math.min(6, Math.abs(lines)); left > 0; left -= 1) wheel(box, Math.sign(lines) * LINE_PX * 2);
    return;
  }
  const before = terminal.buffer.active.viewportY;
  terminal.scrollLines(lines);
  if (terminal.buffer.active.viewportY === before) older();
}

/**
 * Arrastrar con el dedo desplaza, con su inercia, como en cualquier otra pantalla del teléfono.
 *
 * Con eventos de puntero y captura, no con los de toque: xterm rehace la fila que está debajo del
 * dedo en cuanto se mueve la vista, y un toque cuyo elemento desaparece deja de avisar a los demás.
 */
export function dragToScroll(box: HTMLElement, move: (lines: number, page: boolean) => void): () => void {
  let last: { id: number; y: number; at: number } | null = null;
  let dragging = false;
  let rest = 0;
  let paged = 0;
  let speed = 0;
  let frame = 0;
  const advance = (dy: number): void => {
    rest += dy;
    paged += dy;
    const lines = Math.trunc(rest / LINE_PX);
    if (!lines) return;
    rest -= lines * LINE_PX;
    const page = Math.abs(paged) >= PAGE_PX;
    if (page) paged = 0;
    // El dedo hacia abajo trae lo anterior.
    move(-lines, page);
  };
  const start = (event: PointerEvent): void => {
    window.cancelAnimationFrame(frame);
    if (event.pointerType === 'mouse' || !event.isPrimary) return;
    dragging = false;
    rest = 0; paged = 0; speed = 0;
    last = { id: event.pointerId, y: event.clientY, at: event.timeStamp };
  };
  const drag = (event: PointerEvent): void => {
    if (!last || event.pointerId !== last.id) return;
    const dy = event.clientY - last.y;
    if (!dragging && Math.abs(dy) < 8) return;
    if (!dragging) { dragging = true; box.setPointerCapture(event.pointerId); }
    speed = dy / Math.max(1, event.timeStamp - last.at);
    last = { id: last.id, y: event.clientY, at: event.timeStamp };
    advance(dy);
  };
  const end = (event: PointerEvent): void => {
    if (!last || event.pointerId !== last.id) return;
    const flung = dragging && event.type === 'pointerup' && event.timeStamp - last.at < 60;
    last = null;
    dragging = false;
    if (!flung) return;
    let previous = performance.now();
    const glide = (now: number): void => {
      const elapsed = Math.min(40, now - previous);
      previous = now;
      speed *= 0.94 ** (elapsed / 16);
      if (Math.abs(speed) < 0.06) return;
      advance(speed * elapsed);
      frame = window.requestAnimationFrame(glide);
    };
    frame = window.requestAnimationFrame(glide);
  };
  // xterm trae su propio arrastre, que no sabe de tmux: aquí manda uno solo.
  const mine = (event: TouchEvent): void => { event.stopPropagation(); if (event.cancelable) event.preventDefault(); };
  box.addEventListener('pointerdown', start, true);
  box.addEventListener('pointermove', drag, true);
  box.addEventListener('pointerup', end, true);
  box.addEventListener('pointercancel', end, true);
  box.addEventListener('touchmove', mine, { capture: true, passive: false });
  return () => {
    window.cancelAnimationFrame(frame);
    box.removeEventListener('pointerdown', start, true);
    box.removeEventListener('pointermove', drag, true);
    box.removeEventListener('pointerup', end, true);
    box.removeEventListener('pointercancel', end, true);
    box.removeEventListener('touchmove', mine, true);
  };
}
