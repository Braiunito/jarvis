/** La charla efímera: que siga el hilo, que no escriba nada en el navegador y que borrar sea borrar. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AiJob } from '@jarvis/contracts';
import { clearQuick } from '../src/api/quick.js';
import { QuickScreen } from '../src/screens/quick.jsx';

const STATE = { host: 'bastion', engines: [{ id: 'claude', available: true, remainingPercent: 9 }, { id: 'codex', available: true, remainingPercent: 80 }, { id: 'opencode', available: false, remainingPercent: null }], settings: { engine: 'claude', autoNames: false } };
let host: HTMLElement;
let root: Root;
let job: AiJob;
let sent: Array<{ url: string; method: string; body: { engine: string; messages: Array<{ role: string; text: string }> } | null }>;

const mount = async (): Promise<void> => {
  root = createRoot(host);
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><QuickScreen /></QueryClientProvider>));
};
beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  vi.stubGlobal('ResizeObserver', class { observe(): void {} disconnect(): void {} });
  vi.stubGlobal('scrollTo', () => {});
  window.localStorage.clear();
  clearQuick();
  sent = [];
  job = { id: 'q1', kind: 'quick', status: 'completed', engine: 'claude', done: 1, total: 1, text: 'Ulán **Bator**' };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) as never : null });
    if (method === 'DELETE') return new Response(null, { status: 204 });
    return new Response(JSON.stringify(url === '/api/ai' ? STATE : url.startsWith('/api/ai/jobs/') ? { job } : { id: 'q1' }), { status: 200 });
  }));
  host = document.createElement('div');
  document.body.append(host);
  await mount();
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const pass = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (name: string): Promise<void> => {
  const button = [...host.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent) === name);
  if (!button) throw new Error(`no hay un botón ${name} en: ${host.textContent}`);
  await act(async () => button.click());
};
const ask = async (text: string): Promise<void> => {
  const field = host.querySelector('textarea')!;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text); field.dispatchEvent(new Event('input', { bubbles: true })); });
  await press('Preguntar');
};
const posts = () => sent.filter((one) => one.method === 'POST');

it('contesta, sigue el hilo, aguanta cambiar de pantalla y no escribe nada en el navegador', async () => {
  await ask('¿Capital de Mongolia?');
  await pass(500);
  expect(host.querySelector('.answer strong')?.textContent).toBe('Bator');
  // Recogida la respuesta, el servidor la olvida.
  expect(sent.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/ai/jobs/q1' });

  act(() => root.unmount());
  await mount();
  expect(host.textContent).toContain('¿Capital de Mongolia?');

  await ask('¿Y su moneda?');
  await pass(500);
  expect(posts()[1]!.body!.messages).toEqual([{ role: 'user', text: '¿Capital de Mongolia?' }, { role: 'assistant', text: 'Ulán **Bator**' }, { role: 'user', text: '¿Y su moneda?' }]);
  expect(JSON.stringify({ ...window.localStorage, ...window.sessionStorage }) + window.location.href).not.toMatch(/Mongolia|moneda|Bator/);

  await press('Borrar');
  expect(host.textContent).not.toContain('Mongolia');
  expect(host.textContent).toContain('Pregunta lo que sea');
});

it('borrar a mitad tira la respuesta que venía de camino', async () => {
  job = { ...job, status: 'running' };
  await ask('algo privado');
  await pass(500);
  expect(host.textContent).toContain('Claude está pensando');
  await press('Borrar');
  expect(sent.at(-1)!.method).toBe('DELETE');
  job = { ...job, status: 'completed' };
  await pass(5000);
  expect(host.textContent).not.toMatch(/privado|Bator/);
});

it('si falla lo dice y se repite sin volver a escribirla', async () => {
  job = { ...job, status: 'failed', error: 'Claude: sin cuota' };
  await ask('hola');
  await pass(500);
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('sin cuota');
  job = { ...job, status: 'completed' };
  await press('Reintentar');
  await pass(500);
  expect(posts()[1]!.body!.messages).toEqual([{ role: 'user', text: 'hola' }]);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(host.textContent).toContain('Bator');
});
