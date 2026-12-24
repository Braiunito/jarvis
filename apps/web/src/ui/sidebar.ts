/**
 * La barra lateral, puesta o recogida.
 *
 * Recogida quedan sólo los iconos y la lista de sesiones deja su sitio a lo que se está leyendo. Se
 * recuerda en este navegador. Sólo existe donde cabe la lista al lado: en el resto no hay qué recoger.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { prefersStill } from './media.js';

const KEY = 'jarvis.sidebar';
const remembered = (): boolean => { try { return window.localStorage.getItem(KEY) === 'tucked'; } catch { return false; } };

export function useSidebar(wide: boolean): { tucked: boolean; toggle: () => void } {
  const [tucked, setTucked] = useState(remembered);
  const now = useRef(tucked);
  now.current = tucked;
  const toggle = useCallback(() => {
    const next = !now.current;
    try { window.localStorage.setItem(KEY, next ? 'tucked' : 'open'); } catch { /* Vale para esta visita. */ }
    if (typeof document.startViewTransition !== 'function' || prefersStill()) { setTucked(next); return; }
    const { ready, finished } = document.startViewTransition(() => flushSync(() => setTucked(next)));
    // Pulsar otra vez a mitad corta la primera: no es un error que contar.
    for (const settled of [ready, finished]) void settled.catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!wide) return undefined;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key.toLowerCase() !== 'b' || !(event.ctrlKey || event.metaKey) || event.shiftKey || event.altKey || event.repeat) return;
      // En una terminal, Ctrl+B es de tmux.
      if (event.target instanceof Element && event.target.closest('.xterm')) return;
      event.preventDefault();
      toggle();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [wide, toggle]);

  return { tucked: wide && tucked, toggle };
}
