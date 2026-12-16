import { describe, expect, it } from 'vitest';
import { FakeSessionIndex } from '@jarvis/testkit';
import { openDatabase } from '../src/platform/db.js';
import { fixedClock } from '../src/platform/clock.js';
import { MIGRATIONS } from '../src/platform/migrations.js';
import { buildServices } from '../src/services.js';

describe('identidad de una bifurcación', () => {
  it('conserva la marca al renombrar y reabrir la sesión', () => {
    const services = buildServices({ db: openDatabase({ path: ':memory:' }), clock: fixedClock('2026-11-27T12:00:00Z'), index: new FakeSessionIndex() as never, model: null, config: { hosts: ['bastion'], bastionHost: 'bastion', spoolRoot: '/tmp/jarvis-fork-test' } });
    const user = { userId: 'u1', username: 'test' };
    const fork = services.workspaces.startSession({ host: 'bastion', provider: 'codex', isFork: true }, user);
    const regular = services.workspaces.startSession({ host: 'bastion', provider: 'codex' }, user);
    services.titles.setByUser(fork.id, 'Título nuevo');
    expect(services.workspaces.require(fork.id).isFork).toBe(true);
    expect(services.workspaces.require(regular.id).isFork).toBe(false);
    services.db.close();
  });
  it('recupera ramas antiguas con un borrador o un trabajo marcado', () => {
    const db = openDatabase({ path: ':memory:' });
    db.exec('CREATE TABLE workspaces (id TEXT PRIMARY KEY); CREATE TABLE drafts (workspace_id TEXT, body TEXT); CREATE TABLE runs (workspace_id TEXT, prompt TEXT);');
    db.exec("INSERT INTO workspaces VALUES ('draft'), ('run'), ('plain'); INSERT INTO drafts VALUES ('draft', '[jarvis-fork-draft-v1] test'); INSERT INTO runs VALUES ('run', 'pregunta [jarvis-fork-context-v1 length=5]');");
    db.exec(MIGRATIONS.find((item) => item.name === 'workspace_forks')!.sql);
    expect(db.prepare('SELECT id, is_fork FROM workspaces ORDER BY id').all()).toEqual([{ id: 'draft', is_fork: 1 }, { id: 'plain', is_fork: 0 }, { id: 'run', is_fork: 1 }]);
    db.close();
  });
});
