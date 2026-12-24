/** El flujo de un trabajo: uno por trabajo, sin repetidos, en orden, y que no se quede muerto. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RunEvent } from '@jarvis/contracts';
import { resetRunStreams, useRunStream } from '../src/api/run-stream.js';

class Source {
  static CLOSED = 2;
  static all: Source[] = [];
  readyState = 1;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  handlers = new Map<string, (message: { data: string }) => void>();
  constructor(public url: string) { Source.all.push(this); }
  addEventListener(name: string, handler: (message: { data: string }) => void): void { this.handlers.set(name, handler); }
  close(): void { this.readyState = 2; }
  send(seq: number, type: RunEvent['type'] = 'agent.text'): void { this.handlers.get('run.event')!({ data: JSON.stringify({ runId: 'r', seq, at: '2026-12-01T10:00:00Z', type, payload: {} } satisfies Partial<RunEvent>) }); }
}

let host: HTMLDivElement;
let root: Root;
const Seqs = (): React.JSX.Element => { const { events, connected, ended } = useRunStream('r'); return <p>{events.map((event) => event.seq).join(' ')}|{connected ? 'sí' : 'no'}|{ended ? 'fin' : ''}</p>; };
const show = async (many: number): Promise<void> => { await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}>{Array.from({ length: many }, (_, index) => <Seqs key={index} />)}</QueryClientProvider>); }); };
const frame = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(80); }); };
const seen = (): string[] => [...host.querySelectorAll('p')].map((one) => one.textContent ?? '');

beforeEach(() => { Source.all = []; vi.stubGlobal('EventSource', Source); vi.useFakeTimers(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); resetRunStreams(); host.remove(); vi.useRealTimers(); vi.unstubAllGlobals(); });

it('lo miran varios con una sola conexión, sin repetidos y en orden', async () => {
  await show(3);
  expect(Source.all).toHaveLength(1);
  const [source] = Source.all;
  act(() => source!.onopen?.());
  for (const seq of [1, 3, 2, 3, 1]) source!.send(seq);
  await frame();
  expect(seen()).toEqual(['1 2 3|sí|', '1 2 3|sí|', '1 2 3|sí|']);
});

it('si el servidor responde con un error se vuelve a abrir, sin perder ni repetir nada', async () => {
  await show(1);
  const [first] = Source.all;
  act(() => first!.onopen?.());
  first!.send(1);
  await frame();
  // Un corte normal lo reintenta el navegador: aquí no se hace nada.
  first!.readyState = 0;
  act(() => first!.onerror?.());
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(Source.all).toHaveLength(1);
  first!.readyState = 2;
  act(() => first!.onerror?.());
  expect(seen()).toEqual(['1|no|']);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); });
  expect(Source.all).toHaveLength(2);
  act(() => Source.all[1]!.onopen?.());
  Source.all[1]!.send(1); Source.all[1]!.send(2);
  await frame();
  expect(seen()).toEqual(['1 2|sí|']);
});

it('terminado no se vuelve a abrir, y sin nadie mirando se cierra', async () => {
  await show(1);
  const [source] = Source.all;
  source!.send(1);
  await act(async () => { source!.handlers.get('run.ended')!({ data: '{}' }); });
  expect(seen()).toEqual(['1|no|fin']);
  await show(0);
  await show(1);
  expect(Source.all).toHaveLength(1);
  expect(seen()).toEqual(['1|no|fin']);
});
