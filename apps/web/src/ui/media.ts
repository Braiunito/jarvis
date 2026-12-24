/** Preguntas al navegador que cambian mientras se mira: el ancho, el dedo, el movimiento. */
import { useCallback, useSyncExternalStore } from 'react';

/** El teléfono: una columna y la navegación abajo. El mismo corte que en `tokens.css`. */
export const PHONE = '(max-width: 759px)';
/** Se toca con el dedo: enfocar un campo saca el teclado y tapa media pantalla. */
export const COARSE = '(pointer: coarse)';
/** Cabe la lista de sesiones al lado de la conversación. */
export const WIDE = '(min-width: 1080px)';

export const matches = (query: string): boolean => window.matchMedia?.(query).matches ?? false;

export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    useCallback((listener: () => void) => {
      const media = window.matchMedia?.(query);
      media?.addEventListener('change', listener);
      return () => media?.removeEventListener('change', listener);
    }, [query]),
    () => matches(query),
    () => false,
  );
}

export const prefersStill = (): boolean => matches('(prefers-reduced-motion: reduce)');
