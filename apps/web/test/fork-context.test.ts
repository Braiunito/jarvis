import { describe, expect, it } from 'vitest';
import type { TranscriptMessage } from '@jarvis/contracts';
import { findForkTurn, forkContext } from '../src/ui/fork-context.js';
import type { Turn } from '../src/ui/turns.js';

const msg = (role: 'user' | 'assistant', text: string): TranscriptMessage => ({ role, text, at: null, kind: 'text', label: null, provenance: 'remote-transcript' });
const transcript = (key: string, prompt: string, answers: string[]): Turn => ({
  kind: 'transcript', key, at: null, prompt, answer: answers.at(-1) ?? null, attachments: [], parts: [{ kind: 'text', text: prompt }],
  messages: [msg('user', prompt), ...answers.map((answer) => msg('assistant', answer))],
});

const origin = { sessionId: 'sesion-original', host: 'bastion', provider: 'codex', workspaceId: 'w-original' };

describe('contexto de bifurcación', () => {
  const turns = [transcript('a', 'primera', ['respuesta 1']), transcript('b', 'segunda', ['respuesta 2', 'respuesta 3']), transcript('c', 'posterior', ['no incluir'])];
  it('corta antes de cualquier respuesta al bifurcar desde una pregunta', () => {
    const context = forkContext(turns, 'b', 'user', origin);
    expect(context).toContain('respuesta 1');
    expect(context).toContain('segunda');
    expect(context).not.toContain('respuesta 2');
    expect(context).not.toContain('posterior');
  });
  it('corta exactamente en la respuesta elegida', () => {
    const context = forkContext(turns, 'b', 'answer', origin, ['respuesta 2']);
    expect(context).toContain('respuesta 2');
    expect(context).not.toContain('respuesta 3');
    expect(context).not.toContain('posterior');
  });
  it('señala el contexto parcial y los adjuntos que no se copian', () => {
    const withAttachment = [{ ...turns[0]!, attachments: [{ name: 'imagen.png', mime: 'image/png', size: 10 }] }] as Turn[];
    expect(forkContext(withAttachment, 'a', 'answer', origin, undefined, true)).toContain('podrían no estar disponibles');
    expect(forkContext(withAttachment, 'a', 'answer', origin)).toContain('archivos adjuntos no se copian');
  });
  it('incluye una sola respuesta final por turno y referencia la sesión original', () => {
    const context = forkContext(turns, 'c', 'answer', origin);
    expect(context).toContain('respuesta 3');
    expect(context).not.toContain('respuesta 2');
    expect(context).toContain('sesion-original');
    expect(context).toContain('bastion');
    expect(context).toContain('/w/w-original');
  });
  it('usa el mensaje elegido como respuesta final de su turno', () => {
    const context = forkContext(turns, 'b', 'answer', origin, ['proceso anterior', 'respuesta elegida']);
    expect(context).toContain('respuesta elegida');
    expect(context).not.toContain('proceso anterior');
    expect(context).not.toContain('respuesta 3');
  });
  it('no adivina el punto si hay mensajes idénticos sin una identidad única', () => {
    const source = transcript('visible', 'igual', ['respuesta']);
    expect(findForkTurn(source, [transcript('full1', 'igual', ['respuesta']), transcript('full2', 'igual', ['respuesta'])])).toBeNull();
    expect(findForkTurn(source, [transcript('full', 'igual', ['respuesta'])])?.key).toBe('full');
  });
  it('rechaza un punto inexistente o demasiado grande', () => {
    expect(() => forkContext(turns, 'missing', 'answer', origin)).toThrow();
    expect(() => forkContext([transcript('x', 'x'.repeat(180_001), [])], 'x', 'user', origin)).toThrow('límite');
  });
});
