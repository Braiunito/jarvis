/** Las herramientas que hay que usar sí o sí en un mensaje: se marcan, se ven, viajan con él y se apagan. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { WhatsappState } from '@jarvis/contracts';
import { Dock } from '../src/ui/chat/dock.jsx';

const chat = (n: number, name: string) => ({ jid: `549000000000${n}@s.whatsapp.net`, name, kind: 'person', archived: false, lastAt: '2026-12-24T12:00:00Z', preview: '' });
const CHATS = [chat(1, 'Marta Ejemplo'), chat(2, 'Beto Prueba')];
const LINKED: WhatsappState = { configured: true, available: true, accounts: [{ id: 'w1', name: 'Personal', state: 'linked', phone: null, createdAt: '2026-12-24T00:00:00Z' }] };
let host: HTMLElement;
let root: Root;
let state: WhatsappState | null;
let sent: Array<Record<string, unknown>>;

beforeEach(() => {
  state = LINKED;
  sent = [];
  window.localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (url === '/api/whatsapp') return state ? json(state) : json({ error: { code: 'LOGIN_REQUIRED', message: 'no', retryable: false, requestId: 'r' } }, 403);
    if (url.includes('/chats')) return json({ chats: CHATS, nextOffset: null });
    if (url === '/api/runs' && init?.method === 'POST') { sent.push(JSON.parse(String(init.body)) as Record<string, unknown>); return json({ run: { id: `r${sent.length}`, status: 'completed' }, target: {}, replayed: false }, 202); }
    return json({});
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
const show = async () => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}>
    <Dock workspaceId="w" provider="claude" host="bastion" runs={[]} draft={{ body: 'mira qué acordamos', version: 1 }} attachments={[]} engine={{ model: null, effort: null } as never} onSending={() => undefined} />
  </QueryClientProvider>));
  await settle();
};
const button = (name: string) => [...document.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent)?.trim() === name);
const press = async (name: string) => { await act(async () => button(name)!.click()); await settle(); };
/** Una fila de la hoja de herramientas, por su nombre. */
const tool = (name: string) => [...document.querySelectorAll<HTMLElement>('.option')].find((one) => one.querySelector('strong')?.textContent === name);
const pick = async (name: string) => { await act(async () => tool(name)!.click()); await settle(); };
const openWhatsapp = async () => { await press('Herramientas'); await pick('WhatsApp'); };
const note = () => host.querySelector('.dock-note')?.textContent ?? '';

it('viaja con el mensaje y el siguiente ya no lo lleva', async () => {
  await show();
  const toggle = 'Herramientas';
  expect(button(toggle)!.getAttribute('aria-pressed')).toBe('false');
  await openWhatsapp();
  expect(button('Permitir en este mensaje')!.disabled).toBe(true);
  await press('Marta Ejemplo');
  await press('Permitir en este mensaje');
  expect(button(toggle)!.getAttribute('aria-pressed')).toBe('true');
  expect(note()).toContain('Tendrá que usar WhatsApp (Marta Ejemplo)');

  await press('Enviar');
  expect(sent[0]).toMatchObject({ prompt: 'mira qué acordamos', whatsapp: { account: 'w1', chats: [CHATS[0]!.jid], timeZone: expect.any(String) as string } });
  expect(note()).toBe('');
  const field = host.querySelector('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, 'y ahora esto'); field.dispatchEvent(new Event('input', { bubbles: true })); });
  await press('Enviar');
  expect(sent[1]).toMatchObject({ prompt: 'y ahora esto' });
  expect(sent[1]).not.toHaveProperty('whatsapp');
});

it('se puede quitar antes de mandar, y cerrar la hoja sin confirmar no permite nada', async () => {
  await show();
  await openWhatsapp();
  await press('Marta Ejemplo');
  await act(async () => { document.querySelector('dialog')!.dispatchEvent(new Event('close')); });
  expect(note()).toBe('');
  await openWhatsapp();
  await press('Beto Prueba');
  await press('Permitir en este mensaje');
  await press('Quitar');
  await press('Enviar');
  expect(sent[0]).not.toHaveProperty('whatsapp');
});

it('sin cuenta vinculada no se ofrece; sin haber entrado, se dice cómo', async () => {
  state = { ...LINKED, accounts: [] };
  await show();
  await press('Herramientas');
  expect(tool('WhatsApp')).toBeUndefined();
  expect(tool('Otros agentes')).toBeDefined();
  state = null;
  act(() => root.unmount());
  root = createRoot(host);
  await show();
  const login = vi.fn();
  window.addEventListener('jarvis:login', login, { once: true });
  await openWhatsapp();
  await press('Entrar');
  expect(login).toHaveBeenCalledOnce();
});

it('varias a la vez, y al mandar se apagan todas', async () => {
  await show();
  await press('Herramientas');
  await pick('Vídeos y audios');
  await pick('Otros agentes');
  await act(async () => [...document.querySelectorAll<HTMLInputElement>('.option-more input')].find((one) => one.value === 'codex')!.click());
  await pick('Sala de máquinas');
  await pick('Aviso al teléfono');
  // Lo leído en WhatsApp no se le pasa a otro agente: no se pueden marcar las dos.
  expect((tool('WhatsApp') as HTMLButtonElement).disabled).toBe(true);
  await press('Listo');
  expect(note()).toContain('Tendrá que usar vídeos y audios, otro agente (Codex), la Sala y el aviso al teléfono');
  await press('Enviar');
  expect(sent[0]).toMatchObject({ media: true, use: { agents: 'codex', room: true, alert: true } });
  expect(button('Herramientas')!.getAttribute('aria-pressed')).toBe('false');
  expect(note()).toBe('');
});

it('desmarcar quita, y con WhatsApp permitido no se ofrecen otros agentes', async () => {
  await show();
  await press('Herramientas');
  await pick('Otros agentes');
  await pick('Otros agentes');
  await pick('WhatsApp');
  await press('Marta Ejemplo');
  await press('Permitir en este mensaje');
  await press('Herramientas');
  expect(tool('Otros agentes')!.querySelector('input')!.disabled).toBe(true);
  expect(tool('WhatsApp')!.textContent).toContain('Leerá Marta Ejemplo.');
  await press('Listo');
  await press('Enviar');
  expect(sent[0]).toHaveProperty('whatsapp');
  expect(sent[0]).not.toHaveProperty('use');
});
