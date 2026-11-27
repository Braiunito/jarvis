import { act, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useChatFollow } from '../src/ui/chat-follow.js';

let host: HTMLDivElement;
let root: Root;
let resize: () => void;
let frames: FrameRequestCallback[];
let scrollY: number;
let scrollTo: ReturnType<typeof vi.fn>;
function Example(): JSX.Element {
  const { thread, scrollToLatest } = useChatFollow('session', true);
  return <><div ref={thread}>Hilo</div><button onClick={scrollToLatest}>Enviar</button></>;
}
function flush(): void { const pending = frames; frames = []; pending.forEach((callback) => callback(0)); }
beforeEach(() => {
  frames = []; scrollY = 0;
  Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 2000 });
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 500 });
  Object.defineProperty(window, 'scrollY', { configurable: true, get: () => scrollY });
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  scrollTo = vi.fn(({ top }: { top: number }) => { scrollY = top - 500; });
  vi.stubGlobal('scrollTo', scrollTo);
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('abre al final, respeta una lectura anterior y vuelve a seguir al enviar', async () => {
  await act(async () => { root.render(<Example />); });
  act(() => { flush(); flush(); });
  expect(scrollTo).toHaveBeenCalledTimes(1);
  scrollY = 600;
  act(() => { window.dispatchEvent(new Event('scroll')); resize(); flush(); });
  expect(scrollTo).toHaveBeenCalledTimes(1);
  act(() => { host.querySelector('button')?.click(); flush(); flush(); });
  expect(scrollTo).toHaveBeenCalledTimes(2);
  act(() => { resize(); flush(); });
  expect(scrollTo).toHaveBeenCalledTimes(3);
});
