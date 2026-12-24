/** La sección de WhatsApp: que no se baje nada solo, que lo que se pide llegue bien y que un mensaje sea texto. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AiJob, WhatsappMessage, WhatsappState } from '@jarvis/contracts';
import { forgetAiTasks } from '../src/api/ai.js';
import { WhatsappScreen } from '../src/screens/whatsapp.jsx';

const JID = '5490000000001@s.whatsapp.net';
const CHAT = { jid: JID, name: 'Marta Ejemplo', kind: 'person', archived: false, lastAt: '2026-12-24T12:00:00Z', preview: 'Foto' };
const message = (id: string, extra: Partial<WhatsappMessage>): WhatsappMessage => ({ id, at: '2026-12-24T12:00:00Z', mine: false, sender: 'Marta Ejemplo', text: '', replyTo: null, reactions: [], media: null, call: false, ...extra });
const MESSAGES = [
  message('3', { media: { kind: 'image', name: null, bytes: 1000 } }),
  message('2', { media: { kind: 'document', name: 'plano.pdf', bytes: 2000 } }),
  message('1', { text: '<img src=x onerror=alert(1)> [aquí](javascript:alert(1))' }),
];
let host: HTMLElement;
let root: Root;
let state: WhatsappState | { status: number; code: string };
let sent: Array<{ url: string; method: string; body: unknown }>;
let pendingFile: number;
let job: AiJob;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // El navegador de pruebas no sabe de pantallas: ésta es ancha, con las dos columnas.
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width'), addEventListener: () => undefined, removeEventListener: () => undefined }));
  forgetAiTasks();
  sent = [];
  pendingFile = 1;
  state = { configured: true, available: true, accounts: [{ id: 'w1', name: 'Personal', state: 'linked', phone: '5490000000009', createdAt: '2026-12-24T00:00:00Z' }] };
  job = { id: 'j1', kind: 'whatsapp', status: 'completed', engine: 'claude', done: 1, total: 1, text: 'Son **$ 850.000**', whatsapp: { messages: 7, documents: 1, unread: ['escaneo.pdf'], truncated: true, from: '2026-12-01T00:00:00Z', to: '2026-12-24T00:00:00Z' } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    if (url === '/api/whatsapp' && 'code' in state) return new Response(JSON.stringify({ error: { code: state.code, message: 'no', retryable: false, requestId: 'r' } }), { status: state.status });
    const body = url === '/api/whatsapp' ? state
      : url.includes('/messages') ? { chat: CHAT, messages: MESSAGES, total: 3, nextOffset: null }
        : url.includes('/chats') ? { chats: [CHAT], nextOffset: null }
          : url.endsWith('/file') ? ((pendingFile -= 1) >= 0 ? { ready: false, url: null } : { ready: true, url: '/api/whatsapp/accounts/w1/file?message=3' })
            : url.includes('/jobs/') ? { job } : url === '/api/ai' ? { host: 'b', engines: [{ id: 'claude', available: true, remainingPercent: 80 }], settings: { engine: 'claude', autoNames: false } } : { id: 'j1' };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const pass = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const show = async (chatId: string | null = null): Promise<void> => {
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><WhatsappScreen accountId="w1" chatId={chatId && encodeURIComponent(chatId)} /></QueryClientProvider>); });
  await pass(50);
};
const button = (name: RegExp): HTMLButtonElement => {
  const found = [...document.querySelectorAll('button')].find((one) => name.test(one.getAttribute('aria-label') ?? one.textContent ?? ''));
  if (!found) throw new Error(`no hay un botón ${String(name)} en: ${document.body.textContent}`);
  return found;
};
const press = async (name: RegExp): Promise<void> => { await act(async () => button(name).click()); await pass(50); };

it('abrir una conversación no baja nada, y lo que se escribió es texto', async () => {
  await show(JID);
  expect(sent).toEqual([]);
  expect(host.querySelectorAll('.wa-message')).toHaveLength(3);
  expect(host.querySelector('.wa-thread img, .wa-thread a, .wa-thread video')).toBeNull();
  expect(host.querySelector('.wa-text')!.textContent).toBe('<img src=x onerror=alert(1)> [aquí](javascript:alert(1))');
});

it('un fichero se trae al tocarlo, y si tarda se vuelve a preguntar', async () => {
  await show(JID);
  await press(/^FotoTocar para verlo/);
  expect(sent.map((one) => one.body)).toEqual(Array(2).fill({ chat: JID, message: '3', name: 'foto 2026-12-24-12-00' }));
  expect(host.querySelector<HTMLImageElement>('.wa-media img')!.src).toContain('/api/whatsapp/accounts/w1/file?message=3&view=1');
});

it('pedirle algo a Jarvis: manda el chat abierto y enseña con qué contestó', async () => {
  await show(JID);
  await press(/^Pedir a Jarvis$/);
  const sheet = [...document.querySelectorAll('.wa-extract')].at(-1)!;
  expect(sheet.textContent).toContain('Marta Ejemplo');
  await press(/^Resume lo importante/);
  await press(/^Leer y contestar$/);
  expect(sent[0]).toMatchObject({ url: '/api/whatsapp/accounts/w1/extract', body: { chats: [JID], instruction: 'Resume lo importante y lo que quedó pendiente', documents: true, engine: 'claude' } });
  await pass(1000);
  expect(sheet.querySelector('.wa-answer strong')!.textContent).toBe('$ 850.000');
  expect(sheet.textContent).toContain('Leí 7 mensajes y 1 PDF');
  expect(sheet.textContent).toContain('No pude leer escaneo.pdf');
  expect(sheet.textContent).toContain('sólo de lo más reciente');
});

it('sin haber entrado con la cuenta, ofrece entrar y no enseña nada', async () => {
  state = { status: 403, code: 'LOGIN_REQUIRED' };
  await show();
  const asked = vi.fn();
  window.addEventListener('jarvis:login', asked, { once: true });
  await press(/^Entrar$/);
  expect(asked).toHaveBeenCalledOnce();
  expect(host.textContent).not.toContain('Marta');
});

it('no hay dónde escribir un mensaje', async () => {
  await show(JID);
  expect(host.querySelectorAll('textarea, [contenteditable]')).toHaveLength(0);
  expect([...host.querySelectorAll('input')].map((one) => one.getAttribute('aria-label'))).toEqual(['Buscar un chat']);
  expect(host.textContent).not.toMatch(/enviar/i);
});
