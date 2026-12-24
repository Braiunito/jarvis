/**
 * El armazón.
 *
 * Cinco destinos. En ancho viven en un carril estrecho, con el buscador, el escudo y la cuenta al
 * pie; en el teléfono bajan a una barra con Sesiones en el centro, que es donde llega el pulgar y
 * a donde casi siempre se viene. Dentro de una conversación esa barra desaparece: ahí la pantalla
 * entera es para leer y escribir, y se sale con la flecha.
 *
 * Con sitio para dos columnas, la lista de sesiones se queda puesta y se salta de una a otra sin
 * perderla de vista. No hay cabecera común: cada pantalla lleva la suya y gasta lo que necesita.
 *
 * La URL manda: el workspace, el run o la terminal activos están ahí, no en un estado escondido.
 */
import type { JSX, ReactNode } from 'react';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import type { Alert } from '@jarvis/contracts';
import { get, post, UnauthenticatedError } from './api/client.js';
import { clearQuick } from './api/quick.js';
import { onWorkerMessage } from './api/push.js';
import { keys, useAlertBadge, useAlertPreview, useMarkAlertsRead, useMetrics, useRuns } from './api/queries.js';
import { navigate, useRoute } from './router.js';
import { Announcer } from './ui/announce.jsx';
import { Brand } from './ui/brand.jsx';
import { AccountButton } from './ui/account.jsx';
import { Link, Loading, relativeTime } from './ui/bits.jsx';
import { CommandPalette, openCommandPalette } from './ui/command-palette.jsx';
import { NewSessionDialog } from './ui/new-session.jsx';
import { AiSearch } from './ui/ai/search.jsx';
import { ACTION_ICON, BELL_ICON, Glyph, IMPORTANCE_ICON, NAV_ICON, type LucideIcon } from './ui/icons.jsx';
import { alertTarget } from './ui/alert-target.js';
import { HealthShield, MeContext, type Me } from './ui/health-shield.jsx';
import { IMPORTANCE, isRunLive } from './ui/labels.js';
import { PHONE, useMedia, WIDE } from './ui/media.js';
import { Sheet } from './ui/sheet.jsx';
import { useSidebar } from './ui/sidebar.js';
import { LoginScreen } from './screens/login.jsx';
import { EnrollScreen } from './screens/enroll.jsx';
import { Boundary } from './ui/boundary.jsx';
import { SessionsPane, SessionsScreen } from './screens/explorer.jsx';
import { HomeScreen } from './screens/home.jsx';
import { QuickScreen } from './screens/quick.jsx';
import { WorkspaceScreen } from './screens/workspace.jsx';

// Lo que no se usa en cada visita llega cuando se abre: la terminal sola pesa como todo el chat.
const RunCenterScreen = lazy(() => import('./screens/runs.jsx').then((module) => ({ default: module.RunCenterScreen })));
const HealthScreen = lazy(() => import('./screens/health.jsx').then((module) => ({ default: module.HealthScreen })));
const TerminalScreen = lazy(() => import('./screens/terminal.jsx').then((module) => ({ default: module.TerminalScreen })));
const AlertsScreen = lazy(() => import('./screens/alerts.jsx').then((module) => ({ default: module.AlertsScreen })));
const WhatsappScreen = lazy(() => import('./screens/whatsapp.jsx').then((module) => ({ default: module.WhatsappScreen })));
const MachineRoomScreen = lazy(() => import('./screens/machine-room.jsx').then((module) => ({ default: module.MachineRoomScreen })));

/**
 * Los defaults se ponen aquí, no se aceptan.
 *
 * Un 401 no se reintenta: significa que hay que volver al login, y reintentarlo sólo retrasa
 * enterarse. Un error de red sí, una vez.
 */
const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => !(error instanceof UnauthenticatedError) && failureCount < 1,
      refetchOnWindowFocus: true,
      refetchOnReconnect: true,
      staleTime: 10_000,
    },
    mutations: { retry: 0 },
  },
});

function RailLink({ to, icon, label, active, count, tone, hint }: {
  to: string;
  icon: LucideIcon;
  label: string;
  active: boolean;
  count?: number | null;
  tone?: 'danger' | 'live';
  hint?: string;
}): JSX.Element {
  return (
    <Link to={to} className="rail-item" title={label} aria-current={active ? 'page' : undefined} aria-label={count && hint ? `${label}, ${hint}` : undefined}>
      <span className="rail-icon"><Glyph icon={icon} size={21} />
        {count ? <span className={`rail-count ${tone ?? ''}`} title={hint} aria-hidden="true">{count > 99 ? '99+' : count}</span> : null}
      </span>
      <span className="rail-label">{label}</span>
    </Link>
  );
}

function Rail({ tucked, onToggle }: { tucked: boolean; /** Nada donde no hay lista que recoger. */ onToggle: (() => void) | null }): JSX.Element {
  const route = useRoute();
  const phone = useMedia(PHONE);
  const runs = useRuns();
  const metrics = useMetrics(24);
  const badge = useAlertBadge();

  // Dos números distintos: lo que está en marcha y lo que se paró mal. Mezclarlos haría que el
  // segundo pasara desapercibido, que es justo el que hay que mirar.
  const all = runs.data?.runs ?? [];
  const working = all.filter((run) => ['queued', 'preparing', 'running', 'cancelling'].includes(run.status)).length;
  const attention = all.filter((run) => !run.acknowledgedAt && ['waiting', 'failed', 'timed_out'].includes(run.status)).length;
  // Sólo cuando se ha contado de verdad: un cero que en realidad es «no lo sé» sería peor que nada.
  const terminals = metrics.data?.terminals?.at ? metrics.data.terminals.open : 0;
  const unread = badge.data?.unread ?? 0;
  const top = badge.data?.unreadTop ?? null;

  // Instalada como aplicación, lo pendiente se ve también en el icono de la pantalla de inicio.
  useEffect(() => {
    const app = navigator as Navigator & { setAppBadge?: (count?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    try {
      if (unread > 0) void app.setAppBadge?.(unread).catch(() => undefined);
      else void app.clearAppBadge?.().catch(() => undefined);
    } catch { /* Un navegador sin insignias no tiene por qué saberlo nadie. */ }
  }, [unread]);

  const section = route.segments[0] ?? '';
  const sessions = (
    <RailLink key="s" to="/" icon={NAV_ICON.sessions} label="Sesiones" active={['', 'sessions', 'w'].includes(section)} />
  );
  const work = (
    <RailLink key="r" to="/runs" icon={NAV_ICON.runs} label="Trabajo" active={section === 'runs'}
      count={attention || working} tone={attention ? 'danger' : 'live'}
      hint={attention ? `${attention} por revisar` : `${working} en marcha`} />
  );
  const room = <RailLink key="m" to="/machine-room" icon={NAV_ICON.room} label="Sala" active={section === 'machine-room'} />;
  const terminal = (
    <RailLink key="t" to="/terminal" icon={NAV_ICON.terminal} label="Terminal" active={section === 'terminal'}
      count={terminals} hint={`${terminals} ${terminals === 1 ? 'abierta' : 'abiertas'}`} />
  );

  if (phone) {
    return (
      <nav className="rail" aria-label="Secciones">
        {work}{room}{sessions}{terminal}
        <RailLink to="/alerts" icon={unread ? BELL_ICON.unread : BELL_ICON.idle} label="Alertas" active={section === 'alerts'}
          count={unread} hint={`${unread} sin leer`} {...(top === 'high' || top === 'critical' ? { tone: 'danger' as const } : {})} />
      </nav>
    );
  }
  return (
    <nav className="rail" aria-label="Secciones">
      <Link to="/" className="rail-brand" aria-label="Jarvis, ir a Sesiones"><Brand /></Link>
      {onToggle ? <button type="button" className="rail-toggle" aria-label="Barra lateral" aria-expanded={!tucked}
        title={`${tucked ? 'Mostrar' : 'Ocultar'} la barra lateral (Ctrl B)`} onClick={onToggle}><Glyph icon={ACTION_ICON.sidebar} size={19} /></button> : null}
      {sessions}{work}{room}{terminal}
      <RailLink to="/quick" icon={NAV_ICON.quick} label="Efímero" active={section === 'quick'} />
      <RailLink to="/whatsapp" icon={NAV_ICON.whatsapp} label="WhatsApp" active={section === 'whatsapp'} />
      <span className="rail-gap" />
      <button type="button" className="rail-item" onClick={openCommandPalette} title="Buscar (Ctrl K)"
        aria-label="Buscar y saltar a cualquier sitio">
        <span className="rail-icon"><Glyph icon={ACTION_ICON.search} size={21} /></span><span className="rail-label">Buscar</span>
      </button>
      <AlertsBell current={section === 'alerts'} />
      <HealthShield label />
      <AccountButton />
    </nav>
  );
}

/**
 * La campana: lo último de un vistazo sin salir de donde estás. Tocar una alerta lleva a su
 * destino —o a ella misma, si no tiene— y la da por leída. Cambia de forma además de color: una
 * alerta normal no pinta igual que una crítica.
 */
function AlertsBell({ current }: { current: boolean }): JSX.Element {
  const badge = useAlertBadge();
  const unread = badge.data?.unread ?? 0;
  const top = badge.data?.unreadTop ?? null;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const preview = useAlertPreview(open);
  const markRead = useMarkAlertsRead();
  const loud = top === 'high' || top === 'critical';
  const summary = unread === 0
    ? 'Ninguna alerta sin leer.'
    : `${unread} sin leer${top ? `; la más grave, de importancia ${IMPORTANCE[top].name.toLowerCase()}` : ''}.`;

  const go = (alert: Alert): void => {
    setOpen(false);
    if (!alert.readAt) markRead.mutate({ ids: [alert.id] });
    const target = alert.link ? alertTarget(alert.link) : null;
    if (target && 'external' in target) { window.open(target.external, '_blank', 'noopener,noreferrer'); return; }
    navigate(target ? target.internal : `/alerts/${encodeURIComponent(alert.id)}`);
  };
  const alerts = preview.data?.alerts ?? [];
  return <>
    <button ref={button} type="button" className="rail-item alerts-bell" aria-haspopup="dialog" aria-expanded={open}
      aria-current={current ? 'page' : undefined} aria-label={`Alertas: ${summary}`} title={summary} onClick={() => setOpen(true)}>
      <span className="rail-icon">
        <Glyph icon={unread === 0 ? BELL_ICON.idle : loud ? BELL_ICON.ringing : BELL_ICON.unread} size={21} />
        {unread ? <span className={`rail-count ${loud ? 'danger' : ''}`} aria-hidden="true">{unread > 99 ? '99+' : unread}</span> : null}
      </span>
      <span className="rail-label">Alertas</span>
    </button>
    <Sheet open={open} onClose={() => setOpen(false)} title="Últimas alertas" anchor={button} className="alerts-sheet"
      actions={unread ? <button type="button" className="btn small ghost" onClick={() => markRead.mutate({ all: true })}>Marcar todo leído</button> : null}
      footer={<button type="button" className="btn small" onClick={() => { setOpen(false); navigate('/alerts'); }}>Ver todas las alertas</button>}>
      {preview.isLoading ? <Loading rows={3} label="Cargando las alertas…" /> : null}
      {!preview.isLoading && alerts.length === 0 ? <p className="small muted">No hay alertas.</p> : null}
      <div className="options">
        {alerts.map((alert) => (
          <button type="button" key={alert.id} className={`option ${IMPORTANCE[alert.importance].tone} ${alert.readAt ? '' : 'unread'}`} onClick={() => go(alert)}>
            <Glyph icon={IMPORTANCE_ICON[alert.importance]} size={18} />
            <span className="option-text">
              <strong>{alert.readAt ? null : <span className="visually-hidden">Sin leer: </span>}{alert.title}{alert.count > 1 ? ` ×${alert.count}` : ''}</strong>
              {alert.body ? <small className="clamp-2">{alert.body}</small> : null}
              <small className="faint">{relativeTime(alert.updatedAt ?? alert.createdAt)}, {alert.origin.app ?? alert.origin.host}</small>
            </span>
          </button>
        ))}
      </div>
    </Sheet>
  </>;
}

/**
 * Lo que cuenta el service worker a la ventana abierta.
 *
 * Una alerta nueva invalida todo lo de alertas para que la campana cambie sin esperar al sondeo;
 * tocar una notificación con la consola abierta la lleva a su enlace sin recargar.
 */
function useWorkerMessages(): void {
  const client = useQueryClient();
  useEffect(() => onWorkerMessage((message) => {
    if (message.type === 'jarvis:alert') void client.invalidateQueries({ queryKey: keys.alerts });
    if (message.type === 'jarvis:navigate' && message.url.startsWith('/') && !message.url.startsWith('//')) {
      navigate(message.url);
      void client.invalidateQueries({ queryKey: keys.alerts });
    }
  }), [client]);
}

const SECTION_NAME: Record<string, string> = {
  w: 'la conversación', runs: 'Trabajo', terminal: 'la terminal', health: 'Salud', alerts: 'Alertas', 'machine-room': 'la Sala', whatsapp: 'WhatsApp', quick: 'el modo efímero',
};

function Shell(): JSX.Element {
  const route = useRoute();
  const phone = useMedia(PHONE);
  const wide = useMedia(WIDE);
  const sidebar = useSidebar(wide);
  const runs = useRuns();
  const main = useRef<HTMLElement>(null);
  useWorkerMessages();

  const [section = '', id, item] = route.segments;
  const inChat = section === 'w' && Boolean(id);
  // Lo que ocupa la pantalla entera del teléfono: allí la barra de abajo estorba más que ayuda.
  const inRoom = section === 'machine-room' && Boolean(id);
  const inThread = section === 'whatsapp' && Boolean(item);
  const inQuick = section === 'quick';
  const inTty = section === 'terminal' && route.query.has('open');
  const known = section in SECTION_NAME && (section !== 'w' || Boolean(id));

  /*
   * Al cambiar de pantalla, quien navega con teclado o lector sigue donde está lo nuevo y no en un
   * botón que ya no existe. Si la pantalla puso el foco en algo suyo, se respeta.
   */
  const first = useRef(true);
  useLayoutEffect(() => {
    if (first.current) { first.current = false; return; }
    if (document.activeElement === document.body || !document.activeElement) main.current?.focus({ preventScroll: true });
  }, [route.path]);

  const screen: ReactNode = (() => {
    if (inChat) return <WorkspaceScreen workspaceId={id!} />;
    if (inQuick) return <QuickScreen />;
    if (section === 'runs') return <RunCenterScreen runId={id ?? null} />;
    if (section === 'terminal') return <TerminalScreen query={route.query} />;
    if (section === 'health') return <HealthScreen />;
    if (section === 'alerts') return <AlertsScreen focusId={id ?? null} />;
    if (section === 'machine-room') return <MachineRoomScreen />;
    if (section === 'whatsapp') return <WhatsappScreen accountId={id ?? null} chatId={item ?? null} />;
    // `/sessions` y cualquier enlace viejo caen en la portada, nunca en una pantalla en blanco.
    // Con la lista recogida, Sesiones es la lista entera: tiene que seguir a un clic.
    return wide && !sidebar.tucked ? <HomeScreen /> : <SessionsScreen />;
  })();
  const panes = wide && !sidebar.tucked && (inChat || !known);
  const live = (runs.data?.runs ?? []).some((run) => isRunLive(run.status));

  /*
   * La última red, por pantalla: sin ella, cualquier excepción al pintar deja la ventana en blanco,
   * sin navegación y sin forma de irse a otro sitio. Va por sección y no en la raíz para que el
   * carril y los demás destinos sobrevivan: lo que falla es una pantalla, no la aplicación.
   */
  return (
    <div className={`shell ${panes ? 'with-pane' : ''} ${sidebar.tucked ? 'tucked' : ''} ${inChat || inQuick ? 'in-chat' : ''} ${inRoom ? 'in-room' : ''} ${inThread ? 'in-thread' : ''} ${inTty ? 'in-tty' : ''} ${live ? 'is-live' : ''}`}>
      <a className="skip-link" href="#contenido" onClick={(event) => {
        event.preventDefault();
        main.current?.focus();
        main.current?.scrollIntoView();
      }}>Saltar al contenido</a>
      {phone && (inChat || inQuick || inRoom || inThread || inTty) ? null : <Rail tucked={sidebar.tucked} onToggle={wide ? sidebar.toggle : null} />}
      {panes ? <Boundary what="la lista de sesiones"><SessionsPane activeId={inChat ? id! : null} /></Boundary> : null}
      <main id="contenido" tabIndex={-1} ref={main}>
        <Boundary what={known ? SECTION_NAME[section]! : 'Sesiones'} key={known ? section : 'home'}>
          <Suspense fallback={<div className="page"><Loading rows={4} label="Abriendo…" /></div>}>{screen}</Suspense>
        </Boundary>
      </main>
      <CommandPalette />
      <NewSessionDialog />
      <AiSearch />
      <Announcer />
    </div>
  );
}

export function App(): JSX.Element {
  const [me, setMe] = useState<Me | null>(null);
  const [checked, setChecked] = useState(false);
  /** Entrar de verdad aunque esta red deje pasar sin contraseña: lo pide lo que no se enseña a cualquiera. */
  const [entering, setEntering] = useState(false);

  const refresh = useCallback(() => {
    get<Me>('/auth/me')
      .then((value) => setMe(value))
      .catch(() => setMe(null))
      .finally(() => setChecked(true));
  }, []);

  useEffect(refresh, [refresh]);
  // Sin nadie dentro no queda nada de la charla efímera: la pestaña puede cambiar de manos.
  useEffect(() => { if (checked && !me) clearQuick(); }, [checked, me]);
  // Salir borra también lo que se había leído: la siguiente persona empieza de cero.
  useEffect(() => {
    const onLogout = (): void => { void post('/auth/logout').catch(() => undefined).finally(() => { queryClient.clear(); setMe(null); }); };
    window.addEventListener('jarvis:logout', onLogout);
    return () => window.removeEventListener('jarvis:logout', onLogout);
  }, []);

  useEffect(() => {
    const onLogin = (): void => setEntering(true);
    window.addEventListener('jarvis:login', onLogin);
    return () => window.removeEventListener('jarvis:login', onLogin);
  }, []);

  // Cualquier 401 en cualquier consulta devuelve a la pantalla de entrada: no tiene sentido
  // seguir pintando datos de una sesión que ya no existe.
  useEffect(() => queryClient.getQueryCache().subscribe((event) => {
    if (event.query.state.error instanceof UnauthenticatedError) setMe(null);
  }), []);

  if (!checked) return <div className="boot" role="status"><Brand size={52} /><span className="visually-hidden">Comprobando la sesión…</span></div>;
  /*
   * `/enroll` va ANTES de la comprobación de sesión, y tiene que ser así: quien
   * llega con un código de enrolamiento todavía no puede entrar —esa es la
   * situación—, así que mandarlo al login lo dejaba sin ningún sitio donde
   * escribirlo. Lo que protege esta ruta es el código, que caduca a los 15
   * minutos y muere en su primer uso correcto.
   */
  if (window.location.pathname.replace(/\/+$/, '') === '/enroll') return <EnrollScreen />;
  if (!me || entering) return <LoginScreen {...(me ? { onBack: () => setEntering(false) } : {})} onAuthenticated={() => { setEntering(false); void queryClient.resetQueries({ queryKey: ['whatsapp'] }); refresh(); }} />;

  return (
    <QueryClientProvider client={queryClient}>
      <MeContext.Provider value={me}><Shell /></MeContext.Provider>
    </QueryClientProvider>
  );
}
