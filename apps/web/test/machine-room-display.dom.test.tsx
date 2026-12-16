import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';
import { MachineRoomScreen } from '../src/screens/machine-room.jsx';

afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState({}, '', '/'); });

it('expands the chat and participant details without losing the conversation', async () => {
  const room = { id: 'room-a', created_at: '2026-01-01T00:00:00Z', closed_at: null, rules: '', rules_version: 1, context: '', context_version: 0 };
  const role = 'R'.repeat(210);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).endsWith('/room-a') ? { room, members: [{ id: 'a', name: 'Ana', role, status: 'idle', seen_at: null, rules: '', revoked_at: null }], messages: [] } : { rooms: [room] }), { status: 200 })));
  window.history.replaceState({}, '', '/machine-room/room-a');
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  try {
    await act(async () => { root.render(<MachineRoomScreen />); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    const dialog = host.querySelector<HTMLDialogElement>('.machine-card dialog')!;
    expect(dialog.open).toBe(false);
    await act(async () => { host.querySelector<HTMLButtonElement>('button[aria-label="Detalles de Ana"]')!.click(); });
    expect(dialog.open).toBe(true);
    expect(dialog.querySelector('.machine-member-fullrole')?.textContent).toContain(role);
    const fullscreen = host.querySelector<HTMLButtonElement>('button[aria-label="Abrir chat en pantalla completa"]')!;
    await act(async () => { fullscreen.click(); });
    expect(host.querySelector('.machine-chat-fullscreen')).toBeTruthy();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    expect(host.querySelector('.machine-chat-fullscreen')).toBeNull();
  } finally { act(() => root.unmount()); host.remove(); }
});
