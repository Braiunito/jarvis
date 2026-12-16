import { expect, it } from 'vitest';
import type { SessionSummary } from '@jarvis/contracts';
import { groupSessions } from '../src/screens/explorer.js';

it('agrupa por servidor y ordena servidores y sesiones por actividad reciente', () => {
  const session = (host: string, id: string, cwd: string, lastActivityAt: string): SessionSummary => ({
    ref: { host, provider: 'codex', sessionId: id }, cwd, lastActivityAt,
    title: id, sourceRoot: null, messageCount: 1, startedAt: null, preview: null, model: null,
    workspaceId: null, workspaceTitle: null, empty: false, resumable: true,
  });
  const groups = groupSessions([
    session('zeus', 'old', '/a/proyecto', '2026-11-01T00:00:00Z'),
    session('bastion', 'mid', '/a/proyecto', '2026-11-02T00:00:00Z'),
    session('zeus', 'new', '/b/otro', '2026-11-03T00:00:00Z'),
  ]);
  expect(groups.map((group) => group.name)).toEqual(['zeus', 'bastion']);
  expect(groups[0]!.sessions.map((row) => row.ref.sessionId)).toEqual(['new', 'old']);
  const duplicates = groupSessions([
    session('zeus', 'same', '/a', '2026-11-01T00:00:00Z'),
    session('zeus', 'same', '/a', '2026-11-03T00:00:00Z'),
    session('bastion', 'same', '/a', '2026-11-02T00:00:00Z'),
  ]);
  expect(duplicates.flatMap((group) => group.sessions)).toHaveLength(2);
  expect(duplicates[0]!.sessions[0]!.lastActivityAt).toBe('2026-11-03T00:00:00Z');
});
