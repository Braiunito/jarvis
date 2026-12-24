/**
 * El alto que de verdad se ve, para las pantallas que ocupan la pantalla entera.
 *
 * `dvh` mide la ventana, no lo que queda con el teclado abierto: lo de abajo —las teclas de la
 * terminal, el campo de la sala— acababa debajo, que es justo cuando se usa. `visualViewport` es lo
 * único que sabe cuánto queda.
 */
import { useEffect } from 'react';

export function useVisibleHeight(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    const shell = document.querySelector<HTMLElement>('.shell');
    if (!shell) return undefined;
    const apply = (): void => {
      if (!viewport) return;
      shell.style.setProperty('--viewport', `${Math.round(viewport.height)}px`);
      shell.style.setProperty('--viewport-top', `${Math.round(viewport.offsetTop)}px`);
      // Un atributo y no una clase: las clases las escribe React, y al repintar la borraría.
      shell.toggleAttribute('data-keyboard', window.innerHeight - viewport.height > 160);
    };
    apply();
    viewport?.addEventListener('resize', apply);
    viewport?.addEventListener('scroll', apply);
    return () => {
      viewport?.removeEventListener('resize', apply);
      viewport?.removeEventListener('scroll', apply);
      shell.style.removeProperty('--viewport');
      shell.style.removeProperty('--viewport-top');
      shell.removeAttribute('data-keyboard');
    };
  }, []);
}
