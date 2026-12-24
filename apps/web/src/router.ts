/**
 * Un router mínimo sobre la History API.
 *
 * La URL es la identidad navegable: workspace, run o terminal activos están en ella, así que
 * recargar, compartir un enlace o volver atrás llevan exactamente al mismo sitio. No hace falta
 * una dependencia para eso.
 *
 * En el teléfono, entrar en una conversación y salir de ella se mueve en la dirección en que se
 * viaja, con las transiciones de vista del navegador. Quien no las tiene, o pidió menos
 * movimiento, cambia de pantalla sin más. El «atrás» del sistema no se anima: ya trae su gesto.
 */
import { useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { matches, PHONE, prefersStill } from './ui/media.js';

export interface Route {
  path: string;
  segments: string[];
  query: URLSearchParams;
}

export interface NavigateOptions { replace?: boolean }

const read = (): Route => {
  const url = new URL(window.location.href);
  return {
    path: url.pathname,
    segments: url.pathname.split('/').filter(Boolean),
    query: url.searchParams,
  };
};

export function useRoute(): Route & { navigate: typeof navigate } {
  const [route, setRoute] = useState<Route>(read);

  useEffect(() => {
    const onPop = (): void => setRoute(read());
    window.addEventListener('popstate', onPop);
    window.addEventListener('jarvis:navigate', onPop);
    return () => {
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('jarvis:navigate', onPop);
    };
  }, []);

  return { ...route, navigate };
}

/** Las pantallas que se abren desde otra: lo que hay a su izquierda es de donde se viene. */
const depth = (path: string): number =>
  (/^\/(?:(?:w|runs|alerts|machine-room)\/.|whatsapp\/[^/]+\/.)/.test(path) || path.startsWith('/health') || path.startsWith('/quick') ? 1 : 0);

function move(change: () => void, direction: 'forward' | 'back' | null): void {
  if (!direction || typeof document.startViewTransition !== 'function' || !matches(PHONE) || prefersStill()) { change(); return; }
  const root = document.documentElement;
  root.dataset['nav'] = direction;
  const transition = document.startViewTransition(() => flushSync(change));
  const done = (): void => { delete root.dataset['nav']; };
  transition.finished.then(done, done);
}

export function navigate(to: string, { replace = false }: NavigateOptions = {}): void {
  const from = window.location.pathname;
  const target = new URL(to, window.location.href).pathname;
  const step = depth(target) - depth(from);
  move(() => {
    if (replace) window.history.replaceState(window.history.state, '', to);
    else {
      window.history.pushState({ from: from + window.location.search }, '', to);
      // Otra pantalla empieza por arriba; la misma con otro filtro se queda donde está.
      if (target !== from) window.scrollTo(0, 0);
    }
    window.dispatchEvent(new Event('jarvis:navigate'));
  }, replace || target === from || step === 0 ? null : step > 0 ? 'forward' : 'back');
}

/**
 * Volver a la lista. Si se vino de ella, es un «atrás» de verdad y se recupera el sitio exacto
 * donde se estaba; si se llegó por un enlace directo, se abre.
 */
export function goBack(to: string): void {
  const from = (window.history.state as { from?: string } | null)?.from;
  const wanted = new URL(to, window.location.href).pathname;
  if (from && new URL(from, window.location.href).pathname === wanted) window.history.back();
  else navigate(to);
}
