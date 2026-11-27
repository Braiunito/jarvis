import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { useChatKeyboard } from '../src/ui/chat-keyboard.js';

function Chat(): React.JSX.Element { useChatKeyboard(); return <textarea aria-label="Mensaje" />; }

it('libera la navegación al abrir el teclado y restaura la vista al cerrarlo', async () => {
  const originalViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport');
  const originalWidth = Object.getOwnPropertyDescriptor(window, 'innerWidth');
  const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 });
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport });
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 360 });
  const shell = document.createElement('div'); shell.className = 'shell'; document.body.append(shell);
  const root = createRoot(shell);
  try {
    await act(async () => { root.render(<Chat />); });
    await act(async () => { shell.querySelector('textarea')!.focus(); viewport.height = 450; viewport.dispatchEvent(new Event('resize')); });
    expect(shell.classList.contains('chat-keyboard-open')).toBe(true);
    await act(async () => { viewport.height = 800; viewport.dispatchEvent(new Event('resize')); });
    expect(shell.classList.contains('chat-keyboard-open')).toBe(false);
  } finally {
    act(() => root.unmount()); shell.remove();
    if (originalViewport) Object.defineProperty(window, 'visualViewport', originalViewport); else Reflect.deleteProperty(window, 'visualViewport');
    if (originalWidth) Object.defineProperty(window, 'innerWidth', originalWidth);
  }
});
