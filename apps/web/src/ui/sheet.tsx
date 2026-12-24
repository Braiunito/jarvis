/**
 * Lo que se abre encima: una hoja que sube desde abajo en el teléfono, un diálogo en el escritorio.
 *
 * Es el `<dialog>` del navegador abierto como modal. Trae hecho lo que un diálogo a mano hace mal:
 * la página de detrás inerte, el foco dentro y de vuelta a quien lo abrió, Escape, y el gesto de
 * «atrás» del teléfono, que es como cierra las cosas la mayoría.
 *
 * También viven aquí `askConfirm` y `askText`, que sustituyen a los avisos del navegador
 * (`window.confirm`, `window.prompt`): aquellos no dicen de quién son, no se pueden leer con
 * calma y paran la página entera.
 */
import type { CSSProperties, JSX, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from 'react';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { ACTION_ICON, Glyph } from './icons.jsx';

/** Lo que tarda en irse: el mismo tiempo que su transición en `base.css`. */
const LEAVE_MS = 200;

const hasNativeModal = (dialog: HTMLDialogElement): boolean => typeof dialog.showModal === 'function';

const outside = (event: { clientX: number; clientY: number }, dialog: HTMLElement): boolean => {
  const box = dialog.getBoundingClientRect();
  return event.clientX < box.left || event.clientX > box.right || event.clientY < box.top || event.clientY > box.bottom;
};

/** Para el botón que sustituye a otro que tenía el foco: lo recoge si se quedó en ninguna parte. */
export const catchFocus = (element: HTMLElement | null): void => {
  const at = document.activeElement;
  if (element && (at === document.body || at instanceof HTMLDialogElement)) element.focus({ preventScroll: true });
};

export interface SheetProps {
  open: boolean;
  onClose: () => void;
  title: string;
  /** Bajo el título: qué es esto o qué va a pasar. */
  description?: ReactNode;
  children: ReactNode;
  /** Se queda pegado abajo mientras el contenido se desplaza: los botones de decidir. */
  footer?: ReactNode;
  /** Junto al título, a la izquierda del botón de cerrar. */
  actions?: ReactNode;
  className?: string;
  /** En pantallas anchas, pegado a este control en vez de en el centro. */
  anchor?: RefObject<HTMLElement | null>;
}

export function Sheet({ open, onClose, title, description, children, footer, actions, className = '', anchor }: SheetProps): JSX.Element | null {
  const dialog = useRef<HTMLDialogElement>(null);
  const [present, setPresent] = useState(open);
  const titleId = useId();
  const close = useRef(onClose);
  close.current = onClose;
  if (open && !present) setPresent(true);

  useLayoutEffect(() => {
    const element = dialog.current;
    if (!element) return undefined;
    if (open) {
      if (!element.open) {
        // El navegador enfoca lo que lleve `autofocus`, y React no escribe ese atributo: se quedaba
        // con el botón de cerrar. Sin nadie que lo pida, el foco va a la hoja, que se lee por su título.
        const wanted = element.querySelector('[data-autofocus]');
        wanted?.setAttribute('autofocus', '');
        if (hasNativeModal(element)) element.showModal(); else element.setAttribute('open', '');
        if (!wanted) element.focus({ preventScroll: true });
      }
      return undefined;
    }
    if (element.open) { if (hasNativeModal(element)) element.close(); else element.removeAttribute('open'); }
    if (!hasNativeModal(element)) { setPresent(false); return undefined; }
    const timer = window.setTimeout(() => setPresent(false), LEAVE_MS);
    return () => window.clearTimeout(timer);
  }, [open, present]);

  // Safari todavía no entiende `closedby`: tocar fuera se resuelve a mano. Se exige que el toque
  // empiece y acabe fuera, para que arrastrar al seleccionar texto no cierre nada.
  useEffect(() => {
    const element = dialog.current;
    if (!element || !present || 'closedBy' in HTMLDialogElement.prototype) return undefined;
    let pressed = false;
    const down = (event: PointerEvent): void => { pressed = outside(event, element); };
    const up = (event: PointerEvent): void => { if (pressed && outside(event, element)) close.current(); pressed = false; };
    element.addEventListener('pointerdown', down);
    element.addEventListener('pointerup', up);
    return () => { element.removeEventListener('pointerdown', down); element.removeEventListener('pointerup', up); };
  }, [present]);

  const style = useAnchor(anchor, open);
  const grip = useDragToClose(dialog, () => close.current());
  if (!present) return null;

  return (
    <dialog
      ref={dialog}
      tabIndex={-1}
      {...{ closedby: 'any' }}
      className={`sheet ${anchor ? 'anchored' : ''} ${className}`}
      style={style}
      aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (event.target === dialog.current) onClose(); }}
      onClose={(event) => { if (event.target === dialog.current && open) onClose(); }}
    >
      <div className="sheet-box">
        <header className="sheet-head" {...grip}>
          <span className="sheet-grip" aria-hidden="true" />
          <div className="sheet-title">
            <h1 id={titleId}>{title}</h1>
            {description ? <p>{description}</p> : null}
          </div>
          {actions}
          <button type="button" className="icon-btn" aria-label="Cerrar" onClick={onClose}>
            <Glyph icon={ACTION_ICON.reject} size={18} />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {footer ? <footer className="sheet-foot">{footer}</footer> : null}
      </div>
    </dialog>
  );
}

/** Dónde está el control que la abrió, en variables que sólo usa la versión de escritorio. */
function useAnchor(anchor: RefObject<HTMLElement | null> | undefined, open: boolean): CSSProperties | undefined {
  const [style, setStyle] = useState<CSSProperties>();
  useLayoutEffect(() => {
    const element = anchor?.current;
    if (!open || !element) return;
    const box = element.getBoundingClientRect();
    const above = box.top > window.innerHeight / 2;
    setStyle({
      '--anchor-x': `${Math.round(Math.max(8, Math.min(box.left, window.innerWidth - 368)))}px`,
      '--anchor-top': above ? 'auto' : `${Math.round(box.bottom + 8)}px`,
      '--anchor-bottom': above ? `${Math.round(window.innerHeight - box.top + 8)}px` : 'auto',
    } as CSSProperties);
  }, [anchor, open]);
  return anchor ? style : undefined;
}

/** Tirar de la cabecera hacia abajo la cierra, como en cualquier hoja del teléfono. */
function useDragToClose(dialog: RefObject<HTMLDialogElement | null>, onClose: () => void) {
  const start = useRef<{ y: number; at: number } | null>(null);
  const onPointerDown = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === 'mouse' || (event.target as Element).closest('button, input')) return;
    start.current = { y: event.clientY, at: event.timeStamp };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, []);
  const onPointerMove = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    if (!start.current || !dialog.current) return;
    dialog.current.style.transition = 'none';
    dialog.current.style.translate = `0 ${Math.max(0, event.clientY - start.current.y)}px`;
  }, [dialog]);
  const end = useCallback((event: ReactPointerEvent<HTMLElement>) => {
    const from = start.current;
    start.current = null;
    if (!from || !dialog.current) return;
    dialog.current.style.transition = '';
    dialog.current.style.translate = '';
    const moved = event.clientY - from.y;
    if (moved > 110 || (moved > 30 && moved / Math.max(1, event.timeStamp - from.at) > 0.5)) onClose();
  }, [dialog, onClose]);
  return { onPointerDown, onPointerMove, onPointerUp: end, onPointerCancel: end };
}

// ---- preguntas --------------------------------------------------------------------

export interface ConfirmOptions {
  title: string;
  body?: ReactNode;
  /** Lo que hace el botón, con su verbo: «Eliminar la sala», nunca «Aceptar». */
  confirm: string;
  cancel?: string;
  danger?: boolean;
}

/** Monta una pregunta aparte del árbol de la aplicación y devuelve lo que se contestó. */
function ask<T>(render: (answer: (value: T) => void, open: boolean) => JSX.Element): Promise<T> {
  return new Promise((resolve) => {
    const host = document.createElement('div');
    host.className = 'ask-host';
    document.body.append(host);
    const root = createRoot(host);
    let done = false;
    const answer = (value: T): void => {
      if (done) return;
      done = true;
      flushSync(() => root.render(render(answer, false)));
      resolve(value);
      window.setTimeout(() => { root.unmount(); host.remove(); }, LEAVE_MS + 50);
    };
    root.render(render(answer, true));
  });
}

/** «¿Seguro?», diciendo qué va a pasar. El foco empieza en la salida segura. */
export const askConfirm = ({ title, body, confirm, cancel = 'Cancelar', danger = false }: ConfirmOptions): Promise<boolean> =>
  ask<boolean>((answer, open) => (
    <Sheet open={open} onClose={() => answer(false)} title={title} className="ask" footer={<>
      <button type="button" className="btn" data-autofocus onClick={() => answer(false)}>{cancel}</button>
      <button type="button" className={`btn ${danger ? 'destructive' : 'primary'}`} onClick={() => answer(true)}>{confirm}</button>
    </>}>
      {body ? <div className="ask-body">{body}</div> : null}
    </Sheet>
  ));

export interface AskTextOptions extends ConfirmOptions {
  label: string;
  placeholder?: string;
  maxLength?: number;
  /** Lo que ya hay, para corregirlo en vez de empezar de cero. */
  value?: string;
  /** Un nombre y no un texto: una línea, y Enter lo da por bueno. */
  oneLine?: boolean;
}

/** Una frase de la persona antes de seguir. `null` si se arrepintió; vacío si no quiso añadir nada. */
export const askText = (options: AskTextOptions): Promise<string | null> =>
  ask<string | null>((answer, open) => <TextQuestion {...options} open={open} answer={answer} />);

function TextQuestion({ title, body, confirm, cancel = 'Cancelar', danger, label, placeholder, maxLength, value: initial = '', oneLine = false, open, answer }: AskTextOptions & {
  open: boolean;
  answer: (value: string | null) => void;
}): JSX.Element {
  const [value, setValue] = useState(initial);
  const id = useId();
  return (
    <Sheet open={open} onClose={() => answer(null)} title={title} className="ask" footer={<>
      <button type="button" className="btn" onClick={() => answer(null)}>{cancel}</button>
      <button type="button" className={`btn ${danger ? 'destructive' : 'primary'}`} onClick={() => answer(value.trim())}>{confirm}</button>
    </>}>
      {body ? <div className="ask-body">{body}</div> : null}
      <label className="field" htmlFor={id}>
        <span>{label}</span>
        {oneLine ? (
          <input id={id} className="input" data-autofocus value={value} placeholder={placeholder} maxLength={maxLength} enterKeyHint="done"
            onFocus={(event) => event.target.select()} onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter' && !event.nativeEvent.isComposing && event.keyCode !== 229) { event.preventDefault(); answer(value.trim()); } }} />
        ) : (
          <textarea id={id} className="textarea" rows={3} data-autofocus value={value} placeholder={placeholder} maxLength={maxLength}
            onChange={(event) => setValue(event.target.value)} />
        )}
      </label>
    </Sheet>
  );
}
