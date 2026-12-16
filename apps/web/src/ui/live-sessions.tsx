/**
 * Qué sesiones están trabajando ahora, vistas desde Sesiones.
 *
 * La fuente son los trabajos —los mismos que enseña «Trabajo»— y no el índice: una sesión recién
 * estrenada tarda minutos en aparecer en el índice y ya está trabajando. Lo que corre en una
 * terminal sin pasar por Jarvis no es un trabajo y aquí no sale.
 */
import type { JSX } from 'react';
import type { Run, SessionSummary, Workspace } from '@jarvis/contracts';
import { Link, RunStatusBadge, relativeTime } from './bits.jsx';
import { engineLabel, isRunLive, runEffort, runModel, runTitle } from './labels.js';
import { sessionText } from './session-text.js';

export interface LiveSession {
  /** El trabajo que tiene el turno; si todos esperan, el que lleva más tiempo en cola. */
  run: Run;
  /** Cuántos mensajes más esperan detrás. */
  queued: number;
}

/** Por workspace, las que tienen el turno antes que las que sólo esperan, y lo más reciente antes. */
export function liveSessions(runs: Run[]): Map<string, LiveSession> {
  const live = runs.filter((run) => isRunLive(run.status))
    .sort((a, b) => Number(a.status === 'queued') - Number(b.status === 'queued') || a.createdAt.localeCompare(b.createdAt));
  const found = new Map<string, LiveSession>();
  for (const run of live) {
    const entry = found.get(run.workspaceId);
    if (!entry) found.set(run.workspaceId, { run, queued: 0 });
    else if (run.status === 'queued') entry.queued += 1;
  }
  return new Map([...found].sort(([, a], [, b]) =>
    Number(a.run.status === 'queued') - Number(b.run.status === 'queued') || b.run.createdAt.localeCompare(a.run.createdAt)));
}

const sameRef = (a: SessionSummary['ref'], b: SessionSummary['ref']): boolean =>
  a.host === b.host && a.provider === b.provider && a.sessionId === b.sessionId;

/**
 * El trabajo vivo de una sesión del índice.
 *
 * La lista puede ser de antes de que la sesión se abriera en Jarvis y no traer su workspace: se
 * busca entonces entre los workspaces por su referencia. El id de sesión del trabajo no sirve para
 * esto, porque conducido desde el bastión el agente abre una conversación con otro.
 */
export function liveFor(live: Map<string, LiveSession>, session: SessionSummary, workspaces: Workspace[]): LiveSession | undefined {
  const id = session.workspaceId ?? workspaces.find((workspace) => sameRef(workspace.ref, session.ref))?.id;
  return id ? live.get(id) : undefined;
}

const folder = (cwd: string | null): string => cwd?.replace(/\/+$/, '').split('/').filter(Boolean).at(-1) ?? 'sin carpeta';

export function LiveSessions({ live, sessions, workspaces }: {
  live: Map<string, LiveSession>;
  sessions: SessionSummary[];
  workspaces: Workspace[];
}): JSX.Element | null {
  if (!live.size) return null;
  const titleOf = (id: string, run: Run): string =>
    sessionText(workspaces.find((workspace) => workspace.id === id)?.title)
    ?? sessionText(sessions.find((session) => session.workspaceId === id)?.workspaceTitle)
    ?? sessionText(sessions.find((session) => session.workspaceId === id)?.title)
    ?? runTitle(run);
  return (
    <section className="live-sessions" aria-label="Sesiones en trabajo">
      <h2>En trabajo <span className="badge running">{live.size}</span></h2>
      {[...live].map(([id, { run, queued }]) => (
        <Link key={id} to={`/w/${id}`} className="live-session">
          <span className="live-session-main">
            <span className="live-session-title truncate">{titleOf(id, run)}</span>
            <span className="live-session-sub truncate">
              {run.workHost} · {folder(run.cwd)} · {run.provider} · {engineLabel(runModel(run), runEffort(run), run.provider)}
            </span>
          </span>
          <span className="live-session-side">
            <RunStatusBadge status={run.status} />
            <span className="tiny faint nowrap">{queued ? `+${queued} en cola · ` : ''}{relativeTime(run.startedAt ?? run.createdAt)}</span>
          </span>
        </Link>
      ))}
    </section>
  );
}
