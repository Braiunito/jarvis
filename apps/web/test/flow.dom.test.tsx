/**
 * El recorrido de un trabajo, montado.
 *
 * Lo que sólo se ve pintando: que la respuesta del agente se lee una vez —Claude cierra el turno con
 * un resultado que repite su último mensaje—, que se lee entera, con su formato y con enlaces que se
 * pueden pulsar, y que lo de la máquina se cuenta sin confundirlo con lo que dijo.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { RunEvent } from '@jarvis/contracts';
import { readActivity } from '../src/ui/activity.js';
import { Flow } from '../src/ui/chat/flow.jsx';

let host: HTMLDivElement;
let root: Root;
let seq = 0;
const event = (type: string, payload: Record<string, unknown>): RunEvent => {
  seq += 1;
  return { runId: 'r1', seq, at: new Date(Date.UTC(2026, 10, 7, 10, 0, seq)).toISOString(), type, payload } as unknown as RunEvent;
};
const show = (events: RunEvent[], props: Partial<Parameters<typeof Flow>[0]> = {}): void => { act(() => { root.render(<Flow activity={readActivity(events)} live={false} {...props} />); }); };

beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('la respuesta se lee una vez aunque el resultado la repita; si es distinta, también', () => {
  const text = 'Falta un `finally` en el manejador de reintentos.';
  show([event('agent.started', { model: 'claude-opus-5' }), event('agent.text', { text }), event('agent.result', { ok: true, text, turns: 3 })]);
  expect(host.querySelectorAll('.answer')).toHaveLength(1);
  show([event('agent.text', { text: 'Miro el log.' }), event('agent.result', { ok: true, text: 'El pool no devuelve conexiones.' })]);
  expect(host.textContent).toContain('Miro el log.');
  expect(host.textContent).toContain('El pool no devuelve conexiones.');
});

it('no se corta, tiene formato y sus enlaces no van dentro de un botón', () => {
  show([event('agent.text', { text: `${'Una línea de explicación bastante larga. '.repeat(40)}[el PR](https://example.com/pr/1) **fin**` })]);
  expect(host.textContent).not.toContain('…');
  const link = host.querySelector('a.md-link');
  expect(link?.getAttribute('href')).toBe('https://example.com/pr/1');
  expect(link?.closest('button')).toBeNull();
  expect(host.querySelector('strong')?.textContent).toBe('fin');
});

it('copiar da el Markdown tal cual, y sólo lo ofrecen las respuestas', async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('isSecureContext', true);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
  const text = 'Cambia `pool.max` a **40** y reinicia.';
  show([event('agent.tool', { tool: { id: 'a', name: 'Bash', input: { command: 'ls' }, status: 'started' } }), event('agent.text', { text })]);
  const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Copiar la respuesta"]');
  expect(buttons).toHaveLength(1);
  await act(async () => { buttons[0]!.click(); });
  expect(writeText).toHaveBeenCalledWith(text);
  expect(buttons[0]!.getAttribute('title')).toBe('Copiado');
});

it('bifurcar entrega todo lo dicho hasta esa respuesta, y nada de después', () => {
  const onFork = vi.fn();
  show([event('agent.text', { text: 'Uno' }), event('agent.text', { text: 'Dos' }), event('agent.text', { text: 'Tres' })], { onFork });
  const buttons = host.querySelectorAll<HTMLButtonElement>('button[aria-label="Bifurcar desde aquí"]');
  expect(buttons).toHaveLength(3);
  act(() => buttons[1]!.click());
  expect(onFork).toHaveBeenCalledWith(['Uno', 'Dos']);
});

it('muchos pasos seguidos se cuentan en una línea que se abre; en marcha se ven sin abrirla', () => {
  const steps = ['a', 'b', 'c', 'd'].flatMap((id) => [event('agent.tool', { tool: { id, name: 'Read', input: { file_path: `/src/${id}.ts` }, status: 'started' } }), event('agent.tool', { tool: { id, status: 'completed', output: '' } })]);
  show(steps);
  const summary = host.querySelector<HTMLButtonElement>('.step-summary')!;
  expect(summary.textContent).toContain('4 lecturas');
  expect(host.textContent).not.toContain('d.ts');
  act(() => summary.click());
  expect(host.textContent).toContain('d.ts');
  show(steps, { live: true });
  expect(host.textContent).toContain('d.ts');
});
