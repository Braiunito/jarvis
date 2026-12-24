/** Las filas de los agentes: qué se ve cerradas, qué hay dentro y qué no se pierde al resumir. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { RunEvent } from '@jarvis/contracts';
import { readActivity } from '../src/ui/activity.js';
import { AgentGroup, StepList } from '../src/ui/steps.jsx';

const T0 = Date.UTC(2026, 11, 24, 12);
let seq = 0;
const ev = (second: number, type: string, payload: unknown): RunEvent => ({ runId: 'r', seq: seq++, at: new Date(T0 + second * 1000).toISOString(), type, payload }) as RunEvent;
const launch = (id: string, title: string): RunEvent => ev(1, 'agent.tool', { tool: { id, name: 'Agent', status: 'started', input: { description: title, prompt: `${title}, con todo detalle`, subagent_type: 'Explore' } } });
const step = (id: string, parent: string, status: string): RunEvent => ev(2, 'agent.tool', { tool: { id, name: 'Bash', status, input: { command: 'npm test' }, parent } });

let host: HTMLElement;
let root: Root;
beforeEach(() => { host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const rows = () => [...host.querySelectorAll<HTMLElement>('.agent-row')];
const open = (row: HTMLElement) => act(() => row.querySelector<HTMLButtonElement>('.step-line')!.click());

it('dice cuántos trabajan, y cada fila abre su encargo, sus pasos y su informe', () => {
  const { items } = readActivity([launch('a', 'Repasar los tests'), launch('b', 'Mirar los índices'), step('a1', 'a', 'started'), step('a1', 'a', 'completed'),
    ev(9, 'agent.tool', { tool: { id: 'a', status: 'completed', output: 'Pasan **todos**.' } })]);
  const group = items.find((item) => item.kind === 'agents')!;
  act(() => root.render(<AgentGroup steps={group.kind === 'agents' ? group.steps : []} />));
  expect(host.querySelector('.agents-head')!.textContent).toBe('2 agentes, 1 trabajando');
  const [first, second] = rows();
  expect(first!.querySelector('.step-line')!.getAttribute('aria-expanded')).toBe('false');
  expect(first!.textContent).toContain('Terminó en 1 paso');
  expect(first!.textContent).not.toContain('con todo detalle');
  open(first!);
  expect(first!.querySelector('.step-line')!.getAttribute('aria-expanded')).toBe('true');
  expect(first!.querySelector('.agent-report strong')!.textContent).toBe('todos');
  for (const text of ['con todo detalle', 'npm test']) expect(first!.textContent).toContain(text);
  expect(second!.textContent).toContain('Empezando');
});

it('una lista larga se resume, pero nunca esconde a quien sigue trabajando', () => {
  const many = Array.from({ length: 14 }, (_, i) => ev(1, 'agent.tool', { tool: { id: `s${i}`, name: 'Read', status: 'completed', input: { file_path: `/f${i}` } } }));
  const { steps } = readActivity([...many, launch('z', 'El último')]);
  act(() => root.render(<StepList steps={steps} />));
  expect(host.textContent).toContain('El último');
  expect(host.textContent).not.toContain('/f13');
});
