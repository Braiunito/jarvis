/** El esqueleto de un trabajo: lo justo para dibujar sus pasos, sin una sola salida de herramienta. */
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@jarvis/contracts';
import { outline } from '../src/runs/outline.js';

const ev = (seq: number, type: string, payload: unknown): RunEvent =>
  ({ runId: 'r', seq, at: '2026-12-01T10:00:00.000Z', type, payload } as unknown as RunEvent);

describe('outline', () => {
  it('conserva qué herramienta fue y sobre qué, y deja fuera entradas largas y salidas', () => {
    const [start, end] = outline([
      ev(0, 'agent.tool', { sessionId: 's', tool: { id: 'a', name: 'Write', status: 'started', input: { file_path: '/srv/app/a.ts', content: 'x'.repeat(9000) } } }),
      ev(1, 'agent.tool', { tool: { id: 'a', status: 'error', output: 'y'.repeat(9000) } }),
    ]);
    expect(start!.payload).toEqual({ tool: { id: 'a', name: 'Write', status: 'started', input: { file_path: '/srv/app/a.ts' } } });
    expect(end!.payload).toEqual({ tool: { id: 'a', status: 'error' } });
  });

  it('de un vídeo visto pasa qué informe abrir, y no el informe', () => {
    const [, end] = outline([
      ev(0, 'agent.tool', { tool: { id: 'a', name: 'mcp__jarvis__ver_medio', status: 'started', input: { ruta: '/a.mp4', que: 'qué falla' } } }),
      ev(1, 'agent.tool', { tool: { id: 'a', status: 'completed', output: 'El informe.\n\nCarpeta: /s/runs/r1/media/0123456789abcdef\n- informe.md' } }),
    ]);
    expect(end!.payload).toEqual({ tool: { id: 'a', status: 'completed', media: '0123456789abcdef' } });
  });

  it('entiende la orden de Codex como lista y la recorta', () => {
    const [event] = outline([ev(0, 'agent.tool', { tool: { name: 'shell', status: 'completed', input: ['bash', '-lc', `echo ${'a'.repeat(500)}`] } })]);
    const input = (event!.payload as { tool: { input: string[] } }).tool.input;
    expect(input.slice(0, 2)).toEqual(['bash', '-lc']);
    expect(input[2]!.length).toBeLessThanOrEqual(161);
  });

  it('de lo compactado pasa los datos de la herramienta y del texto no pasa nada', () => {
    const [compacted, text, result] = outline([
      ev(0, 'agent.tool', { compacted: true, digest: 'sha256:x', originalBytes: 9, summary: 'Edit', tool: { id: 'a', name: 'Edit', hint: '/a.ts' } }),
      ev(1, 'agent.text', { text: 'algo que se dijo' }),
      ev(2, 'agent.result', { ok: true, text: 'algo que se dijo', turns: 2, costUsd: 0.1, durationMs: 900 }),
    ]);
    expect(compacted!.payload).toEqual({ tool: { id: 'a', name: 'Edit', hint: '/a.ts' } });
    expect(text!.payload).toEqual({});
    expect(result!.payload).toEqual({ ok: true, turns: 2, costUsd: 0.1, durationMs: 900 });
  });

  it('los pasos de otro agente siguen diciendo de quién son, también compactados', () => {
    const [step, old, task, compactedTask] = outline([
      ev(0, 'agent.tool', { tool: { id: 'x', name: 'Read', status: 'started', input: { file_path: '/a.ts' }, parent: 'a' } }),
      ev(1, 'agent.tool', { compacted: true, tool: { id: 'x', name: 'Read', hint: '/a.ts', parent: 'a' } }),
      ev(2, 'agent.raw', { payload: { subtype: 'task_started', task_id: 'r2', title: 'Repasar los tests', agent: 'codex', host: 'goro1', prompt: 'largo' } }),
      ev(3, 'agent.raw', { compacted: true, summary: 'task_started', task: { subtype: 'task_started', task_id: 'r2', title: 'Repasar los tests' } }),
    ]);
    expect(step!.payload).toMatchObject({ tool: { parent: 'a' } });
    expect(old!.payload).toMatchObject({ tool: { parent: 'a' } });
    expect(task!.payload).toEqual({ payload: { subtype: 'task_started', task_id: 'r2', title: 'Repasar los tests', agent: 'codex', host: 'goro1' } });
    expect(compactedTask!.payload).toEqual({ payload: { subtype: 'task_started', task_id: 'r2', title: 'Repasar los tests' } });
  });

  it('una tarea en segundo plano sigue pudiendo emparejarse con quien la lanzó', () => {
    const [event] = outline([ev(0, 'agent.raw', { payload: { subtype: 'task_notification', task_id: 't', tool_use_id: 'a', status: 'completed', duration_ms: 10, summary: 'largo'.repeat(200) } })]);
    expect(event!.payload).toEqual({ payload: { subtype: 'task_notification', task_id: 't', tool_use_id: 'a', status: 'completed', duration_ms: 10 } });
  });
});
