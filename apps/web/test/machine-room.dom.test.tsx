import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MachineRoomScreen } from '../src/screens/machine-room.jsx';

const room = { id: 'room-a', created_at: '2026-01-01T00:00:00Z', closed_at: null, rules: '', rules_version: 1, context: '', context_version: 0 };
let host: HTMLDivElement;
let root: Root;
let copy: ReturnType<typeof vi.fn>;
let messages: Array<{ seq: number; sender: string; recipient: null; body: string; created_at: string }>;
const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const button = (label: string): HTMLButtonElement => {
  const result = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!result) throw new Error(`missing button: ${label}`);
  return result;
};
beforeEach(() => {
  copy = vi.fn().mockResolvedValue(undefined);
  messages = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/members') && init?.method === 'POST') return json({ id: 'member-a', token: 'secret-room-a' });
    if (url.endsWith('/room-a')) return json({ room, members: [], messages });
    return json({ rooms: [room] });
  }));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

async function createAccess(): Promise<void> {
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const select = host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement;
  await act(async () => { select.value = 'room-a'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  const input = host.querySelector('input') as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, 'Máquina A'); input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button('Crear acceso').closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
}

it('copies the public skill URL and lets the user copy it manually if needed', async () => {
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  await act(async () => { button('Copiar enlace de la skill').click(); });
  expect(copy).toHaveBeenCalledWith(`${window.location.origin}/api/machine-room/skill`);
  expect(host.textContent).toContain('Enlace copiado');
  copy.mockRejectedValue(new Error('denied'));
  await act(async () => { button('Copiar enlace de la skill').click(); });
  expect((host.querySelector('input[readonly]') as HTMLInputElement).value).toBe(`${window.location.origin}/api/machine-room/skill`);
});

it('copies a room-specific installation prompt and provides numbered instructions', async () => {
  await createAccess();
  expect(host.querySelectorAll('ol li')).toHaveLength(5);
  await act(async () => { button('Copiar prompt para instalar').click(); });
  expect(copy).toHaveBeenCalledOnce();
  const prompt = copy.mock.calls[0]?.[0] as string;
  expect(prompt).toContain('room-a');
  expect(prompt).toContain('secret-room-a');
  expect(prompt).toContain('/api/machine-room/agent/skill');
  expect(prompt).toContain('/api/machine-room/agent/ack');
  expect(host.textContent).toContain('Prompt copiado');
});

it('offers the prompt for manual copying if the clipboard fails', async () => {
  copy.mockRejectedValue(new Error('denied'));
  await createAccess();
  await act(async () => { button('Copiar prompt para instalar').click(); });
  expect(host.textContent).toContain('No se pudo copiar automáticamente');
  expect((host.querySelector('textarea[aria-label="Prompt de instalación con credencial privada"]') as HTMLTextAreaElement).value).toContain('secret-room-a');
});

it('copies a room-specific listening instruction without creating a new credential', async () => {
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const select = host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement;
  await act(async () => { select.value = 'room-a'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  await act(async () => { button('Copiar instrucción de escucha').click(); });
  const prompt = copy.mock.calls[0]?.[0] as string;
  expect(prompt).toContain('room-a');
  expect(prompt).toContain('/api/machine-room/agent/poll');
  expect(prompt).toContain('no respondas a tus propios mensajes');
  expect(prompt).not.toContain('secret-room-a');
  expect(host.textContent).toContain('Pégala en cada sesión');
});


it('uses the same chat bubble classes for room participants and user messages', async () => {
  messages = [
    { seq: 1, sender: 'user', recipient: null, body: 'Hola', created_at: '2026-01-01T00:00:00Z' },
    { seq: 2, sender: 'agent', recipient: null, body: 'Hola también', created_at: '2026-01-01T00:00:01Z' },
  ];
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const select = host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement;
  await act(async () => { select.value = 'room-a'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  expect(host.querySelector('.machine-message.chat-user')?.textContent).toContain('Hola');
  expect(host.querySelector('.machine-message.chat-bubble.historical-bubble')?.textContent).toContain('Hola también');
});
