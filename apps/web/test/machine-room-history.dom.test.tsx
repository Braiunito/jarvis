import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FAST_MS } from '../src/ui/room/use-room-live.js';
import { base, message, RoomPage, type Json } from './room-harness.jsx';

let page: RoomPage;
beforeEach(() => { page = new RoomPage(); vi.useFakeTimers({ shouldAdvanceTime: true }); });
afterEach(() => page.close());

const all = Array.from({ length: 450 }, (_, index) => message(index + 1, 'agent', `Mensaje ${index + 1}`));
/** El servidor entrega de 200 en 200, del final hacia atrás. */
function serve(total: () => number): void {
  page.serve({ '/api/machine-room/room-a': (_body, _method, url) => {
    const before = Number(new URL(url, 'http://localhost').searchParams.get('before') ?? 9999);
    const available = all.slice(0, total()).filter((one) => (one['seq'] as number) < before);
    return { room: base, members: [], messages: available.slice(-200), has_older: available.length > 200 } satisfies Json;
  } });
}
const tick = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(FAST_MS); }); };
const asked = (query: string): boolean => page.calls.some((call) => call.url.includes(query));

it('trae las páginas que hagan falta hasta lo último leído, y las conserva al releer', async () => {
  serve(() => 450);
  window.localStorage.setItem('jarvis.room.last-read.room-a', '1');
  await page.open();
  expect(asked('before=251') && asked('before=51')).toBe(true);
  expect(page.all('[data-room-seq]')).toHaveLength(450);
  expect(page.text).toContain('449 mensajes nuevos');
  expect(page.$('.room-new').nextElementSibling?.getAttribute('data-room-seq')).toBe('2');
  // Cargarlos no es leerlos.
  expect(window.localStorage.getItem('jarvis.room.last-read.room-a')).toBe('1');
  const before = page.calls.length;
  await tick();
  expect(page.calls.length).toBeGreaterThan(before);
  expect(page.all('[data-room-seq]')).toHaveLength(450);
}, 20_000);

it('rellena el hueco si llegan más de 200 con la sala abierta', async () => {
  let total = 50;
  serve(() => total);
  window.localStorage.setItem('jarvis.room.last-read.room-a', '49');
  await page.open();
  expect(page.all('[data-room-seq]')).toHaveLength(50);
  total = 450;
  await tick();
  expect(asked('before=251') && asked('before=51')).toBe(true);
  expect(page.all('[data-room-seq]')).toHaveLength(450);
  expect(page.text).toContain('401 mensajes nuevos');
  expect(window.localStorage.getItem('jarvis.room.last-read.room-a')).toBe('49');
}, 20_000);
