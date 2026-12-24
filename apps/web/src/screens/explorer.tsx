/**
 * Sesiones: volver a lo que se estaba haciendo, en un toque.
 *
 * Una sola lista, lo último primero, sin carpetas que abrir: casi siempre se viene a por la de hace
 * un rato. Arriba, lo que está en marcha con su cinta; las máquinas son un filtro, no un cajón. El
 * filtro vive en la URL (`?g=bastion`) para que un enlace o el «atrás» lo recuperen.
 *
 * En pantallas anchas la misma lista se queda puesta al lado de la conversación (`SessionsPane`).
 */
import type { JSX, ReactNode } from 'react';
import { useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Run, SessionSummary, TranscriptMessage, Workspace } from '@jarvis/contracts';
import { useQuery } from '@tanstack/react-query';
import { useOpenWorkspace, useRuns, useSessions, useWorkspaces } from '../api/queries.js';
import { get } from '../api/client.js';
import { useRunActivity } from '../api/run-activity.js';
import { useRoute } from '../router.js';
import { terminalHref } from '../api/links.js';
import { AccountButton } from '../ui/account.jsx';
import { openAiSearch } from '../ui/ai/open-search.js';
import { RenameButton } from '../ui/ai/rename.jsx';
import { clock, currentStep } from '../ui/activity.js';
import { CopyButton, Empty, ErrorNote, Link, Loading, StaleNote, relativeTime } from '../ui/bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, PROVIDER_ICON, RUN_STATUS_ICON } from '../ui/icons.jsx';
import { modelLabel, RUN_STATUS, runTitle } from '../ui/labels.js';
import { liveFor, liveSessions, type LiveSession } from '../ui/live-sessions.js';
import { PHONE, useMedia } from '../ui/media.js';
import { openNewSession } from '../ui/new-session.jsx';
import { Ribbon } from '../ui/ribbon.jsx';
import { Sheet } from '../ui/sheet.jsx';
import { latestSessionText, sessionText } from '../ui/session-text.js';
import { TopBar } from '../ui/top-bar.jsx';
import { useNear } from '../ui/use-near.js';
import { useNow } from '../ui/use-now.js';

/** Dónde trabaja: la carpeta y la máquina, o sólo la máquina si nadie dijo la carpeta. */
export const placeOf = (run: Pick<Run, 'cwd' | 'workHost'>): string => (run.cwd ? `${folderName(run.cwd)} en ${run.workHost}` : run.workHost);

/** El nombre corto de una carpeta: lo último de la ruta. */
export function folderName(cwd: string | null | undefined): string {
  if (!cwd) return 'sin carpeta';
  const parts = cwd.replace(/\/+$/, '').split('/').filter(Boolean);
  return parts.at(-1) ?? '/';
}

const sessionKey = (session: SessionSummary): string =>
  `${session.ref.host}:${session.ref.provider}:${session.ref.sessionId}`;

const activity = (session: SessionSummary): number =>
  Date.parse(session.lastActivityAt ?? session.startedAt ?? '') || 0;

export interface SessionGroup {
  name: string;
  sessions: SessionSummary[];
  providers: string[];
  lastActivityAt: string | null;
}

/**
 * Agrupar por servidor y ordenar servidores y sesiones por la actividad más reciente.
 *
 * El índice puede traer varias rutas para la misma sesión de una máquina: se queda la más reciente.
 */
export function groupSessions(rows: SessionSummary[]): SessionGroup[] {
  const groups = new Map<string, SessionSummary[]>();
  const unique = new Map<string, SessionSummary>();
  for (const row of rows) {
    const key = sessionKey(row);
    const previous = unique.get(key);
    if (!previous || activity(row) > activity(previous)) unique.set(key, row);
  }
  for (const row of unique.values()) {
    const name = row.ref.host;
    const list = groups.get(name) ?? [];
    list.push(row);
    groups.set(name, list);
  }
  return [...groups.entries()]
    .map(([name, sessions]) => {
      const sorted = [...sessions].sort((a, b) => activity(b) - activity(a));
      return {
        name,
        sessions: sorted,
        providers: [...new Set(sorted.map((session) => session.ref.provider))],
        lastActivityAt: sorted[0]?.lastActivityAt ?? sorted[0]?.startedAt ?? null,
      };
    })
    .sort((a, b) => (Date.parse(b.lastActivityAt ?? '') || 0) - (Date.parse(a.lastActivityAt ?? '') || 0));
}

/** En qué tramo de la lista cae una fecha. Lo de hoy no necesita más; lo viejo, su mes. */
export function dayBand(at: number, now = Date.now()): string {
  if (!at) return 'Sin fecha';
  const start = (value: number): number => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((start(now) - start(at)) / 86_400_000);
  if (days <= 0) return 'Hoy';
  if (days === 1) return 'Ayer';
  if (days < 7) return 'Esta semana';
  if (days < 30) return 'Este mes';
  const name = new Date(at).toLocaleDateString('es-ES', { month: 'long', year: 'numeric' });
  return name.charAt(0).toUpperCase() + name.slice(1);
}

/** La hora si es de hoy; si no, el día. En una lista no hace falta más. */
export function shortWhen(iso: string | null, now = new Date()): string {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return '';
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' });
  const days = (now.getTime() - date.getTime()) / 86_400_000;
  return days < 6 ? date.toLocaleDateString('es-ES', { weekday: 'short' }) : date.toLocaleDateString('es-ES', { day: 'numeric', month: 'short' });
}

// Evita pedir decenas de exportaciones a la vez con índices antiguos que no traen vista previa.
let previewRequests = 0;
const previewWaiters: Array<() => void> = [];
async function recoverPreview(session: SessionSummary): Promise<string | null> {
  if (previewRequests >= 3) await new Promise<void>((resolve) => previewWaiters.push(resolve));
  previewRequests += 1;
  try {
    const ref = session.ref;
    const result = await get<{ messages: TranscriptMessage[] }>(`/api/sessions/transcript?host=${encodeURIComponent(ref.host)}&provider=${encodeURIComponent(ref.provider)}&sessionId=${encodeURIComponent(ref.sessionId)}&last=40`);
    return latestSessionText(result.messages);
  } finally {
    previewRequests -= 1;
    previewWaiters.shift()?.();
  }
}

// ---- el filtro, compartido entre la portada y la lista que acompaña al chat ------------------

let hostFilter: string | null = new URLSearchParams(globalThis.location?.search ?? '').get('g');
const filterListeners = new Set<() => void>();
const setHostFilter = (host: string | null): void => {
  hostFilter = host;
  for (const listener of filterListeners) listener();
};
const useHostFilter = (): string | null => useSyncExternalStore(
  (listener) => { filterListeners.add(listener); return () => { filterListeners.delete(listener); }; },
  () => hostFilter,
);

/** Cuántas filas se pintan de entrada y cuántas más al llegar al final. */
const PAGE = 40;

/** Todo lo que la lista necesita saber, con el buscador y el filtro ya aplicados. */
function useSessionList() {
  const [query, setQuery] = useState('');
  const asked = useDeferredValue(query.trim());
  const host = useHostFilter();
  const sessions = useSessions(asked ? { q: asked } : {});
  const runs = useRuns();
  const workspaces = useWorkspaces();
  const live = useMemo(() => liveSessions(runs.data?.runs ?? []), [runs.data]);
  const rows = useMemo(() => sessions.data?.sessions ?? [], [sessions.data]);
  const [showEmpty, setShowEmpty] = useState(false);
  const groups = useMemo(() => groupSessions(showEmpty ? rows : rows.filter((row) => !row.empty)), [rows, showEmpty]);
  const list = useMemo(() => groups.filter((group) => !host || group.name === host).flatMap((group) => group.sessions)
    .sort((a, b) => activity(b) - activity(a)), [groups, host]);
  /** Qué workspaces tienen trabajo que se paró mal y nadie ha mirado. */
  const attention = useMemo(() => new Set((runs.data?.runs ?? [])
    .filter((run) => !run.acknowledgedAt && ['failed', 'timed_out', 'waiting'].includes(run.status))
    .map((run) => run.workspaceId)), [runs.data]);
  return {
    query, setQuery, searching: Boolean(asked), host, sessions, groups, list, live, attention,
    workspaces: workspaces.data?.workspaces ?? [], rows,
    empty: rows.filter((row) => row.empty).length, showEmpty, setShowEmpty,
  };
}
type SessionListState = ReturnType<typeof useSessionList>;

const RenameSessions = ({ state, compact }: { state: SessionListState; compact?: boolean }): JSX.Element => (
  <RenameButton kind="sessions" items={state.list.filter((session) => !session.empty).map((session) => ({ ref: session.ref, named: session.namedBy }))} compact={compact ?? false} />
);

export function SessionsScreen(): JSX.Element {
  const state = useSessionList();
  const route = useRoute();
  const phone = useMedia(PHONE);
  const wanted = route.query.get('g');
  // La URL manda al llegar; después, el filtro la reescribe sin llenar el historial.
  useEffect(() => { if (wanted !== hostFilter) setHostFilter(wanted); }, [wanted]);
  const choose = (host: string | null): void => {
    setHostFilter(host);
    route.navigate(host ? `/?g=${encodeURIComponent(host)}` : '/', { replace: true });
  };
  return <>
    <TopBar title="Sesiones" actions={<>{phone ? <Link to="/quick" className="icon-btn" aria-label="Pregunta efímera" title="Pregunta efímera"><Glyph icon={NAV_ICON.quick} size={20} /></Link> : null}<RenameSessions state={state} />{phone ? null : <NewButton />}</>}>
      <SessionSearch state={state} account={phone} />
      <HostChips state={state} onChoose={choose} />
    </TopBar>
    <div className="sessions"><SessionRows state={state} activeId={null} /></div>
    {phone ? <button type="button" className="fab" onClick={() => openNewSession(hostFilter ? { host: hostFilter } : undefined)}>
      <Glyph icon={ACTION_ICON.new} size={20} />Nueva
    </button> : null}
  </>;
}

/** La misma lista, quieta a la izquierda mientras se trabaja. */
export function SessionsPane({ activeId }: { activeId: string | null }): JSX.Element {
  const state = useSessionList();
  const wanted = useRoute().query.get('g');
  useEffect(() => { if (wanted && wanted !== hostFilter) setHostFilter(wanted); }, [wanted]);
  return (
    <aside className="pane" aria-label="Lista de sesiones">
      <header className="topbar">
        <div className="topbar-row">
          <h2 className="topbar-title pane-title">Sesiones</h2>
          <RenameSessions state={state} compact />
          <NewButton />
        </div>
        <SessionSearch state={state} />
        <HostChips state={state} onChoose={setHostFilter} />
      </header>
      <div className="pane-scroll"><SessionRows state={state} activeId={activeId} vigil={activeId !== null} /></div>
    </aside>
  );
}

const NewButton = (): JSX.Element => (
  <button type="button" className="btn small primary" onClick={() => openNewSession(hostFilter ? { host: hostFilter } : undefined)}>
    <Glyph icon={ACTION_ICON.new} />Nueva sesión
  </button>
);

function SessionSearch({ state, account = false }: { state: SessionListState; account?: boolean }): JSX.Element {
  return (
    <div className="search-row">
      <div className="search-box">
        <Glyph icon={ACTION_ICON.search} size={16} className="search-glyph" />
        <input className="input" type="search" enterKeyHint="search" placeholder="Título, carpeta, texto…" aria-label="Buscar sesiones"
          value={state.query} onChange={(event) => state.setQuery(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Escape') state.setQuery(''); }} />
        {state.query ? (
          <button type="button" className="icon-btn clear" aria-label="Borrar la búsqueda" onClick={() => state.setQuery('')}><Glyph icon={ACTION_ICON.reject} size={16} /></button>
        ) : null}
      </div>
      <AiSearchButton scope="sessions" query={state.query} />
      {account ? <AccountButton /> : null}
    </div>
  );
}

/** Junto a la lupa: cuando no se recuerda ninguna palabra exacta. */
export const AiSearchButton = ({ scope, query }: { scope: 'sessions' | 'runs'; query: string }): JSX.Element => (
  <button type="button" className="icon-btn" aria-label="Buscar con IA" title="Buscar con IA: describe lo que recuerdes" aria-haspopup="dialog" onClick={() => openAiSearch(scope, query)}>
    <Glyph icon={ACTION_ICON.aiSearch} size={18} />
  </button>
);

function HostChips({ state, onChoose }: { state: SessionListState; onChoose: (host: string | null) => void }): JSX.Element | null {
  const { groups, host } = state;
  // El filtro elegido se ofrece siempre, aunque la búsqueda lo haya dejado sin resultados.
  const names = [...groups.map((group) => group.name), ...(host && !groups.some((group) => group.name === host) ? [host] : [])];
  if (names.length < 2 && !host) return null;
  return (
    <div className="chips" role="group" aria-label="Filtrar por máquina">
      <button type="button" className="chip-btn" aria-pressed={host === null} onClick={() => onChoose(null)}>Todas</button>
      {names.map((name) => (
        <button key={name} type="button" className="chip-btn" aria-pressed={host === name} onClick={() => onChoose(host === name ? null : name)}>
          {name}<span className="num">{groups.find((group) => group.name === name)?.sessions.length ?? 0}</span>
        </button>
      ))}
    </div>
  );
}

function SessionRows({ state, activeId, vigil = true }: {
  state: SessionListState;
  activeId: string | null;
  /** Enseñar arriba lo que está en marcha. La portada ya lo enseña en grande, y dos veces sobra. */
  vigil?: boolean;
}): JSX.Element {
  const { sessions, list, live, workspaces, searching, host, attention, empty } = state;
  const [limit, setLimit] = useState(PAGE);
  const [menu, setMenu] = useState<SessionSummary | null>(null);
  useEffect(() => setLimit(PAGE), [host, searching]);

  // Lo que está en marcha va arriba y no se repite debajo. Buscando se quiere encontrar, no vigilar.
  const running = searching || !vigil ? [] : [...live].filter(([, { run }]) => !host || run.workHost === host);
  const above = new Set(running.map(([id]) => id));
  const rest = list.filter((session) => {
    const found = liveFor(live, session, workspaces);
    return !found || !above.has(found.run.workspaceId);
  });
  const shown = rest.slice(0, limit);

  const rows: ReactNode[] = [];
  let band = '';
  for (const session of shown) {
    const next = dayBand(activity(session));
    if (next !== band) { band = next; rows.push(<h3 key={`b:${next}`} className="band">{next}</h3>); }
    rows.push(<SessionRow key={sessionKey(session)} session={session} active={Boolean(activeId) && session.workspaceId === activeId}
      showHost={!host} failing={Boolean(session.workspaceId && attention.has(session.workspaceId))}
      live={liveFor(live, session, workspaces)} onMenu={() => setMenu(session)} />);
  }

  return <>
    <StaleNote stale={sessions.data?.stale} freshness={sessions.data?.freshness} />
    <ErrorNote error={sessions.error} onRetry={() => void sessions.refetch()} />
    {running.length ? <section aria-label="Sesiones en marcha" className="live-list">
      <h3 className="band">En marcha</h3>
      {running.map(([id, entry]) => <LiveRow key={id} id={id} entry={entry} active={id === activeId} title={liveTitle(id, entry.run, state.rows, workspaces)} />)}
    </section> : null}
    {sessions.isLoading ? <Loading rows={7} label="Buscando sesiones…" /> : null}
    {rows}
    {rest.length > limit ? <MoreRows onMore={() => setLimit((value) => value + PAGE)} /> : null}
    {!sessions.isLoading && !sessions.error && rest.length === 0 && running.length === 0 ? <NoSessions state={state} /> : null}
    {sessions.data?.truncated && rest.length <= limit ? <p className="list-note">Se ven las {state.rows.length} más recientes. Busca para llegar a las demás.</p> : null}
    {empty ? (
      <button type="button" className="list-note linklike" onClick={() => state.setShowEmpty((value) => !value)}>
        {state.showEmpty ? 'Ocultar las vacías' : `Mostrar ${empty} ${empty === 1 ? 'sesión vacía' : 'sesiones vacías'}`}
      </button>
    ) : null}
    <SessionMenu session={menu} onClose={() => setMenu(null)} />
  </>;
}

function NoSessions({ state }: { state: SessionListState }): JSX.Element {
  if (state.query) {
    return <Empty icon={ACTION_ICON.search} title="Nada coincide" hint={state.host ? `Buscando sólo en ${state.host}.` : 'Si no recuerdas las palabras, descríbelo.'}
      action={<div className="row">
        <button type="button" className="btn primary" onClick={() => openAiSearch('sessions', state.query)}><Glyph icon={ACTION_ICON.aiSearch} />Buscar con IA</button>
        <button type="button" className="btn" onClick={() => state.setQuery('')}>Borrar la búsqueda</button>
      </div>} />;
  }
  // Tras un reinicio el índice tarda en recorrer la flota: «no hay» y «aún no he mirado» no son lo mismo.
  if (state.sessions.data?.indexScannedAt == null) {
    return <Empty icon={ACTION_ICON.timer} title="Todavía buscando sesiones en las máquinas" hint="Tarda unos minutos después de arrancar. Se llena solo." />;
  }
  return <Empty icon={NAV_ICON.sessions} title={state.host ? `No hay sesiones en ${state.host}` : 'No hay sesiones'}
    hint={`Último repaso ${relativeTime(state.sessions.data.indexScannedAt)}.`}
    action={<button type="button" className="btn primary" onClick={() => openNewSession(state.host ? { host: state.host } : undefined)}>Empezar una sesión</button>} />;
}

/** El final de la lista pide más al asomar; el botón queda para quien va con teclado. */
function MoreRows({ onMore }: { onMore: () => void }): JSX.Element {
  const box = useRef<HTMLButtonElement>(null);
  const near = useNear(box, '600px');
  const more = useRef(onMore);
  more.current = onMore;
  useEffect(() => { if (near) more.current(); }, [near]);
  return <button ref={box} type="button" className="list-note linklike" onClick={onMore}>Ver más sesiones</button>;
}

/** Cómo se llama una sesión en marcha: por su nombre y, si aún no tiene, por lo que se le pidió. */
export function liveTitle(id: string, run: Run, sessions: SessionSummary[], workspaces: Workspace[]): string {
  const session = sessions.find((candidate) => candidate.workspaceId === id);
  return sessionText(workspaces.find((workspace) => workspace.id === id)?.title)
    ?? sessionText(session?.workspaceTitle) ?? sessionText(session?.title) ?? runTitle(run);
}

/** Una sesión trabajando: su cinta creciendo y, debajo, qué está haciendo en este momento. */
export function LiveRow({ id, entry, title, active = false }: { id: string; entry: LiveSession; title: string; active?: boolean }): JSX.Element {
  const { run, queued } = entry;
  const { activity: seen, live } = useRunActivity(run);
  const now = useNow(live);
  const waiting = run.status === 'queued' || run.status === 'waiting';
  const step = currentStep(seen);
  const since = Date.parse(run.startedAt ?? run.createdAt);
  return (
    <Link to={`/w/${id}`} className={`live-row ${waiting ? 'waiting' : ''}`} aria-current={active ? 'page' : undefined}>
      <span className="live-head">
        <strong className="truncate">{title}</strong>
        <span className="num">{clock(now - since)}</span>
      </span>
      <Ribbon activity={seen} live={live && !waiting} size="thin" />
      <span className="live-now truncate">
        {waiting ? <><Glyph icon={RUN_STATUS_ICON[run.status]} size={13} /> {RUN_STATUS[run.status].name}</> : step.label}
      </span>
      <span className="row-meta truncate">{placeOf(run)}{queued ? `, ${queued} más en cola` : ''}</span>
    </Link>
  );
}

function SessionRow({ session, active, failing, live, showHost, onMenu }: {
  session: SessionSummary;
  active: boolean;
  failing: boolean;
  live: LiveSession | undefined;
  showHost: boolean;
  onMenu: () => void;
}): JSX.Element {
  const row = useRef<HTMLDivElement>(null);
  const near = useNear(row, '200px');
  const open = useOpenSession();
  const indexed = sessionText(session.preview);
  const recovered = useQuery({
    queryKey: ['session-preview-recovery', session.ref.host, session.ref.provider, session.ref.sessionId],
    queryFn: () => recoverPreview(session),
    enabled: near && !indexed && !session.empty,
    staleTime: 5 * 60_000,
    retry: false,
  });
  const preview = indexed ?? recovered.data ?? null;
  const title = sessionText(session.workspaceTitle) ?? sessionText(session.title) ?? preview ?? 'Sin nombre todavía';
  // Una sesión sin un solo turno no se puede continuar: se explica en su menú, que ofrece lo que sí.
  const dead = session.resumable === false;
  return (
    <div ref={row} className={`session-row ${failing ? 'failing' : ''}`} aria-busy={open.pending || undefined}>
      <a className="session-open" href={session.workspaceId ? `/w/${session.workspaceId}` : '/'} aria-current={active ? 'page' : undefined}
        onClick={(event) => {
          if (session.workspaceId && (event.metaKey || event.ctrlKey || event.shiftKey)) return;
          event.preventDefault();
          if (dead) onMenu(); else open.go(session);
        }}>
        <span className="session-mark" title={session.ref.provider}><Glyph icon={open.pending ? RUN_STATUS_ICON.running : PROVIDER_ICON[session.ref.provider] ?? NAV_ICON.terminal} size={16} className={open.pending ? 'spin' : undefined} /><span className="visually-hidden">{session.ref.provider}</span></span>
        <span className="session-text">
          <span className="session-title">
            {session.isFork ? <span title="Sesión bifurcada"><Glyph icon={ACTION_ICON.fork} size={13} /><span className="visually-hidden">Bifurcada: </span></span> : null}
            <span className="truncate">{title}</span>
          </span>
          <span className="session-sub truncate">
            <span className="row-meta">{folderName(session.cwd)}{showHost ? ` en ${session.ref.host}` : ''}</span>
            {preview && preview !== title ? <span className="session-preview"> {preview}</span> : null}
          </span>
          {open.error ? <span className="session-error" role="alert">No se pudo abrir: {open.error.message}</span> : null}
        </span>
        <span className="session-when num">{shortWhen(session.lastActivityAt ?? session.startedAt)}
          {live ? <span className="badge running">{RUN_STATUS[live.run.status].name}</span> : failing ? <span className="badge danger">Falló</span> : session.empty ? <span className="badge">Vacía</span> : null}
        </span>
      </a>
      <button type="button" className="icon-btn session-more" aria-label={`Más sobre ${title}`} onClick={onMenu}><Glyph icon={ACTION_ICON.more} size={18} /></button>
    </div>
  );
}

/** Abrir una sesión: si Jarvis ya la conoce, se va; si es del índice, primero se da de alta. */
export function useOpenSession(onOpened: () => void = () => {}): { go: (session: SessionSummary) => void; pending: boolean; error: Error | null } {
  const route = useRoute();
  const open = useOpenWorkspace();
  return {
    pending: open.isPending,
    error: open.error,
    go: (session) => {
      if (session.workspaceId) { onOpened(); route.navigate(`/w/${session.workspaceId}`); return; }
      open.mutate({ ref: session.ref, cwd: session.cwd, title: sessionText(session.title) }, {
        onSuccess: (result) => { onOpened(); route.navigate(`/w/${result.workspace.id}`); },
      });
    },
  };
}

/** Lo que no es abrir: la ruta entera, la terminal, y empezar otra en la misma carpeta. */
function SessionMenu({ session, onClose }: { session: SessionSummary | null; onClose: () => void }): JSX.Element {
  const kept = useRef(session);
  if (session) kept.current = session;
  const shown = session ?? kept.current;
  const open = useOpenSession();
  const dead = shown?.resumable === false;
  const title = shown ? sessionText(shown.workspaceTitle) ?? sessionText(shown.title) ?? sessionText(shown.preview) ?? 'Sin nombre todavía' : '';
  return (
    <Sheet open={session !== null} onClose={onClose} title={title}
      description={dead ? 'Nadie habló nunca en esta sesión, así que no hay nada que continuar.' : undefined}>
      {shown ? <>
        <dl className="facts-list">
          <dt>Carpeta</dt><dd className="mono">{shown.cwd ?? 'sin carpeta conocida'}{shown.cwd ? <CopyButton text={shown.cwd} label="Copiar la ruta" /> : null}</dd>
          <dt>Máquina</dt><dd>{shown.ref.host}</dd>
          <dt>Agente</dt><dd>{shown.ref.provider}{shown.model ? `, ${modelLabel(shown.model)}` : ''}</dd>
          {shown.messageCount ? <><dt>Mensajes</dt><dd>{shown.messageCount}</dd></> : null}
          <dt>Última vez</dt><dd>{relativeTime(shown.lastActivityAt)}</dd>
        </dl>
        <div className="options">
          <button type="button" className="option" disabled={open.pending} onClick={() => { open.go(shown); if (shown.workspaceId) onClose(); }}>
            <Glyph icon={ACTION_ICON.open} size={18} /><span className="option-text"><strong>{open.pending ? 'Abriendo…' : 'Abrir la conversación'}</strong></span>
          </button>
          <button type="button" className="option" onClick={() => { onClose(); openNewSession({ host: shown.ref.host, provider: shown.ref.provider, cwd: shown.cwd }); }}>
            <Glyph icon={ACTION_ICON.new} size={18} /><span className="option-text"><strong>Empezar otra en esta carpeta</strong><small>Misma máquina y mismo agente, conversación nueva.</small></span>
          </button>
          <Link className="option" to={terminalHref({ host: shown.ref.host, provider: shown.ref.provider, sessionId: shown.ref.sessionId, from: shown.workspaceId })}>
            <Glyph icon={NAV_ICON.terminal} size={18} /><span className="option-text"><strong>Abrir en la terminal</strong></span>
          </Link>
        </div>
        <ErrorNote error={open.error} />
      </> : null}
    </Sheet>
  );
}

