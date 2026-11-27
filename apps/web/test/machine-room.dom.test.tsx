import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MachineRoomScreen } from '../src/screens/machine-room.jsx';

const room = { id: 'room-a', created_at: '2026-01-01T00:00:00Z', closed_at: null, rules: '', rules_version: 1, context: '', context_version: 0 };
let host: HTMLDivElement;
let root: Root;
let copy: ReturnType<typeof vi.fn>;
let messages: Array<{ seq: number; sender: string; recipient: null; body: string; created_at: string; sender_status?: string | null }>;
const json = (value: unknown): Response => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const button = (label: string): HTMLButtonElement => {
  const result = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!result) throw new Error(`missing button: ${label}`);
  return result;
};
beforeEach(() => {
  window.history.replaceState({}, '', '/machine-room');
  window.localStorage.clear();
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

async function createAccess(role = ''): Promise<void> {
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const select = host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement;
  await act(async () => { select.value = 'room-a'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  expect(window.location.pathname).toBe('/machine-room/room-a');
  const input = host.querySelector('#machine-name') as HTMLInputElement;
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, 'Máquina A'); input.dispatchEvent(new Event('input', { bubbles: true }));
    const roleInput = host.querySelector('#machine-role') as HTMLInputElement;
    setter?.call(roleInput, role); roleInput.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button('Crear acceso').closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
}

it('copies the public skill URL and lets the user copy it manually if needed', async () => {
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  await act(async () => { button('Copiar instalador skill').click(); });
  expect(copy).toHaveBeenCalledWith(`${window.location.origin}/room/install.txt`);
  expect(host.textContent).toContain('Enlace del instalador copiado');
  copy.mockRejectedValue(new Error('denied'));
  await act(async () => { button('Copiar instalador skill').click(); });
  expect((host.querySelector('input[readonly]') as HTMLInputElement).value).toBe(`${window.location.origin}/room/install.txt`);
});

it('copies a room-specific installation prompt and provides numbered instructions', async () => {
  await createAccess('Validar planos y coordinar pruebas');
  expect(host.querySelectorAll('ol li')).toHaveLength(5);
  await act(async () => { button('Copiar prompt para instalar').click(); });
  expect(copy).toHaveBeenCalledOnce();
  const prompt = copy.mock.calls[0]?.[0] as string;
  expect(prompt).toContain('room-a');
  expect(prompt).toContain('secret-room-a');
  expect(prompt).toContain('Validar planos y coordinar pruebas');
  expect(prompt).toContain('no modifica permisos');
  const createCall = vi.mocked(fetch).mock.calls.find(([url, init]) => String(url).endsWith('/members') && init?.method === 'POST');
  expect(JSON.parse(String(createCall?.[1]?.body))).toMatchObject({ name: 'Máquina A', role: 'Validar planos y coordinar pruebas' });
  expect(prompt).toContain('/room/install.txt');
  expect(prompt).toContain(`Si no tienes la skill instalada aún, usa esta URL: ${window.location.origin}/room/skill.txt`);
  expect(prompt).toContain('confirma la versión exacta');
  expect(prompt).toContain('run_in_background: true');
  expect(prompt).toContain('no esperes a que termine');
  expect(prompt).toContain('un recibo de lectura no sustituye ese aviso');
  expect(prompt).toContain('no evites el ida y vuelta necesario');
  expect(prompt).toContain('/room/install-windows.txt');
  expect(prompt).toContain('No respondas a tus propios mensajes');
  expect(host.textContent).not.toContain('Escucha de agentes');
  expect(button('Copiar instalador skill')).toBeTruthy();
  expect(host.textContent).toContain('Prompt copiado');
});

it('offers the prompt for manual copying if the clipboard fails', async () => {
  copy.mockRejectedValue(new Error('denied'));
  await createAccess();
  await act(async () => { button('Copiar prompt para instalar').click(); });
  expect(host.textContent).toContain('No se pudo copiar automáticamente');
  expect((host.querySelector('textarea[aria-label="Prompt de instalación con credencial privada"]') as HTMLTextAreaElement).value).toContain('secret-room-a');
  expect((host.querySelector('textarea[aria-label="Prompt de instalación con credencial privada"]') as HTMLTextAreaElement).value).not.toContain('Rol de trabajo asignado');
});

it('shows each participant work role in the room', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/room-a')
    ? json({ room, members: [{ id: 'm1', name: 'CAD', role: 'Validar planos', status: 'idle', seen_at: null, rules: '', revoked_at: null }], messages: [] })
    : json({ rooms: [room] })));
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const select = host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement;
  await act(async () => { select.value = 'room-a'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  expect(host.querySelector('.machine-member-role')?.textContent).toContain('Validar planos');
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
  expect(host.querySelector('.machine-message .chat-user')?.textContent).toContain('Hola');
  expect(host.querySelector('.machine-message .chat-bubble.historical-bubble')?.textContent).toContain('Hola también');
});

it('shows receipt states per recipient and distinguishes contact from confirmed reading', async () => {
  messages = [{ seq: 1, sender: 'user', recipient: null, body: 'Hola', created_at: '2026-01-01T00:00:00Z' }];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/room-a')
    ? json({ room, members: [{ id: 'a', name: 'Ana', status: 'idle', seen_at: null, rules: '', revoked_at: null }], messages, receipts: [{ message_seq: 1, member_id: 'a', received_at: null, read_at: null }], events: [] })
    : json({ rooms: [room] })));
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const select = host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement;
  await act(async () => { select.value = 'room-a'; select.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle();
  expect(host.querySelector('[aria-label="Enviado · pendiente de recepción"]')?.getAttribute('title')).toContain('Ana: pendiente de recepción');
  expect(host.textContent).toContain('Sin conectar');
  expect(host.textContent).not.toContain('Consultar no confirma que el agente esté escuchando');
});


it('opens a room from its URL, preserves it on remount and follows navigation', async () => {
  window.history.replaceState({}, '', '/machine-room/room-a');
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  expect((host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement).value).toBe('room-a');
  expect(host.textContent).toContain('Sala abierta');
  await act(async () => { root.unmount(); });
  root = createRoot(host);
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  expect(host.textContent).toContain('Sala abierta');
  const select = host.querySelector('select[aria-label="Sala"]') as HTMLSelectElement;
  await act(async () => { select.value = ''; select.dispatchEvent(new Event('change', { bubbles: true })); });
  expect(window.location.pathname).toBe('/machine-room');
  expect(host.textContent).toContain('Abrir sala');
  await act(async () => { window.history.pushState({}, '', '/machine-room/room-a'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await settle();
  expect(host.textContent).toContain('Sala abierta');
});

it('keeps participant colors and sides stable while placing your messages on the right', async () => {
  const member = (id: string, name: string) => ({ id, name, status: 'idle', seen_at: null, rules: '', revoked_at: null });
  const participants = [member('a', 'Ana'), member('b', 'Braian')];
  messages = [
    { seq: 1, sender: 'a', recipient: null, body: 'Uno', created_at: '2026-01-01T00:00:00Z' },
    { seq: 2, sender: 'b', recipient: null, body: 'Dos', created_at: '2026-01-01T00:00:01Z' },
    { seq: 3, sender: 'a', recipient: null, body: 'Tres', created_at: '2026-01-01T00:00:02Z' },
    { seq: 4, sender: 'user', recipient: null, body: 'Inyección', created_at: '2026-01-01T00:00:03Z' },
  ];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/room-a')
    ? json({ room, members: participants, messages }) : json({ rooms: [room] })));
  window.history.replaceState({}, '', '/machine-room/room-a');
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const rows = host.querySelectorAll('.machine-message');
  expect(rows[0]?.className).toBe(rows[2]?.className);
  expect(rows[0]?.classList.contains('left')).toBe(true);
  expect(rows[1]?.classList.contains('right')).toBe(true);
  expect(rows[3]?.classList.contains('mine')).toBe(true);
  expect(rows[0]?.querySelector('img')?.getAttribute('src')).toContain('robohash.org/a.png');
});

it('groups messages by local day and places recipient and time inside each bubble', async () => {
  const member = (id: string, name: string) => ({ id, name, status: 'idle', seen_at: null, rules: '', revoked_at: null });
  messages = [
    { seq: 1, sender: 'a', recipient: null, body: 'Uno', created_at: '2026-01-01T12:48:52Z', sender_status: 'working' },
    { seq: 2, sender: 'b', recipient: null, body: 'Dos', created_at: '2026-01-01T13:11:05Z', sender_status: 'idle' },
    { seq: 3, sender: 'user', recipient: null, body: 'Tres', created_at: '2026-01-02T13:12:06Z' },
  ];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/room-a')
    ? json({ room, members: [member('a', 'Ana'), member('b', 'Braian')], messages }) : json({ rooms: [room] })));
  window.history.replaceState({}, '', '/machine-room/room-a');
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  expect(host.querySelectorAll('.machine-day-divider')).toHaveLength(2);
  const rows = host.querySelectorAll('.machine-message');
  const expectedTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }).format(new Date('2026-01-01T12:48:52Z')).replace(/\s+/g, ' ');
  expect(rows[0]?.querySelector('.machine-message-footer time')?.textContent?.replace(/\s+/g, ' ')).toBe(expectedTime);
  expect(rows[2]?.querySelector('.chat-user .machine-message-footer')).toBeTruthy();
  expect([...rows[0]!.querySelector('.machine-agent-header')!.children].map((element) => element.tagName)).toEqual(['SPAN', 'SPAN', 'STRONG', 'SPAN']);
  expect(rows[0]?.querySelector('.machine-message-status')?.textContent).toBe('[ Trabajando ]');
  expect(rows[1]?.querySelector('.machine-message-status')?.textContent).toBe('[ Esperando ]');
  expect(rows[0]?.querySelector('.machine-agent-header')?.firstElementChild?.classList.contains('machine-robot')).toBe(true);
  expect(rows[0]?.querySelector('.machine-agent-header')?.children[1]?.classList.contains('machine-dot')).toBe(true);
  expect(rows[1]?.querySelector('.machine-agent-header')?.children[1]?.classList.contains('machine-dot')).toBe(true);
  expect(rows[1]?.querySelector('.machine-agent-header')?.firstElementChild?.classList.contains('machine-robot')).toBe(true);
});

it('muestra la presencia actual de forma breve sin atribuir estados históricos', async () => {
  const now = new Date().toISOString();
  const members = [{ id: 'a', name: 'Ana', status: 'working', seen_at: now, rules: '', revoked_at: null }, { id: 'b', name: 'B', status: 'idle', seen_at: now, rules: '', revoked_at: null }];
  messages = [{ seq: 1, sender: 'a', recipient: null, body: 'Histórico', created_at: now }];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/room-a') ? json({ room, members, messages }) : json({ rooms: [room] })));
  window.history.replaceState({}, '', '/machine-room/room-a');
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  expect([...host.querySelectorAll('.machine-presence')].map((element) => element.textContent)).toEqual(expect.arrayContaining([expect.stringContaining('Trabajando'), expect.stringContaining('Esperando')]));
  expect(host.querySelector('.machine-message-status')?.textContent).toBe('[ Sin registro ]');
  expect(host.textContent).not.toContain('La actividad no confirma');
  expect(host.textContent).not.toContain('Consultar no confirma');
});


it('shows one, two, and blue double checks only from confirmed receipts', async () => {
  const members = ['a', 'b'].map((id) => ({ id, name: id, status: 'idle', seen_at: new Date().toISOString(), rules: '', revoked_at: null }));
  messages = [1, 2, 3, 4].map((seq) => ({ seq, sender: 'user', recipient: null, body: `Mensaje ${seq}`, created_at: '2026-01-01T00:00:00Z' }));
  const receipts = [
    { message_seq: 1, member_id: 'a', received_at: 'now', read_at: null }, { message_seq: 1, member_id: 'b', received_at: null, read_at: null },
    { message_seq: 2, member_id: 'a', received_at: 'now', read_at: 'now' }, { message_seq: 2, member_id: 'b', received_at: 'now', read_at: null },
    { message_seq: 3, member_id: 'a', received_at: 'now', read_at: 'now' }, { message_seq: 3, member_id: 'b', received_at: 'now', read_at: 'now' },
  ];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).endsWith('/room-a') ? json({ room, members, messages, receipts }) : json({ rooms: [room] })));
  window.history.replaceState({}, '', '/machine-room/room-a');
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const ticks = [...host.querySelectorAll('.machine-ticks')];
  expect(ticks.map((tick) => tick.getAttribute('aria-label'))).toEqual(['Enviado · pendiente de recepción', 'Recibido por todos', 'Leído por todos', 'Enviado · sin confirmaciones disponibles']);
  expect(ticks[0]?.querySelector('.lucide-check')).toBeTruthy();
  expect(ticks[1]?.querySelector('.lucide-check-check')).toBeTruthy();
  expect(ticks[1]?.classList.contains('read')).toBe(false);
  expect(ticks[2]?.classList.contains('read')).toBe(true);
  expect(ticks[0]?.getAttribute('title')).toContain('b: pendiente de recepción');
});

it('suppresses a transient polling error, reports repeated failures and clears the notice on recovery', async () => {
  let count = 0;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (!String(input).endsWith('/room-a')) return json({ rooms: [room] });
    count += 1;
    if (count === 2 || count === 3) return new Response('bad gateway', { status: 502, headers: { 'x-request-id': 'req-123' } });
    return json({ room, members: [], messages: [] });
  }));
  window.history.replaceState({}, '', '/machine-room/room-a');
  vi.useFakeTimers();
  await act(async () => { root.render(<MachineRoomScreen />); });
  await act(async () => { await Promise.resolve(); });
  try {
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(host.textContent).not.toContain('No se pudo actualizar la sala');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(host.textContent).toContain('No se pudo actualizar la sala');
    expect(host.textContent).toContain('HTTP 502');
    expect(host.textContent).toContain('req-123');
    expect(host.textContent).toContain('Se intentará nuevamente');
    expect(host.textContent).toContain('Sala abierta');
    await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
    expect(host.textContent).not.toContain('No se pudo actualizar la sala');
  } finally { vi.useRealTimers(); }
});

it('explains a failed send and preserves the message for review', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/messages') && init?.method === 'POST') return new Response('bad gateway', { status: 502 });
    return String(input).endsWith('/room-a') ? json({ room, members: [], messages: [] }) : json({ rooms: [room] });
  }));
  window.history.replaceState({}, '', '/machine-room/room-a');
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  const input = host.querySelector('textarea[aria-label="Mensaje"]') as HTMLTextAreaElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, 'Hola'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { input.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  expect(host.textContent).toContain('No se pudo confirmar el envío del mensaje');
  expect(host.textContent).toContain('HTTP 502');
  expect(input.value).toBe('Hola');
});


it('lists rooms, renames them and opens the selected room', async () => {
  let current = { ...room, name: 'Proyecto' };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.endsWith('/room-a/name') && init?.method === 'PUT') { current = { ...current, name: 'Equipo' }; return json({ room: current }); }
    return url.endsWith('/room-a') ? json({ room: current, members: [], messages: [] }) : json({ rooms: [current] });
  }));
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  expect(host.textContent).toContain('Proyecto');
  await act(async () => { (host.querySelector('button[aria-label="Renombrar Proyecto"]') as HTMLButtonElement).click(); });
  const input = host.querySelector('input[aria-label="Nombre de la sala"]') as HTMLInputElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, 'Equipo'); input.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { input.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
  await settle();
  expect(host.textContent).toContain('Equipo');
  await act(async () => { button('Abrir sala').click(); });
  await settle();
  expect(window.location.pathname).toBe('/machine-room/room-a');
  expect(host.querySelector('.machine-room-bar')?.textContent).toContain('Equipo');
});

it('removes a closed room only after confirmation', async () => {
  const closed = { ...room, name: 'Cerrada', closed_at: '2026-01-02T00:00:00Z' };
  const request = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => init?.method === 'DELETE' ? json({ ok: true }) : json({ rooms: [closed] }));
  vi.stubGlobal('fetch', request);
  vi.stubGlobal('confirm', vi.fn(() => true));
  await act(async () => { root.render(<MachineRoomScreen />); });
  await settle();
  await act(async () => { button('Eliminar').click(); });
  await settle();
  expect(request).toHaveBeenCalledWith('/api/machine-room/room-a', expect.objectContaining({ method: 'DELETE' }));
  expect(host.textContent).not.toContain('Cerrada');
});
