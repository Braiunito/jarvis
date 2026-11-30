import { act, type JSX } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import type { Run } from '@jarvis/contracts';
import { QueueNotice } from '../src/screens/workspace.jsx';

const run = (patch: Partial<Run>): Run => ({
  id: 'queued', provider: 'claude', executionHost: 'bastion', permissionProfile: 'auto', status: 'queued', ...patch,
} as Run);

afterEach(() => vi.unstubAllGlobals());

async function mount(node: (client: QueryClient) => JSX.Element, check: (host: HTMLElement, render: (next: JSX.Element) => Promise<void>) => Promise<void>) {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  const render = (element: JSX.Element) => act(async () => root.render(<QueryClientProvider client={client}>{element}</QueryClientProvider>));
  try { await render(node(client)); await check(host, render); } finally { act(() => root.unmount()); host.remove(); }
}

const labels = (host: HTMLElement) => [...host.querySelectorAll('button')].map((button) => button.textContent?.trim());

it('explica la espera y permite volver al trabajo que está en curso', async () => {
  const target = document.createElement('div'); target.id = 'turn-rrunning'; document.body.append(target);
  const scroll = vi.fn(); target.scrollIntoView = scroll;
  await mount(() => <QueueNotice run={run({})} blocking={run({ id: 'running', status: 'preparing' })} />, async (host, render) => {
    expect(host.textContent).toContain('cuando termine el trabajo anterior');
    expect(labels(host)).toEqual(['Ir al trabajo en curso']);
    await act(async () => host.querySelector('button')!.click());
    expect(scroll).toHaveBeenCalledOnce();
    await render(<QueueNotice run={run({})} />);
    expect(host.textContent).toContain('cuando haya disponibilidad');
    expect(host.querySelector('button')).toBeNull();
  });
  target.remove();
});

it('ofrece enviar ahora sólo si el turno en marcha admite mensajes', async () => {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ run: run({}) }), { status: 202, headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  const live = run({ id: 'running', status: 'running', injectable: true });
  await mount(() => <QueueNotice run={run({})} blocking={live} />, async (host, render) => {
    expect(labels(host)).toContain('Enviar ahora');
    await act(async () => host.querySelector('button')!.click());
    expect(String((fetch.mock.calls[0] as unknown[])[0])).toContain('/api/runs/queued/send-now');
    // Un mensaje que pedía menos permiso no puede entrar en un turno que tiene más.
    await render(<QueueNotice run={run({ permissionProfile: 'safe' })} blocking={live} />);
    expect(labels(host)).toContain('Interrumpir y enviar');
    expect(labels(host)).not.toContain('Enviar ahora');
    await render(<QueueNotice run={run({ steeringIntoRunId: 'running' })} blocking={live} />);
    expect(host.textContent).toContain('Entregando');
    expect(labels(host)).toEqual(['Ir al trabajo en curso']);
  });
});
