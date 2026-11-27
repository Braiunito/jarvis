import { useEffect } from 'react';

/** Libera el espacio de navegación cuando el teclado reduce el viewport del chat. */
export function useChatKeyboard(): void {
  useEffect(() => {
    const viewport = window.visualViewport;
    const shell = document.querySelector<HTMLElement>('.shell');
    if (!viewport || !shell) return;
    let baseline = Math.max(window.innerHeight, viewport.height);
    const update = (): void => {
      const focused = document.activeElement instanceof HTMLElement && document.activeElement.matches('input:not([type="file"]), textarea, [contenteditable="true"]');
      if (!focused) baseline = Math.max(window.innerHeight, viewport.height);
      const open = window.innerWidth <= 1024 && focused && baseline - viewport.height > 120;
      shell.classList.toggle('chat-keyboard-open', open);
      shell.style.setProperty('--chat-keyboard-inset', `${open ? Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) : 0}px`);
    };
    let blurFrame = 0;
    const afterBlur = (): void => { window.cancelAnimationFrame(blurFrame); blurFrame = window.requestAnimationFrame(update); };
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    document.addEventListener('focusin', update);
    document.addEventListener('focusout', afterBlur);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      document.removeEventListener('focusin', update);
      document.removeEventListener('focusout', afterBlur);
      window.cancelAnimationFrame(blurFrame);
      shell.classList.remove('chat-keyboard-open');
      shell.style.removeProperty('--chat-keyboard-inset');
    };
  }, []);
}
