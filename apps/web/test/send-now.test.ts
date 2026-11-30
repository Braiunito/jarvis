import { describe, expect, it } from 'vitest';
import { canInject as contractRule, EFFORT_LEVELS, type Run } from '@jarvis/contracts';
import { canInject } from '../src/ui/send-now.js';
import { currentEngine } from '../src/ui/engine.js';
import { EFFORT_CHOICES } from '../src/ui/labels.js';

const run = (patch: Partial<Run>): Run => ({
  id: 'r', provider: 'claude', executionHost: 'bastion', permissionProfile: 'auto', status: 'running',
  injectable: true, model: null, createdAt: '2026-11-30T10:00:00.000Z', finishedAt: null, ...patch,
} as Run);

describe('las copias de la consola dicen lo mismo que el contrato', () => {
  it('quién puede entrar en un turno en marcha', () => {
    const profiles = ['safe', 'auto', 'yolo'] as const;
    for (const mine of profiles) for (const theirs of profiles) for (const injectable of [true, false])
      for (const status of ['preparing', 'running', 'cancelling'] as const) {
        const message = run({ permissionProfile: mine, status: 'queued' });
        const target = run({ permissionProfile: theirs, injectable, status });
        expect(canInject(message, target)).toBe(contractRule(message, target));
      }
  });

  it('los niveles de effort', () => { expect(EFFORT_CHOICES).toEqual(EFFORT_LEVELS); });
});

describe('con qué está trabajando la sesión', () => {
  const indexed = { model: 'claude-opus-5-5', effort: 'high', messages: [] };

  it('el trabajo en marcha manda, y no hereda el effort de otro modelo', () => {
    expect(currentEngine(indexed, [run({ reportedModel: 'claude-haiku-5-5' })])).toEqual({ model: 'claude-haiku-5-5', effort: null });
    expect(currentEngine(indexed, [run({ reportedModel: 'claude-opus-5-5' })])).toEqual({ model: 'claude-opus-5-5', effort: 'high' });
  });

  it('sin trabajos, lo que diga el índice; lo hablado después en la terminal también gana', () => {
    expect(currentEngine(indexed, [])).toEqual({ model: 'claude-opus-5-5', effort: 'high' });
    const old = run({ status: 'completed', reportedModel: 'claude-haiku-5-5', finishedAt: '2026-11-30T10:01:00.000Z' });
    const later = { ...indexed, messages: [{ role: 'assistant' as const, at: '2026-11-30T12:00:00.000Z', text: 'x', kind: 'text' as const, label: null, provenance: 'remote-transcript' as const }] };
    expect(currentEngine(later, [old]).model).toBe('claude-opus-5-5');
  });
});
