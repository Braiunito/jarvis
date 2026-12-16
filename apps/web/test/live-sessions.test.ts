import { describe, expect, it } from 'vitest';
import type { Run, SessionSummary, Workspace } from '@jarvis/contracts';
import { liveFor, liveSessions } from '../src/ui/live-sessions.jsx';

const run = (id: string, workspaceId: string, status: Run['status'], at: string): Run =>
  ({ id, workspaceId, status, createdAt: `2026-11-30T${at}:00.000Z` } as Run);

describe('sesiones en trabajo', () => {
  it('una por sesión: la que tiene el turno, con lo que espera detrás; lo terminado no cuenta', () => {
    const live = liveSessions([
      run('q', 'a', 'queued', '09:00'), run('r', 'a', 'running', '10:00'), run('done', 'b', 'completed', '11:00'),
      run('only', 'c', 'queued', '12:00'), run('new', 'd', 'preparing', '11:30'),
    ]);
    expect([...live.keys()]).toEqual(['d', 'a', 'c']);
    expect(live.get('a')).toMatchObject({ run: { id: 'r' }, queued: 1 });
    expect(live.get('c')).toMatchObject({ run: { id: 'only' }, queued: 0 });
  });

  it('una tarjeta anterior a su workspace se reconoce por la referencia', () => {
    const live = liveSessions([run('r', 'a', 'running', '10:00')]);
    const ref = (sessionId: string) => ({ host: 'serverB', provider: 'claude' as const, sessionId });
    const card = (sessionId: string): SessionSummary => ({ workspaceId: null, ref: ref(sessionId) } as SessionSummary);
    const workspaces = [{ id: 'a', ref: ref('s1') } as Workspace];
    expect(liveFor(live, card('s1'), workspaces)?.run.id).toBe('r');
    expect(liveFor(live, card('s2'), workspaces)).toBeUndefined();
  });
});
