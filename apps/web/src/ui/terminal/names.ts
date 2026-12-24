/**
 * Cómo se llama una terminal para quien la mira.
 *
 * En la máquina es `jarvis-claude-3f2a…`, que no le dice nada a nadie. Si dentro hay una sesión que
 * se conoce, se llama como ella; si es la de un trabajo, por lo que se pidió.
 */
import type { Run, SessionSummary, TerminalSession } from '@jarvis/contracts';
import { runTitle } from '../labels.js';
import { sessionText } from '../session-text.js';

/** El mismo nombre que le pone el core: `tmux.ts`, `sessionName`. */
export const tmuxName = (provider: string, sessionId: string): string =>
  `jarvis-${`${provider}-${sessionId}`.replace(/[^A-Za-z0-9_.-]/g, '-').slice(0, 60)}`;

export interface TerminalName { title: string; detail: string; provider: string | null }

export function nameTerminal(name: string, host: string, sessions: SessionSummary[], runs: Run[]): TerminalName {
  if (name.startsWith('jarvis-run-')) {
    const run = runs.find((candidate) => name === `jarvis-run-${candidate.id}` || name.endsWith(candidate.id));
    return { title: run ? runTitle(run, 90) : 'Trabajo en marcha', detail: 'La consola de un trabajo', provider: run?.provider ?? null };
  }
  const provider = /^jarvis-(claude|codex|opencode)-/.exec(name)?.[1] ?? null;
  const session = sessions.find((candidate) => candidate.ref.host === host && tmuxName(candidate.ref.provider, candidate.ref.sessionId) === name);
  const known = sessionText(session?.workspaceTitle) ?? sessionText(session?.title);
  if (known) return { title: known, detail: provider ?? 'terminal', provider };
  if (provider && name === `jarvis-${provider}-new`) return { title: `${provider}, sin conversación previa`, detail: provider, provider };
  return { title: provider ? `Terminal de ${provider}` : name, detail: name, provider };
}

/** Las que se teclean primero; las consolas de los trabajos, detrás. */
export const sortTerminals = (sessions: TerminalSession[]): TerminalSession[] =>
  [...sessions].sort((a, b) => Number(a.kind === 'run') - Number(b.kind === 'run') || (b.createdAt ?? '').localeCompare(a.createdAt ?? ''));
