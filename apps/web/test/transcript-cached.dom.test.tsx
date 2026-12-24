/** Al abrir una conversación se enseña la última lectura y se cambia por la de verdad en cuanto llega. */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Workspace } from '@jarvis/contracts';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useTranscript } from '../src/api/queries.js';

const workspace = { id: 'w', ref: { host: 'otra', provider: 'claude', sessionId: 's' } } as unknown as Workspace;

function Probe() {
  const { data, isFetching } = useTranscript(workspace);
  return <p>{data?.messages[0]?.text ?? 'nada'}{data?.cachedAt && isFetching ? ' (actualizando)' : ''}</p>;
}

it('pide la guardada una vez, luego la real, y ahí se queda', async () => {
  const answers: Array<(body: object) => void> = [];
  const fetchMock = vi.fn((_input: RequestInfo | URL) => new Promise<Response>((resolve) => {
    answers.push((body) => resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })));
  }));
  vi.stubGlobal('fetch', fetchMock);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const settle = (): Promise<void> => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  const urls = (): string[] => fetchMock.mock.calls.map(([url]) => String(url));
  try {
    await act(async () => { root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><Probe /></QueryClientProvider>); });
    expect(urls()).toHaveLength(1);
    expect(urls()[0]).toContain('&cached=1');
    answers[0]!({ messages: [{ text: 'la de antes' }], truncated: false, cachedAt: '2026-01-01T00:00:00.000Z' });
    await settle();
    expect(host.textContent).toBe('la de antes (actualizando)');
    expect(urls()).toHaveLength(2);
    expect(urls()[1]).not.toContain('cached');
    answers[1]!({ messages: [{ text: 'la de ahora' }], truncated: false });
    await settle();
    expect(host.textContent).toBe('la de ahora');
    expect(urls()).toHaveLength(2);
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
