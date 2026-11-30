import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { useRoomFollow } from '../src/ui/room-follow.js';

const entries = [1, 2, 3, 4].map((seq) => ({ seq, sender: 'agent' }));
function TestRoom({ messages = entries }: { messages?: typeof entries }) {
  const { messagesRef, unread, onScroll, showLatest } = useRoomFollow('test-room', messages);
  return <><div className="test-panel" ref={messagesRef} onScroll={onScroll}>{messages.map((message) => <div key={message.seq} data-room-seq={message.seq}>Mensaje {message.seq}</div>)}</div><button onClick={showLatest}>{unread} mensajes nuevos</button></>;
}

afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('resumes at the first unread message, then records visible messages when opening the end', async () => {
  window.localStorage.setItem('jarvis.room.last-read.test-room', '1');
  const scroll = new WeakMap<Element, number>();
  let resize = (): void => {};
  vi.stubGlobal('ResizeObserver', class { constructor(callback: () => void) { resize = callback; } observe() {} disconnect() {} });
  const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100);
  const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(400);
  const top = vi.spyOn(HTMLElement.prototype, 'scrollTop', 'get').mockImplementation(function (this: HTMLElement) { return scroll.get(this) ?? 0; });
  const setTop = vi.spyOn(HTMLElement.prototype, 'scrollTop', 'set').mockImplementation(function (this: HTMLElement, value: number) { scroll.set(this, Math.max(0, Math.min(300, value))); });
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const panel = this.classList.contains('test-panel') ? this : this.parentElement!;
    const offset = this.classList.contains('test-panel') ? 0 : (Number(this.dataset.roomSeq) - 1) * 100 - (scroll.get(panel) ?? 0);
    return { top: offset, bottom: offset + 100, left: 0, right: 200, width: 200, height: 100, x: 0, y: offset, toJSON: () => ({}) };
  });
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => { root.render(<TestRoom />); });
    const panel = host.querySelector('.test-panel') as HTMLElement;
    expect(panel.scrollTop).toBe(100);
    expect(window.localStorage.getItem('jarvis.room.last-read.test-room')).toBe('2');
    expect(host.textContent).toContain('2 mensajes nuevos');
    await act(async () => { resize(); });
    expect(panel.scrollTop).toBe(100);
    await act(async () => { host.querySelector('button')!.click(); });
    expect(panel.scrollTop).toBe(300);
    expect(window.localStorage.getItem('jarvis.room.last-read.test-room')).toBe('4');
    expect(host.textContent).toContain('0 mensajes nuevos');
  } finally { act(() => root.unmount()); host.remove(); client.mockRestore(); height.mockRestore(); top.mockRestore(); setTop.mockRestore(); }
});
