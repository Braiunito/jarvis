/**
 * Trabajo: todo lo que se ha mandado desde Jarvis, esté en la sesión que esté.
 *
 * Una lista de huellas y su detalle. Cada trabajo se reconoce por lo que se pidió y por su cinta:
 * de un vistazo se ve si leyó mucho, si estuvo ejecutando o si algo se torció. El filtro separa lo
 * que está en marcha de lo que se paró mal, que es lo que hay que mirar.
 *
 * En ancho la lista y el detalle van juntos; en el teléfono el detalle es su propia pantalla y se
 * vuelve con la flecha, al mismo sitio de la lista.
 */
import type { JSX } from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Run } from '@jarvis/contracts';
import { useAcknowledgeRun, useCancelRun, useRetryRun, useRun, useRunHistory } from '../api/queries.js';
import { useRunActivity } from '../api/run-activity.js';
import { useRunStream } from '../api/run-stream.js';
import { clock } from '../ui/activity.js';
import { CopyButton, Empty, ErrorNote, Link, Loading, RunStatusBadge, relativeTime } from '../ui/bits.jsx';
import { Flow } from '../ui/chat/flow.jsx';
import { Mine } from '../ui/chat/turn.jsx';
import { openAiSearch } from '../ui/ai/open-search.js';
import { RenameButton } from '../ui/ai/rename.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, PERMISSION_ICON } from '../ui/icons.jsx';
import { engineLabel, isRunLive, PERMISSION, RUN_STATUS, runEffort, runModel, runTitle } from '../ui/labels.js';
import { useMedia, WIDE } from '../ui/media.js';
import { FilterChip } from '../ui/primitives.jsx';
import { RawEvents } from '../ui/raw-events.jsx';
import { Ribbon, RibbonLegend } from '../ui/ribbon.jsx';
import { TopBar } from '../ui/top-bar.jsx';
import { parsePrompt } from '../ui/turns.js';
import { useNow } from '../ui/use-now.js';
import { AiSearchButton, dayBand, folderName } from './explorer.jsx';
import { PastRun } from './home.jsx';

type Filter = 'all' | 'active' | 'attention';

const ATTENTION: Array<Run['status']> = ['waiting', 'failed', 'timed_out'];
const needsYou = (run: Run): boolean => ATTENTION.includes(run.status) && !run.acknowledgedAt;
const PAGE = 50;

/** Buscar en lo que se pidió, la carpeta o la máquina, sin que importen los acentos. */
const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function RunCenterScreen({ runId }: { runId: string | null }): JSX.Element {
  const wide = useMedia(WIDE);
  const [limit, setLimit] = useState(PAGE);
  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const runs = useRunHistory(limit);
  const acknowledge = useAcknowledgeRun();

  const all = useMemo(() => runs.data?.runs ?? [], [runs.data]);
  const active = all.filter((run) => isRunLive(run.status));
  const attention = all.filter(needsYou);
  const shown = useMemo(() => {
    const base = filter === 'active' ? all.filter((run) => isRunLive(run.status)) : filter === 'attention' ? all.filter(needsYou) : all;
    const words = plain(search).split(/\s+/).filter(Boolean);
    return words.length ? base.filter((run) => {
      const where = plain(`${run.title ?? ''} ${run.promptPreview ?? ''} ${run.cwd ?? ''} ${run.workHost} ${run.provider}`);
      return words.every((word) => where.includes(word));
    }) : base;
  }, [all, filter, search]);

  // Con sitio para el detalle, la pantalla no empieza vacía: enseña lo más reciente.
  const current = runId ?? (wide ? shown[0]?.id ?? null : null);
  if (runId && !wide) return <RunPage runId={runId} />;

  const bands: Array<{ band: string; runs: Run[] }> = [];
  for (const run of shown) {
    const band = isRunLive(run.status) ? 'En marcha' : dayBand(Date.parse(run.createdAt));
    const known = bands.find((entry) => entry.band === band);
    if (known) known.runs.push(run); else bands.push({ band, runs: [run] });
  }
  // Puede haber algo más antiguo que lo pedido: sólo se sabe si vinieron todos los que cabían.
  const more = all.length >= limit && limit < 1000;

  return <>
    <TopBar title="Trabajo" actions={<><RenameButton kind="runs" items={shown.map((run) => ({ ref: run.id, named: run.title ? 'ai' : undefined }))} />{attention.length ? (
      <button type="button" className="btn small ghost phone-icon" aria-label="Dar todos por vistos" disabled={acknowledge.isPending} title="Dar todos por vistos: dejan de reclamar atención. Los trabajos no cambian." onClick={() => acknowledge.mutate(null)}>
        <Glyph icon={ACTION_ICON.markRead} size={18} /><span>{acknowledge.isPending ? 'Marcando…' : 'Dar todos por vistos'}</span>
      </button>
    ) : null}</>}>
      <div className="runs-tools">
        <div className="search-row">
          <div className="search-box">
            <Glyph icon={ACTION_ICON.search} size={16} className="search-glyph" />
            <input type="search" className="input" value={search} placeholder="Lo que pediste, carpeta…" aria-label="Buscar trabajos" onChange={(event) => setSearch(event.target.value)} />
          </div>
          <AiSearchButton scope="runs" query={search} />
        </div>
        <div className="chips" role="group" aria-label="Qué trabajos se enseñan">
          <FilterChip active={filter === 'all'} onClick={() => setFilter('all')}>Todos</FilterChip>
          <FilterChip active={filter === 'active'} count={active.length} onClick={() => setFilter('active')}>En marcha</FilterChip>
          <FilterChip active={filter === 'attention'} count={attention.length} onClick={() => setFilter('attention')}>Por revisar</FilterChip>
        </div>
      </div>
    </TopBar>
    <div className="page runs">
      <div className="runs-list">
        {runs.isLoading ? <Loading rows={6} label="Cargando los trabajos…" /> : null}
        <ErrorNote error={runs.error ?? acknowledge.error} onRetry={() => void runs.refetch()} />
        {!runs.isLoading && !runs.error && shown.length === 0 ? (
          search ? <Empty tight icon={ACTION_ICON.search} title="Ningún trabajo con esas palabras" hint={more ? 'Se ha buscado en los más recientes. Puedes traer más antiguos.' : 'Si no recuerdas las palabras, descríbelo.'} action={<button type="button" className="btn primary" onClick={() => openAiSearch('runs', search)}><Glyph icon={ACTION_ICON.aiSearch} />Buscar con IA</button>} />
            : filter === 'active' ? <Empty tight icon={NAV_ICON.runs} title="No hay nada en marcha" />
              : filter === 'attention' ? <Empty tight icon={ACTION_ICON.approve} title="Nada que revisar" hint="Lo que falle o se quede sin tiempo aparece aquí hasta que lo des por visto." />
                : <Empty icon={NAV_ICON.runs} title="Todavía no se ha mandado nada" hint="Lo que mandes desde una sesión queda aquí, con lo que hizo y lo que tardó." action={<Link to="/" className="btn primary">Ir a Sesiones</Link>} />
        ) : null}
        {bands.map(({ band, runs: rows }) => (
          <section key={band} aria-label={band}>
            <h2 className="band">{band}</h2>
            {rows.map((run) => <PastRun key={run.id} run={run} to={`/runs/${run.id}`} active={current === run.id} />)}
          </section>
        ))}
        {more ? <button type="button" className="list-note linklike" disabled={runs.isFetching} onClick={() => setLimit(Math.min(1000, limit + PAGE * 3))}>{runs.isPlaceholderData ? 'Cargando…' : 'Traer más antiguos'}</button> : null}
      </div>
      {wide && current ? <aside className="run-aside" aria-label="El trabajo elegido"><RunDetail key={current} runId={current} /></aside> : null}
    </div>
  </>;
}

/** El detalle en el teléfono: una pantalla propia. */
function RunPage({ runId }: { runId: string }): JSX.Element {
  const run = useRun(runId).data?.run;
  return <>
    <TopBar title={run ? runTitle(run, 90) : 'Trabajo'} tools={false} back={{ to: '/runs', label: 'Volver a Trabajo' }}
      subtitle={run ? <>{run.provider} en <strong>{run.workHost}</strong>{run.cwd ? `, ${folderName(run.cwd)}` : ''}</> : null} />
    <div className="page run-page"><RunDetail runId={runId} /></div>
  </>;
}

function RunDetail({ runId }: { runId: string }): JSX.Element {
  const detail = useRun(runId);
  const run = detail.data?.run;
  // El detalle guarda el estado de cuando se abrió: mientras siga vivo, se vuelve a preguntar.
  const live = run ? isRunLive(run.status) : false;
  const refetch = useRef(detail.refetch);
  refetch.current = detail.refetch;
  useEffect(() => {
    if (!live) return undefined;
    const timer = window.setInterval(() => void refetch.current(), 5_000);
    return () => window.clearInterval(timer);
  }, [live]);
  if (detail.error && !run) return <ErrorNote error={detail.error} onRetry={() => void detail.refetch()} />;
  if (!run) return <Loading rows={5} shape="text" label="Abriendo el trabajo…" />;
  return <RunStory run={run} prompt={detail.data?.prompt ?? run.promptPreview ?? ''} />;
}

function RunStory({ run, prompt }: { run: Run; prompt: string }): JSX.Element {
  const cancel = useCancelRun();
  const retry = useRetryRun();
  const acknowledge = useAcknowledgeRun();
  const { activity, live, loading } = useRunActivity(run, { full: true, enabled: run.status !== 'queued' });
  const now = useNow(live);
  const [raw, setRaw] = useState(false);
  const asked = useMemo(() => parsePrompt(prompt), [prompt]);
  const started = run.startedAt ? Date.parse(run.startedAt) : null;
  const ms = started === null ? null : (run.finishedAt ? Date.parse(run.finishedAt) : now) - started;
  const failed = run.status === 'failed' || run.status === 'timed_out';
  const permission = PERMISSION[run.permissionProfile];

  return (
    <article className="run-story">
      <div className="run-facts">
        <RunStatusBadge status={run.status} steered={Boolean(run.steeredIntoRunId)} />
        <span className={`badge ${permission.tone}`} title={permission.help}><Glyph icon={PERMISSION_ICON[run.permissionProfile]} size={13} />{permission.name}</span>
        <span className="row-meta">{engineLabel(runModel(run), runEffort(run), run.provider)}</span>
      </div>
      <div className="row">
        <Link to={`/w/${run.workspaceId}`} className="btn small primary"><Glyph icon={NAV_ICON.sessions} size={15} />Abrir la conversación</Link>
        {live ? <button type="button" className="btn small danger" disabled={cancel.isPending || run.status === 'cancelling'} onClick={() => cancel.mutate(run.id)}><Glyph icon={ACTION_ICON.halt} size={14} />{run.status === 'cancelling' ? 'Parando…' : 'Parar'}</button>
          : <button type="button" className="btn small" disabled={retry.isPending} onClick={() => retry.mutate(run.id)}><Glyph icon={ACTION_ICON.retry} size={15} />{retry.isPending ? 'Repitiendo…' : 'Repetir'}</button>}
        {needsYou(run) ? <button type="button" className="btn small ghost" disabled={acknowledge.isPending} onClick={() => acknowledge.mutate(run.id)}>Dar por visto</button> : null}
      </div>
      <ErrorNote error={cancel.error ?? retry.error ?? acknowledge.error} />

      {asked.parts.length || asked.attachments.length ? (
        <Mine parts={asked.parts} files={asked.attachments} at={null}>{asked.text ? <CopyButton text={asked.text} label="Copiar mensaje" /> : null}</Mine>
      ) : null}

      {run.steeredIntoRunId ? <p className="turn-note">Entró en un trabajo que ya estaba en marcha. <Link to={`/runs/${run.steeredIntoRunId}`}>Ver ese trabajo</Link></p> : run.status === 'queued' ? (
        <p className="turn-note">{RUN_STATUS.queued.help}</p>
      ) : <>
        <div className="run-ribbon">
          <Ribbon activity={activity} live={live} />
          <span className="ribbon-foot"><RibbonLegend activity={activity} /><span className="ribbon-time num">{ms === null ? '' : clock(ms)}</span></span>
        </div>
        {loading && !activity.items.length ? <Loading rows={4} shape="text" label="Cargando lo que hizo…" />
          : activity.items.length ? <Flow activity={activity} live={live} />
            : <p className="turn-note">{live ? 'En cuanto el agente diga algo aparece aquí.' : 'No quedó registro de lo que hizo.'}</p>}
      </>}
      {failed ? <div className="failure"><p><Glyph icon={ACTION_ICON.error} size={16} /><strong>{run.status === 'timed_out' ? 'Se quedó sin tiempo' : 'Se paró mal'}</strong></p><p className="failure-why">{run.errorMessage ?? RUN_STATUS[run.status].help}</p></div> : null}

      <dl className="facts-list run-where">
        <dt>Carpeta</dt><dd className="mono">{run.cwd ?? 'sin carpeta'}</dd>
        <dt>Máquina</dt><dd>{run.workHost}{run.executionHost !== run.workHost ? `, ejecutado desde ${run.executionHost}` : ''}</dd>
        <dt>Pedido</dt><dd title={new Date(run.createdAt).toLocaleString('es-ES')}>{relativeTime(run.createdAt)}</dd>
        {run.errorCode ? <><dt>Error</dt><dd className="mono">{run.errorCode}</dd></> : null}
        <dt>Id</dt><dd className="mono">{run.id}<CopyButton text={run.id} label="Copiar el identificador" /></dd>
      </dl>
      <details className="raw-fold" onToggle={(event) => setRaw((event.target as HTMLDetailsElement).open)}>
        <summary>Registro en crudo<Glyph icon={ACTION_ICON.scrollDown} size={16} className="chevron" /></summary>
        {raw ? <RawLog runId={run.id} /> : null}
      </details>
    </article>
  );
}

function RawLog({ runId }: { runId: string }): JSX.Element {
  const stream = useRunStream(runId);
  if (!stream.events.length) return stream.ended ? <p className="turn-note">Este trabajo no dejó ningún evento.</p> : <Loading rows={3} shape="text" label="Cargando el registro…" />;
  return <RawEvents events={stream.events} />;
}
