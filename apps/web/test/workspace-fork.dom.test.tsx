import { act } from 'react';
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
    await act(async () => { root.render(<WorkspaceScreen workspaceId="origin" />); });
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

it('muestra completa la respuesta histórica y permite contraerla sin abrir el flujo', async () => {
  const previous = messages[1]!.text;
  messages[1]!.text = `Inicio ${'contenido '.repeat(80)} FIN DE RESPUESTA`;
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('scrollTo', () => {});
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<WorkspaceScreen workspaceId="origin" />); });
    const historical = host.querySelector<HTMLElement>('.chat-turn.historical')!;
    expect(historical.querySelector('.active-bubble')?.textContent).toContain('FIN DE RESPUESTA');
    const toggle = [...historical.querySelectorAll('button')].find((button) => button.textContent === 'Contraer respuesta')!;
    await act(async () => { toggle.click(); });
    expect(historical.textContent).not.toContain('FIN DE RESPUESTA');
    expect(historical.querySelector('.chat-flow')).toBeNull();
    await act(async () => { toggle.click(); });
    expect(historical.textContent).toContain('FIN DE RESPUESTA');
    expect(historical.textContent).toContain('Ver flujo del turno');
  } finally { messages[1]!.text = previous; act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('avisa si el navegador bloquea la pestaña sin crear la conversación', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  vi.stubGlobal('open', vi.fn(() => null));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('scrollTo', () => {});
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => { root.render(<WorkspaceScreen workspaceId="origin" />); });
    const button = host.querySelector<HTMLButtonElement>('button[aria-label="Bifurcar desde aquí"]')!;
    await act(async () => { button.click(); });
    expect(host.textContent).toContain('El navegador bloqueó la pestaña nueva');
    expect(fetchMock).not.toHaveBeenCalled();
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
