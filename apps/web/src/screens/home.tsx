/**
 * La portada en pantallas anchas: qué está pasando ahora.
 *
 * A la izquierda ya está la lista de sesiones, así que aquí no se repite. Se enseña lo que está en
 * marcha con su cinta en grande, lo que se paró mal y espera que alguien mire, los últimos trabajos
 * y las carpetas donde más se trabaja, para empezar otra vez ahí con un clic.
 */
import type { JSX } from 'react';
import { useMemo, useRef } from 'react';
import type { Run } from '@jarvis/contracts';
import { useAcknowledgeRun, useRuns, useSessions, useWorkspaces } from '../api/queries.js';
import { useRunActivity } from '../api/run-activity.js';
import { clock } from '../ui/activity.js';
import { Empty, Link, Loading, relativeTime, RunStatusBadge } from '../ui/bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, STATUS_ICON } from '../ui/icons.jsx';
import { isRunLive, runTitle } from '../ui/labels.js';
import { liveSessions } from '../ui/live-sessions.js';
import { openNewSession } from '../ui/new-session.jsx';
import { describeActivity, Ribbon } from '../ui/ribbon.jsx';
import { TopBar } from '../ui/top-bar.jsx';
import { useNear } from '../ui/use-near.js';
import { folderName, LiveRow, liveTitle, placeOf } from './explorer.jsx';

export function HomeScreen(): JSX.Element {
  const runs = useRuns();
  const sessions = useSessions({});
  const workspaces = useWorkspaces();
  const ack = useAcknowledgeRun();
  const all = useMemo(() => runs.data?.runs ?? [], [runs.data]);
  const live = useMemo(() => liveSessions(all), [all]);
  const failing = all.filter((run) => !run.acknowledgedAt && ['failed', 'timed_out', 'waiting'].includes(run.status));
  const recent = all.filter((run) => !isRunLive(run.status) && !run.steeredIntoRunId && !failing.includes(run)).slice(0, 6);

  // Las carpetas donde más se ha trabajado últimamente, cada una con su máquina.
  const places = useMemo(() => {
    const found = new Map<string, { host: string; cwd: string; provider: Run['provider']; count: number }>();
    for (const session of (sessions.data?.sessions ?? []).filter((row) => row.cwd && !row.empty).slice(0, 120)) {
      const key = `${session.ref.host}:${session.cwd}`;
      const entry = found.get(key);
      if (entry) entry.count += 1;
      else found.set(key, { host: session.ref.host, cwd: session.cwd!, provider: session.ref.provider, count: 1 });
    }
    return [...found.values()].sort((a, b) => b.count - a.count).slice(0, 8);
  }, [sessions.data]);

  return <>
    <TopBar title="Ahora" documentTitle="Sesiones" />
    <div className="page home">
      {runs.isLoading ? <Loading rows={3} label="Mirando qué hay en marcha…" /> : null}
      {live.size ? (
        <section className="home-live" aria-label="En marcha">
          {[...live].map(([id, entry]) => <LiveRow key={id} id={id} entry={entry} title={liveTitle(id, entry.run, sessions.data?.sessions ?? [], workspaces.data?.workspaces ?? [])} />)}
        </section>
      ) : !runs.isLoading ? (
        <Empty tight icon={NAV_ICON.runs} title="No hay nada en marcha" hint="Elige una sesión de la lista para seguirla, o empieza otra." />
      ) : null}

      {failing.length ? (
        <section className="home-block">
          <header><h2>Se pararon mal</h2><button type="button" className="btn small ghost" disabled={ack.isPending} onClick={() => ack.mutate(null)}>Dar todos por vistos</button></header>
          {failing.slice(0, 6).map((run) => <PastRun key={run.id} run={run} />)}
        </section>
      ) : null}

      {recent.length ? (
        <section className="home-block">
          <header><h2>Últimos trabajos</h2><Link to="/runs" className="btn small ghost">Ver todo el trabajo</Link></header>
          {recent.map((run) => <PastRun key={run.id} run={run} />)}
        </section>
      ) : null}

      {places.length ? (
        <section className="home-block">
          <header><h2>Empezar donde sueles trabajar</h2></header>
          <div className="places">
            {places.map((place) => (
              <button key={`${place.host}:${place.cwd}`} type="button" className="place" title={place.cwd} onClick={() => openNewSession(place)}>
                <Glyph icon={STATUS_ICON.folder} size={17} /><span className="truncate"><strong>{folderName(place.cwd)}</strong> en {place.host}</span><Glyph icon={ACTION_ICON.new} size={16} />
              </button>
            ))}
          </div>
        </section>
      ) : null}
    </div>
  </>;
}

/** Un trabajo ya hecho, en una fila con su huella. */
export function PastRun({ run, to = `/w/${run.workspaceId}`, active = false }: { run: Run; to?: string; active?: boolean }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const near = useNear(box, '200px');
  const { activity, live } = useRunActivity(run, { enabled: near });
  const ms = run.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null;
  return (
    <div ref={box} className="past-run">
      <Link to={to} className="past-link" aria-current={active ? 'page' : undefined}>
        <span className="past-head"><strong className="truncate">{runTitle(run, 140)}</strong>{run.status === 'completed' ? null : <RunStatusBadge status={run.status} steered={Boolean(run.steeredIntoRunId)} />}{ms === null ? null : <span className="num faint">{clock(ms)}</span>}</span>
        {run.steeredIntoRunId ? null : <Ribbon activity={activity} live={live} size="thin" />}
        <span className="row-meta truncate">{placeOf(run)}, {relativeTime(run.finishedAt ?? run.createdAt)}</span>
        {activity.steps.length ? <span className="visually-hidden">{describeActivity(activity, null)}</span> : null}
      </Link>
    </div>
  );
}
