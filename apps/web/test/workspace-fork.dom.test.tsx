import { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { WorkspaceScreen } from '../src/screens/workspace.jsx';
import { decodeForkDraft } from '../src/ui/fork-metadata.js';

const messages = [
  { role: 'user', text: 'Primera pregunta', at: '2026-11-01T10:00:00Z', kind: 'text', label: null, provenance: 'remote-transcript' },
  { role: 'assistant', text: 'Primera respuesta', at: '2026-11-01T10:00:01Z', kind: 'text', label: null, provenance: 'remote-transcript' },
  { role: 'user', text: 'Pregunta posterior', at: '2026-11-01T11:00:00Z', kind: 'text', label: null, provenance: 'remote-transcript' },
  { role: 'assistant', text: 'Respuesta posterior', at: '2026-11-01T11:00:01Z', kind: 'text', label: null, provenance: 'remote-transcript' },
];
vi.mock('../src/api/queries.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../src/api/queries.js')>();
  const mutation = { mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false, error: null };
  const query = { data: undefined, error: null, isLoading: false, fetchStatus: 'idle' };
  return {
    ...original,
    useWorkspace: () => ({ ...query, data: { workspace: { id: 'origin', ref: { host: 'bastion', provider: 'codex', sessionId: 'sid' }, cwd: '/project', createdAt: '2026-11-01T10:00:00Z' }, draft: { body: '', version: 0 }, runs: [], attachments: [] } }),
    useTranscript: () => ({ ...query, data: { messages, truncated: false, resumable: true } }),
    useUsage: () => query, useTarget: () => query, useModels: () => query,
    useRenameWorkspace: () => mutation, useSaveDraft: () => mutation,
    useCreateRun: () => mutation, useUploadAttachment: () => mutation, useCancelRun: () => mutation,
  };
});

const screen = <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WorkspaceScreen workspaceId="origin" /></QueryClientProvider>;

it('crea otra sesión y guarda solo el contexto hasta la respuesta elegida', async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.startsWith('/api/sessions/transcript')) return new Response(JSON.stringify({ messages, truncated: false }), { status: 200 });
    if (url === '/api/sessions/new') return new Response(JSON.stringify({ workspace: { id: 'child' } }), { status: 201 });
    if (url === '/api/workspaces/child/draft' && init?.method === 'PUT') return new Response('{}', { status: 200 });
    throw new Error(`unexpected ${url}`);
  });
  const tab = { opener: window, closed: false, location: { replace: vi.fn() }, close: vi.fn() };
  vi.stubGlobal('open', vi.fn(() => tab));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('scrollTo', () => {});
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(screen); });
    const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Bifurcar desde aquí"]');
    expect(buttons.length).toBeGreaterThanOrEqual(2);
    await act(async () => { buttons[1]!.click(); await new Promise((resolve) => setTimeout(resolve, 20)); });
    const call = fetchMock.mock.calls.find(([url]) => url === '/api/workspaces/child/draft');
    expect(call).toBeDefined();
    const body = JSON.parse(String(call![1]?.body)) as { body: string };
    const draft = decodeForkDraft(body.body);
    expect(draft?.body).toBe('');
    expect(draft?.context).toContain('Primera respuesta');
    expect(draft?.context).toContain('Sesión original: sid');
    expect(draft?.context).toContain('/w/origin');
    expect(draft?.context).not.toContain('Pregunta posterior');
    expect(tab.location.replace).toHaveBeenCalledWith('/w/child');
    expect(tab.opener).toBeNull();
    expect(window.location.pathname).not.toBe('/w/child');
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); window.history.replaceState({}, '', '/'); }
});

it('muestra completa la respuesta histórica y permite contraerla', async () => {
  const previous = messages[1]!.text;
  messages[1]!.text = `Inicio ${'contenido '.repeat(80)} FIN DE RESPUESTA`;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('scrollTo', () => {});
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(screen); });
    const historical = host.querySelector<HTMLElement>('.turn.past')!;
    expect(historical.querySelector('.answer')?.textContent).toContain('FIN DE RESPUESTA');
    const toggle = [...historical.querySelectorAll('button')].find((button) => button.textContent === 'Contraer respuesta')!;
    // Contraída se recorta a la vista, no del documento: buscar en la página la sigue encontrando.
    await act(async () => { toggle.click(); });
    expect(historical.querySelector('.answer-folded')?.textContent).toContain('FIN DE RESPUESTA');
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    await act(async () => { toggle.click(); });
    expect(historical.querySelector('.answer-folded')).toBeNull();
  } finally { messages[1]!.text = previous; act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('avisa si el navegador bloquea la pestaña sin crear la conversación', async () => {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL) => new Response('{"accounts":[]}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('open', vi.fn(() => null));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('scrollTo', () => {});
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(screen); });
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="Bifurcar desde aquí"]')!;
    await act(async () => { button.click(); });
    expect(host.textContent).toContain('El navegador bloqueó la pestaña nueva');
    // La caja de escribir pregunta por su cuenta si hay WhatsApp y dictado; de la bifurcación, nada.
    expect(fetchMock.mock.calls.map(([url]) => String(url)).filter((url) => !['/api/whatsapp', '/api/dictation'].includes(url))).toEqual([]);
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
