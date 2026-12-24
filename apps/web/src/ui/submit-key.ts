import type { KeyboardEvent } from 'react';

/**
 * ¿Esta pulsación envía el mensaje?
 *
 * Con teclado físico, Enter envía y Shift+Enter hace párrafo, como en cualquier chat. En un
 * teléfono el Enter del teclado virtual es la única forma de saltar de línea, así que ahí se queda
 * como salto y se envía con el botón. Ctrl/⌘+Enter envía siempre. Mientras un método de entrada
 * está componiendo (acentos, CJK), el Enter es suyo; Safari avisa de eso sólo con el código 229.
 */
export function isSubmitKey(event: KeyboardEvent): boolean {
  if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.keyCode === 229) return false;
  if (event.ctrlKey || event.metaKey) return true;
  if (event.shiftKey || event.altKey) return false;
  return !(window.matchMedia?.('(pointer: coarse)').matches ?? false);
}
