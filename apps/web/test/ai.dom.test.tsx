/** La IA en la interfaz: qué se le manda, que la tarea sobreviva a cerrar la hoja y que no pise lo que se escribe. */
import { act, useState, type JSX } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AiJob } from '@jarvis/contracts';
import { forgetAiTasks } from '../src/api/ai.js';
import { usePolish } from '../src/ui/ai/polish.jsx';
import { RenameButton, type Nameable } from '../src/ui/ai/rename.jsx';
import { runTitle } from '../src/ui/labels.js';

const STATE = { host: 'bastion', engines: [{ id: 'claude', available: true, remainingPercent: 9 }, { id: 'codex', available: true, remainingPercent: 80 }, { id: 'opencode', available: false, remainingPercent: null }], settings: { engine: 'claude', autoNames: false } };
let host: HTMLElement;
let root: Root;
let job: AiJob;
let sent: Array<{ url: string; method: string; body: unknown }>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  forgetAiTasks();
  sent = [];
  job = { id: 'j1', kind: 'names', status: 'running', engine: 'claude', done: 1, total: 3 };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    if (method !== 'GET') sent.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : null });
    const body = url === '/api/ai' ? STATE : url.endsWith('/undo') ? { job: { ...job, names: { ...job.names, undone: true } } } : url.startsWith('/api/ai/jobs/') ? { job } : { id: 'j1' };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const show = (ui: JSX.Element): Promise<void> => act(async () => { root.render(<QueryClientProvider client={new QueryClient()}>{ui}</QueryClientProvider>); });
const pass = (ms: number): Promise<void> => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const press = async (name: RegExp): Promise<void> => {
  const button = [...host.querySelectorAll('button')].find((one) => name.test(one.getAttribute('aria-label') ?? one.textContent ?? ''));
  if (!button) throw new Error(`no hay un botón ${String(name)} en: ${host.textContent}`);
  await act(async () => button.click());
};
const ref = (sessionId: string) => ({ host: 'bastion', provider: 'claude' as const, sessionId });
const ITEMS: Nameable[] = [{ ref: ref('a'), named: undefined }, { ref: ref('b'), named: 'ai' }, { ref: ref('c'), named: 'user' }];

it('renombra lo que no tiene nombre, sigue al cerrar la hoja y se deshace', async () => {
  await show(<RenameButton kind="sessions" items={ITEMS} />);
  await press(/^Renombrar sesiones$/);
  await pass(0);
  expect(host.textContent).toContain('Sin nombre propio: 1');
  expect(host.textContent).toContain('Todo lo que se ve en la lista: 2');
  expect(host.textContent).toContain('El que escribiste tú no se toca');
  expect(host.textContent).toContain('Le queda un 9 % de cuota');
  expect(host.querySelector<HTMLInputElement>('input[value="opencode"]')!.disabled).toBe(true);

  await press(/^Renombrar 1 sesión$/);
  expect(sent[0]).toEqual({ url: '/api/ai/names', method: 'POST', body: { engine: 'claude', sessions: [ref('a')] } });
  await pass(1000);
  expect(host.textContent).toContain('1 de 3, con Claude');

  await press(/^Seguir con otra cosa$/);
  await pass(400);
  expect(host.querySelector('dialog')).toBeNull();
  expect(host.querySelector('button')!.getAttribute('aria-label')).toBe('Renombrando…');

  job = { ...job, status: 'completed', done: 3, names: { changes: [{ kind: 'session', key: 'a', before: 'claude a1b2', after: 'Login con huella' }], kept: 0, skipped: 2 } };
  await pass(1000);
  await press(/^Renombrar sesiones$/);
  expect(host.textContent).toContain('1 sesión con nombre nuevo, con Claude.');
  expect(host.textContent).toContain('Login con huella');
  await press(/^Deshacer$/);
  await pass(0);
  expect(sent.at(-1)!.url).toBe('/api/ai/jobs/j1/undo');
  expect(host.textContent).toContain('Todo se llama como antes');
});

it('si la IA falla, lo dice y deja volver a intentarlo', async () => {
  await show(<RenameButton kind="runs" items={[{ ref: 'r1', named: undefined }]} />);
  await press(/^Renombrar trabajos$/);
  await press(/^Renombrar 1 trabajo$/);
  job = { ...job, status: 'failed', error: 'Claude: Usage limit reached' };
  await pass(1000);
  expect(host.querySelector('[role="alert"]')!.textContent).toBe('Claude: Usage limit reached');
  expect(host.textContent).toContain('Renombrar 1 trabajo');
  expect(sent[0]!.body).toMatchObject({ runs: ['r1'] });
});

function Box({ start }: { start: string }): JSX.Element {
  const [value, setValue] = useState(start);
  const polish = usePolish(value, setValue);
  return <>{polish.note}<output>{value}</output><button type="button" onClick={polish.run}>{polish.offered ? 'Ordenar' : 'nada'}</button><button type="button" onClick={() => setValue(`${value}!`)}>Escribir</button></>;
}

it('ordena el mensaje y lo deshace; si se escribe mientras tanto, gana lo escrito', async () => {
  const long = 'mira lo del pool '.repeat(8);
  await show(<Box start={long} />);
  await press(/^Ordenar$/);
  job = { ...job, kind: 'polish', status: 'completed', text: 'Arregla el pool.' };
  await pass(1000);
  expect(host.querySelector('output')!.textContent).toBe('Arregla el pool.');
  await press(/^Deshacer$/);
  expect(host.querySelector('output')!.textContent).toBe(long);

  await press(/^Ordenar$/);
  await press(/^Escribir$/);
  await pass(1000);
  expect(host.querySelector('output')!.textContent).toBe(`${long}!`);
});

it('un mensaje corto no se ofrece ordenar, y un trabajo con nombre se llama por él', async () => {
  await show(<Box start="hola" />);
  expect(host.textContent).toContain('nada');
  expect(runTitle({ id: 'r1', title: 'Login con huella', promptPreview: 'eh mira' })).toBe('Login con huella');
  expect(runTitle({ id: 'r1', title: null, promptPreview: 'eh mira' })).toBe('eh mira');
});
