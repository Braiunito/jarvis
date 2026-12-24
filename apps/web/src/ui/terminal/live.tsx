/**
 * La terminal abierta: la pantalla entera es suya.
 *
 * Arriba, qué es y si está conectada; en medio, el TTY; abajo, en el teléfono, las teclas que su
 * teclado no tiene. Con el teclado virtual abierto todo encoge a lo que queda a la vista.
 */
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../api/client.js';
import { useAnnounceOnChange } from '../announce.jsx';
import { ErrorNote, Link, Loading, useCopy } from '../bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, type LucideIcon } from '../icons.jsx';
import { matches, PHONE } from '../media.js';
import { askText, Sheet } from '../sheet.jsx';
import { TopBar } from '../top-bar.jsx';
import { useVisibleHeight } from '../use-visible-height.js';
import { useTty, type Tty, type TtyState } from './use-tty.js';

const SIZE_KEY = 'jarvis.tty.size';
const clampSize = (value: number): number => Math.min(20, Math.max(9, value));
const readSize = (): number => {
  try { const saved = Number(window.localStorage.getItem(SIZE_KEY)); if (saved) return clampSize(saved); } catch { /* Sin memoria: el tamaño de siempre. */ }
  return matches(PHONE) ? 12 : 13;
};

const STATE: Record<TtyState, { name: string; tone: string }> = {
  connecting: { name: 'conectando…', tone: '' },
  connected: { name: 'conectada', tone: 'ok' },
  waiting: { name: 'volviendo a conectar…', tone: 'warn' },
  gone: { name: 'ya no existe', tone: 'danger' },
};

/** Las teclas que un teléfono no tiene y una terminal necesita, por lo que se usan con un agente. */
const KEYS: Array<{ label: string; bytes: string; name?: string; icon?: LucideIcon }> = [
  { label: 'Esc', bytes: '\u001b' },
  { label: 'Tab', bytes: '\t' },
  { label: 'Mayús Tab', bytes: '\u001b[Z' },
  { label: 'Arriba', bytes: '\u001b[A', icon: ACTION_ICON.scrollUp },
  { label: 'Abajo', bytes: '\u001b[B', icon: ACTION_ICON.scrollDown },
  { label: 'Izquierda', bytes: '\u001b[D', icon: ACTION_ICON.collapse },
  { label: 'Derecha', bytes: '\u001b[C', icon: ACTION_ICON.chevron },
  { label: 'Enter', bytes: '\r' },
  { label: 'Ctrl C', bytes: '\u0003' },
];

export function LiveTerminal({ host, name, title, from, onKill, killing, isRun }: {
  host: string;
  name: string;
  title: string;
  /** La conversación desde la que se abrió. */
  from: string | null;
  onKill: () => void;
  killing: boolean;
  isRun: boolean;
}): JSX.Element {
  const holder = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState(readSize);
  const [options, setOptions] = useState(false);
  const [text, setText] = useState(false);
  const tty = useTty(holder, { host, name, fontSize: size });
  useVisibleHeight();
  const state = STATE[tty.state];

  // Conectarse y perder la conexión son transiciones que hay que oír, no adivinar mirando.
  useAnnounceOnChange(tty.state, (value) => (value === 'connected' ? `Terminal conectada a ${host}.`
    : value === 'waiting' ? 'Se perdió la conexión. La terminal sigue viva en la máquina; se vuelve a conectar sola.'
      : value === 'gone' ? 'Esta terminal ya no existe en la máquina.' : null));

  const resize = (by: number): void => {
    const next = clampSize(size + by);
    setSize(next);
    try { window.localStorage.setItem(SIZE_KEY, String(next)); } catch { /* Vale para esta vez. */ }
  };
  const back = from ? { to: `/w/${from}`, label: 'Volver a la conversación' } : { to: '/terminal', label: 'Volver a Terminal' };

  return (
    <div className="tty">
      <TopBar title={title} documentTitle={`Terminal: ${title}`} tools={false} back={back}
        subtitle={<><span className={`tty-state ${state.tone}`}>{state.name}</span> en <strong>{host}</strong></>}
        actions={<>
          <HoldButton tty={tty} action="up" icon={ACTION_ICON.scrollUp} label="Subir en el historial de la sesión" />
          <HoldButton tty={tty} action="down" icon={ACTION_ICON.scrollDown} label="Bajar en el historial de la sesión" />
          <button type="button" className="icon-btn" aria-label="Volver al final de la sesión" title="Volver a lo que está pasando ahora" onClick={() => tty.scroll('end')}><Glyph icon={ACTION_ICON.scrollEnd} size={19} /></button>
          <button type="button" className="icon-btn" aria-label="Opciones de la terminal" title="Opciones de la terminal" aria-haspopup="dialog" onClick={() => setOptions(true)}><Glyph icon={ACTION_ICON.more} size={20} /></button>
        </>} />
      <div className="terminal-host" ref={holder} />
      {tty.state === 'gone' ? (
        <div className="tty-over"><p><strong>Esta terminal se cerró</strong></p><p>Lo que corría dentro terminó o alguien la cerró en {host}.</p><Link to="/terminal" className="btn primary">Ver las demás</Link></div>
      ) : tty.state === 'waiting' ? (
        <div className="tty-lost" role="status"><span>Sin conexión. Sigue viva en {host}.</span><button type="button" className="btn small" onClick={tty.reconnect}>Reconectar</button></div>
      ) : null}
      <Keys tty={tty} />

      <Sheet open={options} onClose={() => setOptions(false)} title={title} description={<span className="mono">{name}</span>}>
        <div className="spread"><span className="field-label">Tamaño de la letra</span>
          <span className="stepper"><button type="button" className="icon-btn" aria-label="Letra más pequeña" disabled={size <= 9} onClick={() => resize(-1)}>A<small>−</small></button><output className="num">{size}</output><button type="button" className="icon-btn" aria-label="Letra más grande" disabled={size >= 20} onClick={() => resize(1)}>A<small>+</small></button></span></div>
        <div className="options">
          {from ? <Link to={`/w/${from}`} className="option"><Glyph icon={NAV_ICON.sessions} size={18} /><span className="option-text"><strong>Ir a la conversación</strong><small>La terminal se queda abierta.</small></span></Link> : null}
          <button type="button" className="option" onClick={() => { setOptions(false); setText(true); }}><Glyph icon={ACTION_ICON.copy} size={18} /><span className="option-text"><strong>Ver como texto</strong><small>Para seleccionar y copiar lo que hay en pantalla.</small></span></button>
          {document.fullscreenEnabled ? <button type="button" className="option" onClick={() => { setOptions(false); toggleFullscreen(); }}><Glyph icon={document.fullscreenElement ? ACTION_ICON.exitFullscreen : ACTION_ICON.fullscreen} size={18} /><span className="option-text"><strong>{document.fullscreenElement ? 'Salir de pantalla completa' : 'Pantalla completa'}</strong></span></button> : null}
          {/* La consola de un trabajo no se cierra desde aquí: dejaría al agente suelto. Se para el trabajo. */}
          {isRun ? null : <button type="button" className="option danger" disabled={killing} onClick={() => { setOptions(false); onKill(); }}><Glyph icon={ACTION_ICON.stop} size={18} /><span className="option-text"><strong>Cerrar la terminal</strong><small>Se para lo que esté corriendo dentro.</small></span></button>}
        </div>
      </Sheet>
      <Screenshot open={text} onClose={() => setText(false)} host={host} name={name} />
    </div>
  );
}

function toggleFullscreen(): void {
  if (document.fullscreenElement) void document.exitFullscreen().catch(() => undefined);
  else void document.querySelector('.tty')?.requestFullscreen().catch(() => undefined);
}

/**
 * Subir y bajar: un toque es una pantalla y mantenerlo sigue. `pointerdown` empieza y `click` sólo
 * actúa si vino del teclado (`detail === 0`); si no, un toque contaría dos veces.
 */
function HoldButton({ tty, action, icon, label }: { tty: Tty; action: 'up' | 'down'; icon: LucideIcon; label: string }): JSX.Element {
  return (
    <button type="button" className="icon-btn" aria-label={label} title={`${label}. Mantenlo pulsado para seguir`}
      onPointerDown={(event) => { if (event.button !== 0) return; event.preventDefault(); tty.hold(action); }}
      onPointerUp={tty.release} onPointerLeave={tty.release} onPointerCancel={tty.release}
      onClick={(event) => { if (event.detail === 0) tty.scroll(action); }}><Glyph icon={icon} size={19} /></button>
  );
}

function Keys({ tty }: { tty: Tty }): JSX.Element {
  // Tocar una tecla no le quita el foco a la terminal: si se lo quitara, el teclado se escondería.
  const keep = (event: ReactPointerEvent): void => event.preventDefault();
  const paste = async (): Promise<void> => {
    let clip: string | null = null;
    try { clip = await navigator.clipboard.readText(); } catch { /* Sin permiso para leerlo: se pega a mano. */ }
    clip ??= await askText({ title: 'Pegar en la terminal', label: 'Lo que quieres pegar', confirm: 'Pegar' });
    if (clip) tty.paste(clip);
  };
  return (
    <div className="mobile-keys" role="group" aria-label="Teclas">
      {KEYS.slice(0, 2).map(key)}
      <button type="button" aria-pressed={tty.ctrl} title="La siguiente letra va con Ctrl" onPointerDown={keep} onClick={tty.toggleCtrl}>Ctrl</button>
      {KEYS.slice(2).map(key)}
      <button type="button" onPointerDown={keep} onClick={() => void paste()}>Pegar</button>
    </div>
  );
  function key({ label, bytes, icon }: (typeof KEYS)[number]): JSX.Element {
    return <button key={label} type="button" onPointerDown={keep} onClick={() => tty.press(bytes)} {...(icon ? { 'aria-label': label } : {})}>{icon ? <Glyph icon={icon} size={18} /> : label}</button>;
  }
}

/** Lo que hay en la terminal, como texto: en un teléfono no hay otra forma de copiarlo. */
function Screenshot({ open, onClose, host, name }: { open: boolean; onClose: () => void; host: string; name: string }): JSX.Element {
  const [copied, copy] = useCopy();
  const capture = useQuery({
    queryKey: ['terminal-text', host, name],
    queryFn: () => get<{ text: string }>(`/api/terminal/capture?host=${encodeURIComponent(host)}&name=${encodeURIComponent(name)}&lines=400`),
    enabled: open, staleTime: 0, gcTime: 0,
  });
  // eslint-disable-next-line no-control-regex -- los colores de la terminal empiezan justo por ese carácter
  const text = (capture.data?.text ?? '').replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/[ \t]+$/gm, '').trim();
  const end = useRef<HTMLPreElement>(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'end' }); }, [text]);
  return (
    <Sheet open={open} onClose={onClose} title="La terminal, como texto" className="wide" actions={text ? <button type="button" className="btn small ghost" onClick={() => copy(text)}><Glyph icon={copied ? ACTION_ICON.approve : ACTION_ICON.copy} size={15} />{copied ? 'Copiado' : 'Copiar todo'}</button> : null}>
      {capture.isLoading ? <Loading rows={6} shape="text" label="Leyendo la terminal…" /> : null}
      <ErrorNote error={capture.error} onRetry={() => void capture.refetch()} />
      {capture.data ? text ? <pre ref={end} className="tty-text">{text}</pre> : <p className="muted">La terminal está vacía.</p> : null}
    </Sheet>
  );
}
