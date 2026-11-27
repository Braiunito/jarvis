import { describe, expect, it } from 'vitest';
import type { Run, Workspace } from '@jarvis/contracts';
import { ApiError } from '../src/api/client.js';
import { awaitingTranscriptIndex } from '../src/api/queries.js';

const workspace = { sessionLaunched: true } as Workspace;
const run = { startsSession: true, startedAt: '2026-11-27T12:00:00Z' } as Run;
const missing = new ApiError(404, { code: 'NOT_FOUND', message: 'the index does not know session abc', retryable: false, requestId: 'req' });

describe('espera de indexación de una sesión nueva', () => {
  it('reintenta durante la indexación y deja de ocultar el error después', () => {
    expect(awaitingTranscriptIndex(workspace, [run], missing, Date.parse('2026-11-27T12:02:00Z'))).toBe(true);
    expect(awaitingTranscriptIndex(workspace, [run], missing, Date.parse('2026-11-27T12:06:00Z'))).toBe(false);
  });
  it('no oculta otros errores ni sesiones existentes', () => {
    expect(awaitingTranscriptIndex(workspace, [], missing)).toBe(false);
    expect(awaitingTranscriptIndex(workspace, [run], new Error('red'))).toBe(false);
    expect(awaitingTranscriptIndex({ ...workspace, sessionLaunched: false }, [], missing)).toBe(true);
  });
});
