/**
 * Una sesión: su conversación y la caja para seguirla.
 *
 * La pantalla es un hilo, de arriba abajo, y nada más. Cada turno —lo que pediste y lo que hizo el
 * agente hasta contestar— es una tarjeta plegada que se lee en dos líneas: lo que pediste y lo
 * último que contestó. Al pulsarla se despliega el turno entero, con el proceso del agente en sus
 * propias tarjetas compactas que a su vez se despliegan. El último turno ya viene abierto.
 *
 * Tres reglas que siguen igual que antes del rediseño:
 *   · el destino y el permiso se ven antes de pulsar Enviar;
 *   · el borrador no se pierde por navegar, fallar ni recargar, y sólo se borra cuando el
 *     servidor confirma que el trabajo existe;
 *   · lo que escribió el agente en la máquina y lo que lanzó Jarvis se funden en un hilo, pero el
 *     turno de un trabajo de Jarvis lo dice y trae su proceso.
 *
 * Lo que antes eran pestañas —contexto, ajustes, resumen, lista de trabajos— vive ahora en
 * «Detalles», plegado: se consulta de vez en cuando y no tiene por qué ocupar la pantalla siempre.
 */
import type { JSX } from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Attachment, PermissionProfile, Provider, Run, RunEvent, TranscriptMessage, Workspace } from '@jarvis/contracts';
import {
  useCancelRun, useCreateRun, useRenameWorkspace, useSaveDraft, useTarget, useTranscript,
  useSendNow, useUploadAttachment, useUsage, useWorkspace, awaitingTranscriptIndex,
} from '../api/queries.js';
import { useRunStream } from '../api/run-stream.js';
import { terminalHref } from '../api/links.js';
import { CopyButton, Empty, ErrorNote, Link, Loading, RunStatusBadge, TargetChip, relativeTime } from '../ui/bits.jsx';
import { useAnnounceOnChange } from '../ui/announce.jsx';
import { Boundary } from '../ui/boundary.jsx';
import { Composer } from '../ui/composer.jsx';
import { findForkTurn, forkContext } from '../ui/fork-context.js';
import { attachForkContext, decodeForkDraft, encodeForkDraft } from '../ui/fork-metadata.js';
import { get, post, put } from '../api/client.js';
import { useChatFollow } from '../ui/chat-follow.js';
import { useChatKeyboard } from '../ui/chat-keyboard.js';
import { RunToast } from '../ui/run-toast.jsx';
import { SideQuestion } from '../ui/side-question.jsx';
import { readPermissionPreference, savePermissionPreference } from '../ui/permission-preference.js';
import { sessionText } from '../ui/session-text.js';
import { PERMISSION, RUN_STATUS, effortLabel, engineLabel, isRunLive, modelLabel, runEffort, runModel } from '../ui/labels.js';
import { EffortPicker } from '../ui/effort-picker.jsx';
import { currentEngine } from '../ui/engine.js';
import { ModelPicker, isUsableModel } from '../ui/model-picker.jsx';
import {
  ACTION_ICON, Glyph, NAV_ICON, PERMISSION_ICON, PROVIDER_ICON, STATUS_ICON,
} from '../ui/icons.jsx';
import { EventTimeline } from '../ui/event-log.jsx';
import { Markdown } from '../ui/markdown.jsx';
import { openNewSession } from '../ui/new-session.jsx';
import { usePageMeta } from '../ui/page-meta.jsx';
import { UsageBadge } from '../ui/usage.jsx';
import { DataRow, formatDuration } from '../ui/primitives.jsx';
import { buildTurns, oneLine, parsePrompt, RESULT_SUMMARY_MAX, type Turn } from '../ui/turns.js';
import type { Engine } from '../ui/engine.js';
import { canInject } from '../ui/send-now.js';
import { folderName } from './explorer.jsx';


/** Cuántos turnos plegados se enseñan antes de pedir «ver anteriores». */
const VISIBLE_TURNS = 6;

/** Espejo local del borrador: cubre los segundos entre teclear y que el servidor confirme. */
const draftMirrorKey = (workspaceId: string): string => `jarvis.draft.${workspaceId}`;

const ATTACHMENT_STATE: Record<string, string> = {
  staged: 'sin usar todavía',
  claimed: 'usado por un trabajo',
  released: 'borrado de la máquina',
  release_pending: 'pendiente de borrar',
  expired: 'caducado',
  failed: 'falló al subir',
};

const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
};

const durationOf = (run: Run | undefined): number | null =>
  run?.startedAt && run.finishedAt ? Date.parse(run.finishedAt) - Date.parse(run.startedAt) : null;

export function WorkspaceScreen({ workspaceId }: { workspaceId: string }): JSX.Element {
  useChatKeyboard();
  const [details, setDetails] = useState(false);
  const [expandAll, setExpandAll] = useState(0);
  useEffect(() => {
    const toggle = () => setDetails((value) => !value);
    window.addEventListener('jarvis:session-details', toggle);
    return () => window.removeEventListener('jarvis:session-details', toggle);
  }, []);
  const detail = useWorkspace(workspaceId);
  const workspace = detail.data?.workspace;
  const transcript = useTranscript(workspace, detail.data?.runs ?? []);
  const { thread, scrollToLatest } = useChatFollow(workspaceId, Boolean(workspace) && !transcript.isLoading);
  useEffect(() => {
    if (!details) return;
    const close = (event: KeyboardEvent): void => { if (event.key === 'Escape') setDetails(false); };
    window.addEventListener('keydown', close);
    return () => window.removeEventListener('keydown', close);
  }, [details]);
  const engine = currentEngine(transcript.data, detail.data?.runs ?? []);
  const engineText = workspace && (engine.model || engine.effort)
    ? engineLabel(engine.model, engine.effort, workspace.ref.provider) : null;

  /*
   * Arriba, dónde está: «Sesiones › app», y la miga lleva al grupo abierto. El nombre de la sesión
   * va en la página, donde se puede cambiar; repetirlo en la cabecera era leerlo dos veces.
   */
  const folder = workspace ? folderName(workspace.cwd) : null;
  usePageMeta({
    title: folder ?? 'Sesión',
    parent: { label: 'Sesiones', to: workspace ? `/?g=${encodeURIComponent(workspace.ref.host)}` : '/' },
    ...(engineText ? { badge: engineText } : {}),
    ...(sessionText(workspace?.title) ? { documentTitle: engineText ? `${sessionText(workspace?.title)!} — ${engineText}` : sessionText(workspace?.title)! } : {}),
  });

  if (detail.isLoading) {
    return <div className="page narrow"><Loading rows={4} shape="list" label="Cargando la sesión…" /></div>;
  }
  if (detail.error) {
    return (
      <div className="page narrow">
        <ErrorNote error={detail.error} onRetry={() => void detail.refetch()}
          action={<Link to="/" className="btn small">Volver a Sesiones</Link>} />
      </div>
    );
  }
  if (!workspace || !detail.data) {
    return (
      <div className="page narrow">
        <ErrorNote
          error={{ code: 'NOT_FOUND', message: 'Esta sesión ya no existe en Jarvis o nunca existió.' }}
          action={<Link to="/" className="btn small">Buscar la sesión</Link>}
        />
      </div>
    );
  }

  const runs = detail.data.runs;
  const messages = transcript.data?.messages ?? [];
  /*
   * Una sesión que no se puede continuar ni estrenar. Lo dice el core, que lo comprobó contra la
   * máquina: las que sólo guardan un `/comando` tienen turnos que no son turnos.
   */
  const deadSession = transcript.data?.resumable === false;

  return (
    <div className={`page narrow workspace-page ${details ? 'details-open' : ''}`}>
      <Header workspace={workspace} engine={engine} details={details} setDetails={setDetails} />
      {details ? <button type="button" className="ws-details-backdrop" aria-label="Cerrar los detalles" tabIndex={-1} onClick={() => setDetails(false)} /> : null}
      {details ? <DetailsPanel workspace={workspace} runs={runs} attachments={detail.data.attachments}
        messageCount={transcript.data?.messageCount ?? null} engine={engine}
        onClose={() => setDetails(false)} onExpandAll={() => setExpandAll((value) => value + 1)} /> : null}

      {/* Por sesión: lo abierto a mano en una no tiene nada que ver con otra. */}
      <div className="workspace-thread" ref={thread}><Thread
        key={workspaceId}
        workspace={workspace}
        expandAll={expandAll}
        runs={runs}
        attachments={detail.data.attachments}
        messages={messages}
        loading={transcript.isLoading}
        error={awaitingTranscriptIndex(workspace, runs, transcript.error) ? null : transcript.error}
        truncated={Boolean(transcript.data?.truncated)}
        onRetry={() => void transcript.refetch()}
      /></div>

      {deadSession ? (
        <Empty
          icon={ACTION_ICON.empty}
          title="Aquí no hay conversación que continuar"
          hint={`La sesión existe en ${workspace.ref.host} pero no guarda ningún turno, así que no se puede reanudar. Sí se puede empezar otra en la misma carpeta.`}
          action={
            <button type="button" className="btn primary" onClick={() => openNewSession({
              host: workspace.ref.host, provider: workspace.ref.provider, cwd: workspace.cwd,
            })}>
              <Glyph icon={ACTION_ICON.new} />
              Empezar una aquí
            </button>
          }
        />
      ) : (
        <WorkspaceComposer key={workspaceId} workspaceId={workspaceId} draftBody={detail.data.draft.body}
          draftVersion={detail.data.draft.version} attachments={detail.data.attachments}
          provider={workspace.ref.provider} lastModel={runs[0]?.model ?? null} lastEffort={runs[0]?.effort ?? null}
          engine={engine} onSend={scrollToLatest} />
      )}
      <RunToast key={`toast:${workspaceId}`} runs={runs} />
    </div>
  );
}

// ---- cabecera -----------------------------------------------------------------

function Header({ workspace, engine, details, setDetails }: {
  workspace: Workspace;
  engine: Engine;
  details: boolean;
  setDetails: (value: boolean | ((previous: boolean) => boolean)) => void;
}): JSX.Element {
  const usage = useUsage(workspace);
  const rename = useRenameWorkspace(workspace.id);
  const [editing, setEditing] = useState<string | null>(null);
  const headRef = useRef<HTMLElement>(null);
  const [scrollingDown, setScrollingDown] = useState(false);
  useEffect(() => {
    const bar = document.querySelector<HTMLElement>('.topbar');
    const updateTop = () => {
      document.documentElement.style.setProperty('--session-top', `${bar?.offsetHeight ?? 0}px`);
      document.documentElement.style.setProperty('--session-head-height', `${headRef.current?.offsetHeight ?? 0}px`);
    };
    updateTop();
    const observer = new ResizeObserver(updateTop);
    if (bar) observer.observe(bar);
    if (headRef.current) observer.observe(headRef.current);
    let lastY = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (y < 40) setScrollingDown(false);
      else if (Math.abs(y - lastY) > 3) setScrollingDown(y > lastY);
      lastY = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => { window.removeEventListener('scroll', onScroll); observer.disconnect(); document.documentElement.style.removeProperty('--session-top'); document.documentElement.style.removeProperty('--session-head-height'); };
  }, []);
  const terminal = terminalHref({
    host: workspace.ref.host,
    provider: workspace.ref.provider,
    sessionId: workspace.ref.sessionId,
    from: workspace.id,
  });

  return (
    <header ref={headRef} className={`ws-head ${scrollingDown && editing === null && !details ? 'ws-head-hidden' : ''}`}>
      <div className="ws-head-main">
        {editing === null ? (
          <h2 className="ws-title">
            {workspace.isFork ? <span className="fork-mark" title="Sesión bifurcada" aria-label="Sesión bifurcada"><Glyph icon={ACTION_ICON.fork} size={16} /></span> : null}
            <button type="button" className="title-edit" title="Cambiar el nombre"
              onClick={() => setEditing(workspace.title ?? '')}>
              {sessionText(workspace.title) ?? 'Sin nombre todavía'}
              <Glyph icon={ACTION_ICON.rename} size={13} />
            </button>
          </h2>
        ) : (
          <form className="row" onSubmit={(event) => {
            event.preventDefault();
            if (editing.trim()) rename.mutate(editing.trim());
            setEditing(null);
          }}>
            {workspace.isFork ? <span className="fork-mark" title="Sesión bifurcada" aria-label="Sesión bifurcada"><Glyph icon={ACTION_ICON.fork} size={16} /></span> : null}
            <input className="input" autoFocus value={editing} aria-label="Nombre de la sesión"
              onChange={(event) => setEditing(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Escape') setEditing(null); }} />
            <button type="submit" className="btn small primary">Guardar</button>
          </form>
        )}

        <div className="ws-meta">
          <span className="meta-item engine-meta" title={`Modelo: ${engine.model ?? 'sin dato'} · effort: ${engine.effort ?? 'sin dato'}`}>
            <Glyph icon={STATUS_ICON.model} size={13} />
            {engineLabel(engine.model, engine.effort, workspace.ref.provider)}
          </span>
          <button type="button" className="meta-item linklike-plain" onClick={() => setDetails((value) => !value)}
            title={workspace.cwd ?? 'sin carpeta'} aria-expanded={details}>
            <Glyph icon={STATUS_ICON.folder} size={13} />
            {folderName(workspace.cwd)}
          </button>
          <span className="meta-item">
            <Glyph icon={STATUS_ICON.host} size={13} />
            {workspace.ref.host}
          </span>
          <span className="meta-item">
            <Glyph icon={PROVIDER_ICON[workspace.ref.provider] ?? NAV_ICON.terminal} size={13} />
            {workspace.ref.provider}
          </span>
          {workspace.sessionLaunched === false ? (
            <span className="meta-item warn" title="El agente todavía no ha abierto esta sesión en la máquina">
              sin estrenar
            </span>
          ) : null}
          <UsageBadge query={usage} />
        </div>
      </div>

      <div className="ws-actions">
        <Link to={terminal} className="btn small" title="Abrir esta sesión en la terminal">
          <Glyph icon={NAV_ICON.terminal} />
          <span className="chip-text">Terminal</span>
        </Link>
        <button type="button" className="btn small ghost" aria-expanded={details}
          onClick={() => setDetails((value) => !value)}>
          <Glyph icon={ACTION_ICON.info} />
          <span className="chip-text">Detalles</span>
        </button>
      </div>

      <ErrorNote error={rename.error} />
    </header>
  );
}

function DetailsPanel({ workspace, runs, attachments, messageCount, engine, onClose, onExpandAll }: {
  workspace: Workspace;
  runs: Run[];
  attachments: Attachment[];
  messageCount: number | null;
  engine: Engine;
  onClose: () => void;
  onExpandAll: () => void;
}): JSX.Element {
  const usage = useUsage(workspace);
  const target = useTarget(workspace.id, 'safe');
  return (
        <aside className="ws-details" aria-label="Detalles de la sesión">
          <div className="ws-details-heading"><h2>Detalles de la sesión</h2><button type="button" className="btn small ghost" onClick={onClose} aria-label="Cerrar detalles" title="Cerrar detalles"><Glyph icon={ACTION_ICON.reject} /><span>Cerrar</span></button></div>
          <DataRow label="Modelo">
            {engine.model ? <span title={engine.model}>{modelLabel(engine.model)} <span className="mono faint">{engine.model}</span></span> : <span className="faint">todavía sin dato</span>}
          </DataRow>
          <DataRow label="Effort">
            {engine.effort ? effortLabel(engine.effort) : <span className="faint">{workspace.ref.provider === 'opencode' ? 'OpenCode no lo informa' : 'todavía sin dato'}</span>}
          </DataRow>
          <DataRow label="Servidor">{workspace.ref.host}</DataRow>
          <DataRow label="Agente">{workspace.ref.provider}</DataRow>
          <UsageBadge query={usage} />
          {usage.data?.limits.map((limit) => <div key={limit.label} className="usage-window"><span>{limit.label}</span><span>{100 - limit.remainingPercent}% usado</span><progress max={100} value={100 - limit.remainingPercent} /></div>)}
          <button type="button" className="btn" onClick={onExpandAll}>Desplegar todos los turnos</button>
          <DataRow label="Carpeta">
            <span className="mono">{workspace.cwd ?? 'sin carpeta'}</span>
            {workspace.cwdSource === 'derived' ? <span className="faint"> · deducida</span> : null}
          </DataRow>
          <DataRow label="Sesión del agente">
            <span className="mono">{workspace.sessionPending ? 'asignándose…' : workspace.ref.sessionId}</span>
          </DataRow>
          <DataRow label="Destino al enviar">
            <span className="row tight" style={{ justifyContent: 'flex-end' }}>
              <TargetChip target={target.data?.target} />
            </span>
          </DataRow>
          <DataRow label="Mensajes">{messageCount ?? '—'}</DataRow>
          <DataRow label="Trabajos desde Jarvis">
            {runs.length}
            {runs[0] ? ` · el último duró ${formatDuration(durationOf(runs[0]))}` : ''}
          </DataRow>
          <DataRow label="En Jarvis desde">{relativeTime(workspace.createdAt)}</DataRow>
          {attachments.length ? (
            <div className="stack" style={{ gap: 4 }}>
              <span className="small muted">Adjuntos</span>
              {attachments.map((file) => (
                <span key={file.id} className="row tight small">
                  <Glyph icon={ACTION_ICON.attach} size={13} />
                  <span className="truncate">{file.displayName}</span>
                  <span className="faint">{formatBytes(file.sizeBytes)} · {ATTACHMENT_STATE[file.state] ?? file.state}</span>
                </span>
              ))}
            </div>
          ) : null}
          <p className="tiny faint" style={{ margin: 0 }}>
            <span className="mono">{workspace.id}</span>
            {' · '}
            <Link to="/runs">ver todo el trabajo</Link>
          </p>
        </aside>
  );
}

// ---- el hilo --------------------------------------------------------------------

function Thread({ workspace, runs, attachments, messages, loading, error, truncated, onRetry, expandAll }: {
  attachments: Attachment[];
  expandAll: number;
  workspace: Workspace;
  runs: Run[];
  messages: TranscriptMessage[];
  loading: boolean;
  error: unknown;
  truncated: boolean;
  onRetry: () => void;
}): JSX.Element {
  const turns = useMemo(() => buildTurns(messages, runs), [messages, runs]);
  const [showAll, setShowAll] = useState(true);
  /** Lo que se ha abierto o cerrado a mano. Lo que no está aquí sigue la regla por defecto. */
  const [manual, setManual] = useState<Record<string, boolean>>({});
  const [forking, setForking] = useState(false);
  const [forkError, setForkError] = useState<string | null>(null);
  const [forkLink, setForkLink] = useState<string | null>(null);
  const fork = async (turn: Turn, point: 'user' | 'answer', answers?: string[]): Promise<void> => {
    if (forking) return;
    setForkError(null);
    setForkLink(null);
    const newTab = window.open('about:blank', '_blank');
    if (!newTab) { setForkError('El navegador bloqueó la pestaña nueva. Permití las ventanas emergentes y volvé a intentarlo.'); return; }
    newTab.opener = null;
    setForking(true);
    let createdTarget: string | null = null;
    try {
      let sourceTurns = turns;
      let sourceKey = turn.key;
      let partial = truncated;
      try {
        const ref = workspace.ref;
        const full = await get<{ messages: TranscriptMessage[]; truncated: boolean }>(
          `/api/sessions/transcript?host=${encodeURIComponent(ref.host)}`
          + `&provider=${encodeURIComponent(ref.provider)}&sessionId=${encodeURIComponent(ref.sessionId)}`,
        );
        const all = buildTurns(full.messages, runs);
        const match = findForkTurn(turn, all);
        if (match) { sourceTurns = all; sourceKey = match.key; partial = full.truncated; }
        else partial = true;
      } catch {
        // Si el índice no permite exportar, se conserva lo visible y se avisa en el contexto.
        partial = true;
      }
      const context = forkContext(sourceTurns, sourceKey, point, { ...workspace.ref, workspaceId: workspace.id }, answers, partial);
      const created = await post<{ workspace: Workspace }>('/api/sessions/new', {
        host: workspace.ref.host, provider: workspace.ref.provider, cwd: workspace.cwd, mode: 'task', isFork: true,
      });
      await put(`/api/workspaces/${created.workspace.id}/draft`, { body: encodeForkDraft(context, ''), expectedVersion: 0 });
      const target = `/w/${encodeURIComponent(created.workspace.id)}`;
      createdTarget = target;
      if (newTab.closed) { setForkLink(target); setForkError('La pestaña nueva se cerró. Podés abrir la conversación creada desde el enlace.'); }
      else newTab.location.replace(target);
    } catch (error) {
      if (!newTab.closed) newTab.close();
      if (createdTarget) setForkLink(createdTarget);
      setForkError(error instanceof Error ? error.message : 'No se pudo bifurcar la conversación.');
    } finally { setForking(false); }
  };

  useEffect(() => {
    if (expandAll > 0) { setShowAll(true); setManual(Object.fromEntries(turns.map((turn) => [turn.key, true]))); }
  }, [expandAll]);
  const last = [...turns].reverse().find((turn) => !(turn.kind === 'run' && turn.run.steeredIntoRunId));
  const isOpen = (turn: Turn): boolean => manual[turn.key] ?? false;
  const toggle = (turn: Turn): void => setManual((previous) => ({ ...previous, [turn.key]: !isOpen(turn) }));

  const hidden = showAll ? 0 : Math.max(0, turns.length - VISIBLE_TURNS);
  // Un mensaje entregado a mitad de turno ya sale dentro del turno que lo recibió («Tú · enviado
  // durante el turno»): repetirlo como turno aparte descolocaba el estado «Trabajando».
  const folded = (turn: Turn): boolean => turn.kind === 'run' && Boolean(turn.run.steeredIntoRunId)
    && turns.some((other) => other.kind === 'run' && other.run.id === turn.run.steeredIntoRunId);
  const shown = turns.slice(hidden).filter((turn) => !folded(turn));

  // Lo que se paró mal y nadie ha mirado: se avisa una vez, arriba, con un atajo al turno.
  const failing = turns.filter((turn): turn is Extract<Turn, { kind: 'run' }> =>
    turn.kind === 'run' && !turn.run.acknowledgedAt && ['failed', 'timed_out', 'waiting'].includes(turn.run.status));
  const lastFailing = failing.at(-1);

  const activeRun = runs.find((run) => isRunLive(run.status));
  useAnnounceOnChange(
    activeRun ? `${activeRun.id}:${activeRun.status}` : null,
    (value) => (value && activeRun ? `El trabajo está ${RUN_STATUS[activeRun.status].name.toLowerCase()}.` : null),
  );

  if (loading && turns.length === 0) return <Loading rows={3} shape="list" label="Cargando la conversación…" />;

  return (
    <section className="thread" aria-label="Conversación">
      {error ? <ErrorNote error={error} onRetry={onRetry} /> : null}
      {forkError ? <p className="notice danger" role="alert">{forkError} {forkLink ? <a href={forkLink} target="_blank" rel="noopener noreferrer">Abrir conversación</a> : null}</p> : null}

      {lastFailing && !isOpen(lastFailing) ? (
        <button type="button" className="notice danger" onClick={() => {
          setShowAll(true);
          setManual((previous) => ({ ...previous, [lastFailing.key]: true }));
          window.setTimeout(() => document.getElementById(`turn-${lastFailing.key}`)?.scrollIntoView({ block: 'start' }), 0);
        }}>
          <Glyph icon={ACTION_ICON.error} size={15} />
          {failing.length === 1 ? 'Un trabajo se paró mal' : `${failing.length} trabajos se pararon mal`}
          <span className="notice-go">ver →</span>
        </button>
      ) : null}

      {hidden > 0 || truncated ? (
        <button type="button" className="thread-more" onClick={() => setShowAll(true)} disabled={hidden === 0}>
          {hidden > 0
            ? `Ver ${hidden} ${hidden === 1 ? 'turno anterior' : 'turnos anteriores'}`
            : 'Lo anterior de la sesión está en la terminal'}
        </button>
      ) : null}

      {shown.map((turn) => (
        <Boundary key={turn.key} what="este turno">
          <TurnCard turn={turn} attachments={attachments} active={turn === last} blockingRun={findBlockingRun(turn, runs)} older={hasOlderQueued(turn, runs)} open={isOpen(turn)} onToggle={() => toggle(turn)} forking={forking} onFork={(point, answers) => void fork(turn, point, answers)} />
        </Boundary>
      ))}

      {!loading && !error && turns.length === 0 ? (
        <Empty
          tight
          icon={ACTION_ICON.message}
          title={workspace.sessionLaunched === false ? 'Sesión nueva' : 'Todavía no hay mensajes'}
          hint="Escribe abajo lo que quieres que haga el agente."
        />
      ) : null}
    </section>
  );
}

function findBlockingRun(turn: Turn, runs: Run[]): Run | undefined {
  if (turn.kind !== 'run' || turn.run.status !== 'queued') return undefined;
  const queued = turn.run;
  return runs.find((candidate) => candidate.id !== queued.id && candidate.status !== 'queued' && isRunLive(candidate.status) && candidate.createdAt <= queued.createdAt);
}

function hasOlderQueued(turn: Turn, runs: Run[]): boolean {
  if (turn.kind !== 'run') return false;
  return runs.some((other) => other.id !== turn.run.id && other.status === 'queued' && !other.steeringIntoRunId && other.createdAt < turn.run.createdAt);
}

const goToRun = (runId: string): void => {
  document.getElementById(`turn-r${runId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
};

/**
 * Un mensaje esperando turno.
 *
 * «Enviar ahora» lo mete en el turno en marcha cuando ese trabajo lo admite. Si no, lo único que
 * adelanta el mensaje es parar lo que corre, y eso se llama por su nombre y se confirma.
 */
export function QueueNotice({ run, blocking, older = false }: { run: Run; blocking?: Run; older?: boolean }): JSX.Element {
  const sendNow = useSendNow();
  const delivering = Boolean(run.steeringIntoRunId);
  const inject = Boolean(blocking) && canInject(run, blocking!);
  const interrupt = Boolean(blocking) && !inject && !older && ['running', 'waiting'].includes(blocking!.status);
  return <div className="chat-bubble active-bubble queue-notice" role="status">
    <p>{delivering ? 'Entregando este mensaje al turno en curso… El agente lo lee en cuanto termina el paso que está haciendo.'
      : blocking ? 'Este mensaje está en cola. Empezará cuando termine el trabajo anterior de esta sesión.'
        : 'Este mensaje está en cola y comenzará cuando haya disponibilidad.'}</p>
    <div className="queue-actions">
      {!delivering && inject ? <button type="button" className="btn small primary" disabled={sendNow.isPending}
        title="Entra en el turno en marcha, sin pararlo"
        onClick={() => sendNow.mutate({ runId: run.id, mode: 'inject' })}><Glyph icon={ACTION_ICON.send} /> Enviar ahora</button> : null}
      {!delivering && interrupt ? <button type="button" className="btn small" disabled={sendNow.isPending}
        title="Este turno no admite mensajes a mitad de camino: se para para que empiece éste"
        onClick={() => { if (window.confirm('El turno en curso no admite mensajes a mitad de camino. ¿Pararlo y empezar ya con este mensaje?')) sendNow.mutate({ runId: run.id, mode: 'interrupt' }); }}>Interrumpir y enviar</button> : null}
      {blocking ? <button type="button" className="btn small" onClick={() => goToRun(blocking.id)}>Ir al trabajo en curso</button> : null}
    </div>
    <ErrorNote error={sendNow.error} />
  </div>;
}

function TurnCard({ turn, attachments, active, blockingRun, older, open, onToggle, onFork, forking }: { turn: Turn; attachments: Attachment[]; active: boolean; blockingRun?: Run; older: boolean; open: boolean; onToggle: () => void; onFork: (point: 'user' | 'answer', answers?: string[]) => void; forking: boolean }): JSX.Element {
  const when = turn.at ? relativeTime(turn.at) : null;
  const files = [...turn.attachments];
  if (turn.kind === 'run') for (const file of attachments.filter((item) => item.claimedRunId === turn.run.id)) {
    if (!files.some((item) => item.name === file.displayName)) files.push({ name: file.displayName, mime: file.mimeType, size: file.sizeBytes });
  }
  return (
    <article id={`turn-${turn.key}`} className={`chat-turn ${active ? 'active' : 'historical'}`}>
      {active ? <div className="current-divider"><span>{turn.kind === 'run' && turn.run.status === 'queued' ? 'Turno en espera' : 'Turno actual'}</span></div> : null}
      <div className="chat-user"><strong>Tú</strong>{when ? <time>{when}</time> : null}{files.length ? <div className="chat-attachments">{files.map((file, index) => <span className="chat-attachment" key={`${file.name}-${index}`}><Glyph icon={ACTION_ICON.attach} size={16} /><span><strong>{file.name}</strong><small>{file.mime.startsWith('image/') ? 'Imagen' : 'Archivo'}{file.size !== null ? ` · ${formatBytes(file.size)}` : ''}</small></span></span>)}</div> : null}{turn.prompt?.trim() ? <div>{turn.prompt.trim()}</div> : files.length ? null : <div>(continúa de antes)</div>}<div className="chat-message-actions">{turn.prompt ? <CopyButton text={turn.prompt} label="Copiar mensaje" /> : null}<ForkButton disabled={forking} onClick={() => onFork('user')} /></div></div>
      <div className="chat-assistant"><span className="rail-mark chat-avatar" aria-hidden="true"><Glyph icon={NAV_ICON.brand} size={17} /></span><div className="chat-answer-column"><strong>Jarvis{turn.kind === 'run' && !turn.run.steeredIntoRunId && turn.run.status !== 'queued' && (runModel(turn.run) || runEffort(turn.run)) ? <span className="turn-engine">{engineLabel(runModel(turn.run), runEffort(turn.run), turn.run.provider)}</span> : null}</strong>
        {turn.kind === 'run' && turn.run.steeredIntoRunId ? <div className="chat-bubble steered-note"><RunStatusBadge status={turn.run.status} steered /><span>Entregado al trabajo en curso: la respuesta está en ese turno.</span><button type="button" className="btn small" onClick={() => goToRun(turn.run.steeredIntoRunId!)}>Ir a ese turno</button></div> : turn.kind === 'run' && (active || isRunLive(turn.run.status)) ? <><ActiveRun run={turn.run} fallback={turn.answer} forking={forking} onFork={(answers) => onFork('answer', answers)} />{turn.run.status === 'queued' ? <QueueNotice run={turn.run} blocking={blockingRun} older={older} /> : null}<button type="button" className="flow-toggle" aria-expanded={open} onClick={onToggle}>Ver flujo del turno</button>{isRunLive(turn.run.status) ? <LiveRunStatus run={turn.run} /> : null}{open ? <div className="chat-flow"><RunTurnBody run={turn.run} forking={forking} onFork={(answers) => onFork('answer', answers)} /></div> : null}</> : active && turn.kind === 'transcript' ? <>{turn.messages.filter((message) => message.role === 'assistant' && message.kind === 'text').map((message, index, all) => <div className="chat-bubble active-bubble" key={index}><Markdown source={message.text} /><div className="chat-message-actions"><CopyButton text={message.text} /><ForkButton disabled={forking} onClick={() => onFork('answer', all.slice(0, index + 1).map((item) => item.text))} /></div></div>)}<button type="button" className="flow-toggle" aria-expanded={open} onClick={onToggle}>Ver flujo del turno</button>{open ? <div className="chat-flow"><TranscriptTurnBody messages={turn.messages} prompt={turn.prompt} forking={forking} onFork={(answers) => onFork('answer', answers)} /></div> : null}</> : <>
          <HistoricalAnswer turn={turn} open={open} onToggle={onToggle} forking={forking} onFork={() => onFork('answer')} />
          {open ? <div className="chat-flow">{turn.kind === 'run' ? <RunTurnBody run={turn.run} forking={forking} onFork={(answers) => onFork('answer', answers)} /> : <TranscriptTurnBody messages={turn.messages} prompt={turn.prompt} forking={forking} onFork={(answers) => onFork('answer', answers)} />}</div> : null}
        </>}
      </div></div>
    </article>
  );
}

function HistoricalAnswer({ turn, open, onToggle, forking, onFork }: { turn: Turn; open: boolean; onToggle: () => void; forking: boolean; onFork: () => void }): JSX.Element {
  const [expanded, setExpanded] = useState(true);
  const [recovered, setRecovered] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState(false);
  const summary = turn.answer?.trim() || null;
  const transcript = [...(turn.messages ?? [])].reverse().find((message) => message.role === 'assistant' && message.kind === 'text' && message.text.trim() && (!summary || message.text.trim().startsWith(summary)))?.text ?? null;
  const needsRecovery = turn.kind === 'run' && !transcript && (summary?.length ?? 0) >= RESULT_SUMMARY_MAX;
  const runId = turn.kind === 'run' ? turn.run.id : null;

  useEffect(() => {
    if (!needsRecovery || !runId) return;
    let cancelled = false;
    void (async () => {
      let afterSeq = -1;
      let last: string | null = null;
      let events: RunEvent[];
      do {
        ({ events } = await get<{ events: RunEvent[] }>(`/api/runs/${encodeURIComponent(runId)}/events?afterSeq=${afterSeq}`));
        for (const event of events) {
          const payload = event.payload as { text?: unknown } | null;
          if (event.type === 'agent.text' && typeof payload?.text === 'string' && payload.text.trim() && (!summary || payload.text.trim().startsWith(summary))) last = payload.text;
        }
        if (events.length) afterSeq = events[events.length - 1]!.seq;
      } while (events.length === 5000);
      if (!cancelled) { setRecovered(last); setUnavailable(!last); }
    })().catch(() => { if (!cancelled) setUnavailable(true); });
    return () => { cancelled = true; };
  }, [needsRecovery, runId, summary]);

  const answer = transcript ?? recovered ?? summary;
  return <>
    <div className="chat-bubble active-bubble">
      {answer ? expanded ? <Markdown source={answer} /> : <div>{oneLine(answer.replace(/```jarvis-canvas[^]*?```/g, '[Canvas interactivo]'), 260)}</div> : <div>Sin respuesta</div>}
      {unavailable ? <p className="tiny muted">La respuesta completa no está disponible; se muestra el texto guardado.</p> : null}
      {answer ? <button type="button" className="flow-toggle" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{expanded ? 'Contraer respuesta' : 'Expandir respuesta'}</button> : null}
      <button type="button" className="flow-toggle" aria-expanded={open} onClick={onToggle}>{open ? '⌄' : '›'} &nbsp; Ver flujo del turno</button>
    </div>
    <div className="chat-message-actions">{answer && (!needsRecovery || transcript || recovered) ? <CopyButton text={answer} label="Copiar la última respuesta" /> : null}{answer ? <ForkButton disabled={forking} onClick={onFork} /> : null}</div>
  </>;
}

function ForkButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }): JSX.Element {
  return <button type="button" className="copy-btn fork-btn" title="Bifurcar desde aquí" aria-label="Bifurcar desde aquí" disabled={disabled} onClick={onClick}><Glyph icon={ACTION_ICON.fork} size={13} /></button>;
}

function ActiveRun({ run, fallback, forking, onFork }: { run: Run; fallback: string | null; forking: boolean; onFork: (answers: string[]) => void }): JSX.Element {
  const stream = useRunStream(run.id);
  const live = isRunLive(run.status);
  const groups: Array<{ text: string; events: typeof stream.events; mine?: boolean }> = [];
  let pending: typeof stream.events = [];
  for (const event of stream.events) {
    const payload = event.payload as Record<string, unknown>;
    if (event.type === 'run.steer' && payload['state'] === 'delivered' && typeof payload['prompt'] === 'string') {
      groups.push({ text: parsePrompt(payload['prompt']).text, events: pending, mine: true }); pending = [];
      continue;
    }
    const message = (event.type === 'agent.text' || event.type === 'agent.result') && typeof payload['text'] === 'string' ? payload['text'].trim() : '';
    if (message) {
      if (groups.at(-1)?.text === message) { pending.push(event); continue; }
      groups.push({ text: message, events: pending }); pending = [];
    } else pending.push(event);
  }
  if (pending.length && groups.length) groups[groups.length - 1]!.events.push(...pending);
  if (!groups.length && fallback) groups.push({ text: fallback, events: pending });
  return <>
    {groups.map((group, index) => <div className={group.mine ? 'chat-user steered-message' : 'chat-bubble active-bubble'} key={index}>
      {group.mine ? <><strong>Tú · enviado durante el turno</strong><div>{group.text}</div></> : <>
        <Markdown source={group.text} />
        <div className="chat-message-actions"><CopyButton text={group.text} /><ForkButton disabled={forking} onClick={() => onFork(groups.slice(0, index + 1).filter((item) => !item.mine).map((item) => item.text))} /></div>
      </>}
      {group.events.length ? <details className="technical"><summary>Actividad técnica · {group.events.length} eventos</summary><EventTimeline events={group.events} /></details> : null}
    </div>)}
    {!groups.length && pending.length ? <details className="chat-bubble active-bubble technical"><summary>Actividad técnica · {pending.length} eventos</summary><EventTimeline events={pending} live={live} /></details> : null}
    {live && !stream.connected && !stream.ended ? <span className="tiny">Reconectando…</span> : null}
  </>;
}

function LiveRunStatus({ run }: { run: Run }): JSX.Element {
  const cancel = useCancelRun();
  return <div className="live-run-status"><RunStatusBadge status={run.status} /><button type="button" className="btn small danger" onClick={() => cancel.mutate(run.id)} disabled={cancel.isPending}><Glyph icon={ACTION_ICON.stop} /> Parar</button><ErrorNote error={cancel.error} /></div>;
}

/** El turno de un trabajo de Jarvis: su línea de eventos, en directo si sigue vivo. */
function RunTurnBody({ run, onFork, forking }: { run: Run; onFork: (answers: string[]) => void; forking: boolean }): JSX.Element {
  const stream = useRunStream(run.id);
  const live = isRunLive(run.status);

  const toolbar = (
    <span className="turn-tools">
      <RunStatusBadge status={run.status} />
      <span className="badge" title="Modelo y effort de este trabajo">{engineLabel(runModel(run), runEffort(run), run.provider)}</span>
      <span className={`badge ${PERMISSION[run.permissionProfile].tone}`} title={PERMISSION[run.permissionProfile].help}>
        <Glyph icon={PERMISSION_ICON[run.permissionProfile]} />
        {PERMISSION[run.permissionProfile].name}
      </span>
      {live && !stream.connected && !stream.ended ? <span className="badge warn">reconectando…</span> : null}
      <Link to={`/runs/${run.id}`} className="btn small icon ghost" title="Abrir en Trabajo" aria-label="Abrir este trabajo en Trabajo">
        <Glyph icon={ACTION_ICON.external} />
      </Link>
    </span>
  );

  return (
    <>
      {/*
        * Lo que se pidió ya está en la cabecera del turno: repetirlo como primera fila del hilo era
        * leerlo dos veces. Cambiar de trabajo empieza de cero: compacto y todo plegado.
        */}
      <EventTimeline
        key={run.id}
        events={stream.events}
        toolbar={toolbar}
        forkDisabled={forking}
        onForkAnswer={(selected) => {
          const answers: string[] = [];
          for (const event of stream.events) {
            if (event.seq > selected.seq) break;
            const payload = event.payload as Record<string, unknown>;
            const value = event.type === 'agent.error' ? payload['message'] ?? payload['text'] : payload['text'];
            if (['agent.text', 'agent.result', 'agent.error'].includes(event.type) && typeof value === 'string' && value.trim()) {
              const text = value.trim();
              if (answers.at(-1) !== text) answers.push(text);
            }
          }
          onFork(answers);
        }}
        live={live}
        empty={live
          ? 'Ya está lanzado; en cuanto el agente diga algo aparece aquí.'
          : (run.errorMessage ?? 'Este trabajo no dejó eventos.')}
      />
    </>
  );
}

/**
 * Lo que vino del transcript de la máquina.
 *
 * Un `/model` tecleado en la terminal y su respuesta llegan con `role: "user"` porque así los
 * guarda el fichero de sesión; se pintan como una línea pequeña, no como un mensaje de nadie.
 */
function TranscriptTurnBody({ messages, prompt, onFork, forking }: { messages: TranscriptMessage[]; prompt: string | null; onFork: (answers: string[]) => void; forking: boolean }): JSX.Element {
  // El primer mensaje es lo que se pidió, y eso ya está escrito entero en la cabecera del turno.
  const rest = prompt && messages[0]?.role === 'user' ? messages.slice(1) : messages;
  const visible = rest.filter((message) => message.role !== 'user' || message.kind !== 'text' || parsePrompt(message.text).text);
  return (
    <div className="messages">
      {visible.map((message, index) => {
        if (message.kind !== 'text') {
          return (
            <div key={index} className="cli-line" title={message.text}>
              <Glyph icon={message.kind === 'command' ? ACTION_ICON.go : NAV_ICON.terminal} size={13} />
              <span className="truncate mono">{message.label}</span>
            </div>
          );
        }
        return (
          <div key={index} className={`message ${message.role}`}>
            <div className="who">
              <span>{message.role === 'user' ? 'Tú' : message.role === 'assistant' ? 'Agente' : message.role}</span>
              {message.at ? (
                <span className="faint" title={new Date(message.at).toLocaleString()}>{relativeTime(message.at)}</span>
              ) : null}
              {message.role === 'assistant' ? <><CopyButton text={message.text} className="message-copy" /><ForkButton disabled={forking} onClick={() => onFork(visible.slice(0, index + 1).filter((item) => item.role === 'assistant' && item.kind === 'text').map((item) => item.text))} /></> : null}
            </div>
            <div className="body">
              {message.role === 'assistant' ? <Markdown source={message.text} /> : message.text}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ---- el compositor --------------------------------------------------------------

function WorkspaceComposer({ workspaceId, draftBody, draftVersion, attachments, provider, lastModel, lastEffort, engine, onSend }: {
  lastEffort: string | null;
  engine: Engine;
  onSend: () => void;
  workspaceId: string;
  draftBody: string;
  draftVersion: number;
  attachments: Attachment[];
  provider: Provider;
  /** El que se pidió en el último trabajo de esta sesión: lo normal es seguir con el mismo. */
  lastModel: string | null;
}): JSX.Element {
  const [profile, setProfile] = useState<PermissionProfile>(readPermissionPreference);
  const chooseProfile = (value: PermissionProfile): void => { setProfile(value); savePermissionPreference(value); };
  const [model, setModel] = useState(lastModel ?? '');
  const modelOk = isUsableModel(model);
  const [effort, setEffort] = useState(lastEffort ?? '');
  const nextModel = model || engine.model;
  const nextEffort = effort || engine.effort;
  const target = useTarget(workspaceId, profile);
  const createRun = useCreateRun(workspaceId);
  const upload = useUploadAttachment(workspaceId);
  const saveDraft = useSaveDraft(workspaceId);
  /**
   * Qué adjuntos van con el próximo envío. Se excluye aquí y no se borra allí: un fichero subido
   * vive en la máquina y caduca solo; lo que se decide aquí es qué se le pasa al agente.
   */
  const [excluded, setExcluded] = useState<string[]>([]);
  const [body, setBody] = useState('');
  const [inheritedContext, setInheritedContext] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);

  /**
   * Al cambiar de sesión se recarga el borrador del servidor, con el espejo local sólo como red
   * de seguridad de los últimos segundos. Cambiar de contexto no puede arrastrar texto de otro sitio.
   */
  useEffect(() => {
    const mirrored = window.localStorage.getItem(draftMirrorKey(workspaceId));
    const saved = mirrored && mirrored !== draftBody ? mirrored : draftBody;
    const fork = decodeForkDraft(saved);
    setInheritedContext(fork?.context ?? null);
    setBody(fork?.body ?? saved);
    setDirty(Boolean(mirrored && mirrored !== draftBody));
    // Sólo al cambiar de sesión: el borrador del servidor se refresca solo y no debe pisar lo escrito.
  }, [workspaceId]);

  // Guardado con retardo: escribir no puede costar una petición por tecla.
  const timer = useRef<number | null>(null);
  const onChangeBody = useCallback((value: string) => {
    setBody(value);
    setDirty(true);
    const saved = inheritedContext ? encodeForkDraft(inheritedContext, value) : value;
    window.localStorage.setItem(draftMirrorKey(workspaceId), saved);
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      saveDraft.mutate({ body: saved, expectedVersion: draftVersion }, { onSuccess: () => setDirty(false) });
    }, 600);
  }, [saveDraft, draftVersion, workspaceId, inheritedContext]);

  const staged = attachments.filter((file) => file.state === 'staged');
  const attached = staged.filter((file) => !excluded.includes(file.id));

  async function send(): Promise<void> {
    if (!body.trim()) return;
    // La clave de idempotencia es del envío, no del render: un doble toque manda la misma.
    const idempotencyKey = `${workspaceId}:${draftVersion}:${model}:${effort}:${body.length}:${body.slice(0, 24)}`;
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null; }
    await createRun.mutateAsync({
      prompt: inheritedContext ? attachForkContext(body, inheritedContext) : body,
      permissionProfile: profile,
      idempotencyKey,
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(attached.length ? { attachmentIds: attached.map((file) => file.id) } : {}),
    });
    // El borrador sólo se limpia cuando el servidor ya tiene el trabajo.
    setBody('');
    setInheritedContext(null);
    setDirty(false);
    window.localStorage.removeItem(draftMirrorKey(workspaceId));
    saveDraft.mutate({ body: '', expectedVersion: draftVersion });
  }

  return (
    <section className="ws-composer" aria-label="Mandar trabajo">
      <Composer
        value={body}
        onChange={onChangeBody}
        onSubmit={() => {
          const match = (provider === 'claude' || provider === 'codex') && body.trim().match(/^\/btw(?:\s+([^]*\S))?\s*$/i);
          if (match) {
            if (window.dispatchEvent(new CustomEvent('jarvis:btw', { cancelable: true, detail: { workspaceId, question: match[1] ?? '' } }))) onChangeBody('');
            return;
          }
          onSend(); void send();
        }}
        placeholder="¿Qué quieres que haga?"
        label="Qué quieres que haga el agente"
        submitLabel="Enviar"
        submitting={createRun.isPending}
        disabled={upload.isPending || !modelOk}
        rows={1}
        autoGrow
        controls={<>{provider === 'claude' || provider === 'codex' ? <SideQuestion workspaceId={workspaceId} model={model} /> : null}<span className={`permission-picker permission-${profile}`}><Glyph icon={PERMISSION_ICON[profile]} size={16} /><span className="permission-current" aria-hidden="true">{PERMISSION[profile].name}</span><select className="select" aria-label="Permisos" value={profile} onChange={(event) => chooseProfile(event.target.value as PermissionProfile)} title={PERMISSION[profile].help}>
          <option value="safe">◉ Sólo lectura</option><option value="auto">✎ Puede editar</option><option value="yolo">⚡ Sin restricciones</option>
        </select></span><span className="composer-spacer" /><ModelPicker provider={provider} value={model} onChange={setModel} current={engine.model} /><EffortPicker provider={provider} value={effort} onChange={setEffort} current={engine.effort} /></>}
        uploading={upload.isPending}
        onFiles={(chosen) => {
          // De uno en uno: el core reserva cuota por fichero y así un rechazo dice cuál falló.
          void chosen.reduce(
            (chain, file) => chain.then(() => upload.mutateAsync(file).then(() => undefined)),
            Promise.resolve(),
          ).catch(() => undefined);
        }}
        after={
          <>
            {staged.length ? (
              <div className="facts">
                {staged.map((file) => {
                  const off = excluded.includes(file.id);
                  return (
                    <span key={file.id} className={`fact ${off ? '' : 'ok'}`}>
                      <span className="fact-label"><Glyph icon={ACTION_ICON.attach} size={12} /></span>
                      <span className={`fact-value ${off ? 'faint' : ''}`} title={file.displayName}>
                        {file.displayName} · {formatBytes(file.sizeBytes)}
                      </span>
                      <button type="button" className="linklike tiny"
                        aria-label={`${off ? 'Incluir' : 'Quitar'} ${file.displayName}`}
                        onClick={() => setExcluded((list) => (
                          off ? list.filter((id) => id !== file.id) : [...list, file.id]
                        ))}>
                        {off ? 'incluir' : 'quitar'}
                      </button>
                    </span>
                  );
                })}
              </div>
            ) : null}
            <ErrorNote error={upload.error} />
            {inheritedContext ? <p className="tiny muted fork-context-note"><Glyph icon={ACTION_ICON.fork} size={13} /> Contexto de la sesión original incluido</p> : null}
            {/*
              * El permiso se queda a la vista y entero: es lo que decide qué puede tocar el agente
              * en una máquina de verdad. Lo único que se compacta es la explicación, a una línea.
              */}
            <p className="tiny muted permission-help">
              <Glyph icon={PERMISSION_ICON[profile]} size={13} />
              <span>{nextModel || nextEffort ? `${engineLabel(nextModel, nextEffort, provider)} · ` : ''}{profile === 'yolo' ? 'Sin aislamiento' : PERMISSION[profile].help} · {target.data?.target ? `${target.data.target.provider} en ${target.data.target.executionHost}` : target.isLoading ? 'resolviendo destino…' : 'destino no disponible'}{dirty ? ' · guardando…' : ''}</span>
            </p>
            {modelOk ? null : (
              <p className="tiny model-invalid" role="status">
                Eso no parece el nombre de un modelo: letras, cifras y <span className="mono">. _ : / @ -</span>, sin espacios.
              </p>
            )}
            <ErrorNote error={target.error} />
          </>
        }
      />
      <ErrorNote error={createRun.error} />
    </section>
  );
}
