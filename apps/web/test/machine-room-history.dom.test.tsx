import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MachineRoomScreen } from '../src/screens/machine-room.jsx';

afterEach(() => { window.localStorage.clear(); window.history.replaceState({}, '', '/'); vi.unstubAllGlobals(); });

it('retrieves earlier pages until the last-read cursor, and keeps them during refresh', async () => {
  const room = { id: 'room-a', created_at: '2026-01-01T00:00:00Z', closed_at: null, rules: '', rules_version: 1, context: '', context_version: 0 };
  const messages = Array.from({ length: 450 }, (_, index) => ({ seq: index + 1, sender: 'agent', recipient: null, body: `Mensaje ${index + 1}`, created_at: '2026-01-01T00:00:00Z' }));
  const request = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith('/api/machine-room/room-a')) return new Response(JSON.stringify({ rooms: [room] }), { status: 200 });
    const before = Number(new URL(url, 'http://localhost').searchParams.get('before') ?? 451);
    const available = messages.filter((message) => message.seq < before);
    return new Response(JSON.stringify({ room, members: [], messages: available.slice(-200), has_older: available.length > 200 }), { status: 200 });
  });
  vi.stubGlobal('fetch', request);
  window.localStorage.setItem('jarvis.room.last-read.room-a', '1');
  window.history.replaceState({}, '', '/machine-room/room-a');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    vi.useFakeTimers();
    await act(async () => { root.render(<MachineRoomScreen />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(request.mock.calls.some(([url]) => String(url).includes('before=251'))).toBe(true);
    expect(request.mock.calls.some(([url]) => String(url).includes('before=51'))).toBe(true);
    expect(host.querySelectorAll('[data-room-seq]')).toHaveLength(450);
    expect(host.textContent).toContain('449 mensajes nuevos');
    expect(window.localStorage.getItem('jarvis.room.last-read.room-a')).toBe('1');
    const beforeRefresh = request.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(request.mock.calls.length).toBeGreaterThan(beforeRefresh);
    expect(host.querySelectorAll('[data-room-seq]')).toHaveLength(450);
  } finally { act(() => root.unmount()); host.remove(); vi.useRealTimers(); }
}, 15000);

it('fills the gap when over 200 messages arrive while the room is open', async () => {
  const room = { id: 'room-a', created_at: '2026-01-01T00:00:00Z', closed_at: null, rules: '', rules_version: 1, context: '', context_version: 0 };
  const all = Array.from({ length: 450 }, (_, index) => ({ seq: index + 1, sender: 'agent', recipient: null, body: `Mensaje ${index + 1}`, created_at: '2026-01-01T00:00:00Z' }));
  let total = 50;
  const request = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (!url.startsWith('/api/machine-room/room-a')) return new Response(JSON.stringify({ rooms: [room] }), { status: 200 });
    const before = Number(new URL(url, 'http://localhost').searchParams.get('before') ?? 9999);
    const available = all.slice(0, total).filter((message) => message.seq < before);
    return new Response(JSON.stringify({ room, members: [], messages: available.slice(-200), has_older: available.length > 200 }), { status: 200 });
  });
  vi.stubGlobal('fetch', request);
  window.localStorage.setItem('jarvis.room.last-read.room-a', '49');
  window.history.replaceState({}, '', '/machine-room/room-a');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    vi.useFakeTimers();
    await act(async () => { root.render(<MachineRoomScreen />); });
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(host.querySelectorAll('[data-room-seq]')).toHaveLength(50);
    total = 450;
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(request.mock.calls.some(([url]) => String(url).includes('before=251'))).toBe(true);
    expect(request.mock.calls.some(([url]) => String(url).includes('before=51'))).toBe(true);
    expect(host.querySelectorAll('[data-room-seq]')).toHaveLength(450);
    expect(host.textContent).toContain('401 mensajes nuevos');
    expect(window.localStorage.getItem('jarvis.room.last-read.room-a')).toBe('49');
  } finally { act(() => root.unmount()); host.remove(); vi.useRealTimers(); }
}, 15000);
