/** El informe de un vídeo: sus fotogramas en su sitio, y ni una imagen que no sea de su carpeta. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { MediaView, RunEvent } from '@jarvis/contracts';
import { readActivity } from '../src/ui/activity.js';
import { Flow } from '../src/ui/chat/flow.jsx';
import { reportPieces } from '../src/ui/media-sheet.jsx';

const ID = '0123456789abcdef';
const FRAME = { file: 'fotogramas/00-02-rotulo.jpg', at: 62, what: 'Un rótulo azul' };
const MEDIA: MediaView = {
  id: ID, runId: 'r1', name: 'demo.mp4', wanted: 'dónde falla', status: 'completed', error: null, seconds: 95, model: 'gpt-6.3-astra', transcript: true,
  report: `Falla **al guardar**.\n\n![rótulo](${FRAME.file})\n\n![](https://fuera.example/x.png)\n\nY después nada.\n\n![rótulo](${FRAME.file})`,
  frames: [FRAME], createdAt: '2026-12-24T10:00:00.000Z', finishedAt: '2026-12-24T10:01:00.000Z',
};
let host: HTMLElement;
let root: Root;
beforeEach(() => {
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ media: MEDIA }), { status: 200 })));
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('parte el informe donde van sus fotogramas, una vez cada uno, y deja fuera cualquier otra imagen', () => {
  expect(reportPieces(MEDIA.report!, MEDIA.frames)).toEqual([
    { kind: 'text', text: 'Falla **al guardar**.' }, { kind: 'frame', frame: FRAME }, { kind: 'text', text: 'Y después nada.' },
  ]);
  expect(reportPieces('', [])).toEqual([]);
});

it('el paso ofrece abrirlo sólo cuando está, y no lo pide hasta que se abre', async () => {
  const at = (second: number): string => new Date(Date.UTC(2026, 11, 24, 10, 0, second)).toISOString();
  const events = [
    { runId: 'r1', seq: 1, at: at(1), type: 'agent.tool', payload: { tool: { id: 'a', name: 'mcp__jarvis__ver_medio', input: { ruta: '/demo.mp4', que: 'dónde falla' }, status: 'started' } } },
    { runId: 'r1', seq: 2, at: at(60), type: 'agent.tool', payload: { tool: { id: 'a', status: 'completed', output: `x\n\nCarpeta: /s/r1/media/${ID}` } } },
  ] as unknown as RunEvent[];
  const show = (list: RunEvent[]): Promise<void> => act(async () => {
    root.render(<QueryClientProvider client={new QueryClient()}><Flow activity={readActivity(list)} live={false} /></QueryClientProvider>);
  });
  const open = (): HTMLButtonElement | undefined => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Abrir el informe');
  await show(events.slice(0, 1));
  expect(open()).toBeUndefined();
  await show(events);
  expect(fetch).not.toHaveBeenCalled();
  await act(async () => open()!.click());
  await vi.waitFor(async () => { await act(async () => undefined); expect(document.body.textContent).toContain('Y después nada.'); });
  const images = [...document.querySelectorAll('.media-frame img')].map((image) => image.getAttribute('src'));
  expect(images).toEqual([`/api/media/${ID}/files/${FRAME.file}`]);
  expect(document.body.textContent).toContain('01:02');
  expect([...document.querySelectorAll('.media-files a')].map((link) => link.getAttribute('download'))).toEqual(['demo-transcripcion.md', 'demo-informe.md']);
});
