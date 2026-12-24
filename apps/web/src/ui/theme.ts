/**
 * El tema: el del sistema, salvo que se elija uno.
 *
 * Los colores salen todos de `light-dark()`, así que elegir es fijar el esquema en la raíz. El
 * color de la barra del sistema no lo hereda de ahí: se escribe aparte para que la cabecera y la
 * barra de estado del teléfono sean la misma superficie.
 */
import { useSyncExternalStore } from 'react';

export type Theme = 'auto' | 'light' | 'dark';

const KEY = 'jarvis.theme';
const GROUND = { light: '#e3ece6', dark: '#14231e' } as const;
const listeners = new Set<() => void>();

export function readTheme(): Theme {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === 'light' || value === 'dark' ? value : 'auto';
  } catch { return 'auto'; }
}

export function applyTheme(theme: Theme = readTheme()): void {
  const root = document.documentElement;
  if (theme === 'auto') delete root.dataset['theme']; else root.dataset['theme'] = theme;
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) {
    const own = meta.media.includes('dark') ? 'dark' : 'light';
    meta.content = GROUND[theme === 'auto' ? own : theme];
  }
}

export function saveTheme(theme: Theme): void {
  try {
    if (theme === 'auto') window.localStorage.removeItem(KEY); else window.localStorage.setItem(KEY, theme);
  } catch { /* Sin almacenamiento, el tema dura lo que la pestaña. */ }
  applyTheme(theme);
  for (const listener of listeners) listener();
}

export const useTheme = (): Theme => useSyncExternalStore(
  (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
  readTheme,
);
