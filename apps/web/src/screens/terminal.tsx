/**
 * Terminal: las consolas abiertas en las máquinas y la que se está mirando.
 *
 * No es un chat, es un TTY sobre la tmux del otro lado: salir de aquí no mata nada y volver no crea
 * una segunda. La que está abierta va en la URL (`open`), así que recargar vuelve a la misma y
 * «atrás» sale de ella.
 */
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { Provider, TerminalSession } from '@jarvis/contracts';
import { terminalHref } from '../api/links.js';
import { useDestroyTerminal, useHosts, useOpenTerminal, useRuns, useSessions, useTerminals } from '../api/queries.js';
import { goBack, navigate } from '../router.js';
import { announce } from '../ui/announce.jsx';
import { Empty, ErrorNote, Link, Loading, relativeTime } from '../ui/bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, PROVIDER_ICON } from '../ui/icons.jsx';
import { openNewSession } from '../ui/new-session.jsx';
import { askConfirm } from '../ui/sheet.jsx';
import { LiveTerminal } from '../ui/terminal/live.jsx';
import { nameTerminal, sortTerminals } from '../ui/terminal/names.js';
import { TopBar } from '../ui/top-bar.jsx';

/** Cerrar una terminal mata lo que corre dentro: se pregunta siempre, y diciendo cuál. */
function useKill(): { kill: (target: { host: string; name: string; title: string }) => Promise<boolean>; pending: boolean; error: unknown } {
  const destroy = useDestroyTerminal();
  return {
    pending: destroy.isPending,
    error: destroy.error,
    kill: async ({ host, name, title }) => {
      const sure = await askConfirm({
        title: '¿Cerrar esta terminal?', confirm: 'Cerrar la terminal', cancel: 'Dejarla abierta', danger: true,
        body: <p>«{title}», en {host}. No se puede deshacer: lo que esté corriendo dentro se para. Si sólo quieres irte, sal de la pantalla y seguirá viva.</p>,
      });
      if (!sure) return false;
      try { await destroy.mutateAsync({ host, name }); } catch { return false; }
      announce(`Terminal cerrada en ${host}.`);
      return true;
    },
  };
}

export function TerminalScreen({ query }: { query: URLSearchParams }): JSX.Element {
  const host = query.get('host');
  const name = query.get('open');
  const from = query.get('from');
  const sessions = useSessions({});
  const runs = useRuns();
  const { kill, pending, error } = useKill();

  if (host && name) {
    const known = nameTerminal(name, host, sessions.data?.sessions ?? [], runs.data?.runs ?? []);
    return <>
      <LiveTerminal key={`${host}/${name}`} host={host} name={name} title={known.title} from={from} killing={pending} isRun={name.startsWith('jarvis-run-')}
        onKill={() => void kill({ host, name, title: known.title }).then((gone) => { if (gone) goBack(from ? `/w/${from}` : '/terminal'); })} />
      {error ? <div className="tty-lost"><ErrorNote error={error} /></div> : null}
    </>;
  }
  if (host) return <Opening key={query.toString()} host={host} provider={(query.get('provider') as Provider | null) ?? 'claude'} sessionId={query.get('sessionId')} from={from} />;
  return <TerminalList />;
}

/** Quien llega con la máquina elegida ya decidió: se abre sin volver a preguntar, y una sola vez. */
function Opening({ host, provider, sessionId, from }: { host: string; provider: Provider; sessionId: string | null; from: string | null }): JSX.Element {
  const open = useOpenTerminal();
  const asked = useRef(false);
  const start = (): void => {
    // La carpeta la resuelve el core desde el workspace: sin ella el agente no encuentra la conversación.
    open.mutateAsync({ host, provider, sessionId, workspaceId: from, permissionProfile: 'safe' })
      .then((opened) => navigate(terminalHref({ host: opened.host, open: opened.name, from }), { replace: true }), () => undefined);
  };
  useEffect(() => { if (!asked.current) { asked.current = true; start(); } }, []);
  return <>
    <TopBar title="Terminal" back={from ? { to: `/w/${from}`, label: 'Volver a la conversación' } : { to: '/terminal', label: 'Volver a Terminal' }} />
    <div className="page narrow">
      {open.error ? <ErrorNote error={open.error} onRetry={start} action={<Link to="/terminal" className="btn small">Ver las que hay abiertas</Link>} />
        : <Empty icon={NAV_ICON.terminal} title={`Abriendo ${provider} en ${host}…`} hint={sessionId ? 'Se retoma la misma conversación, dentro de la máquina.' : 'Sigue abierta en la máquina aunque cierres Jarvis.'} />}
    </div>
  </>;
}

function TerminalList(): JSX.Element {
  const hosts = useHosts();
  const fleet = hosts.data?.hosts ?? [];
  const another = <button type="button" className="btn small primary" onClick={() => openNewSession({ mode: 'terminal' })}><Glyph icon={ACTION_ICON.new} size={16} />Abrir otra</button>;
  return <>
    <TopBar title="Terminal" actions={another} />
    <div className="page narrow">
      <p className="muted terminal-intro">Consolas del agente dentro de cada máquina. Salir no las cierra.</p>
      {hosts.isLoading ? <Loading rows={3} label="Buscando terminales…" /> : null}
      <ErrorNote error={hosts.error} onRetry={() => void hosts.refetch()} />
      {fleet.map((host) => <HostTerminals key={host.host} host={host.host} />)}
    </div>
  </>;
}

function HostTerminals({ host }: { host: string }): JSX.Element {
  const terminals = useTerminals(host);
  const sessions = useSessions({});
  const runs = useRuns();
  const { kill, pending, error } = useKill();
  const [busy, setBusy] = useState<string | null>(null);
  const rows = sortTerminals(terminals.data?.sessions.filter((session) => session.host === host) ?? []);

  const remove = async (session: TerminalSession, title: string): Promise<void> => {
    setBusy(session.name);
    await kill({ host, name: session.name, title });
    setBusy(null);
  };
  return (
    <section className="block host-terminals" aria-label={`Terminales en ${host}`}>
      <h2 className="band">{host}{!terminals.isLoading && !terminals.error && rows.length === 0 ? <span className="faint">, ninguna abierta</span> : null}</h2>
      {terminals.isLoading ? <Loading rows={1} label={`Mirando ${host}…`} /> : null}
      <ErrorNote error={terminals.error ?? error} onRetry={() => void terminals.refetch()} />
      <ul className="lines">
        {rows.map((session) => {
          const known = nameTerminal(session.name, host, sessions.data?.sessions ?? [], runs.data?.runs ?? []);
          return (
            <li key={session.name} className="terminal-row">
              <Link to={terminalHref({ host, open: session.name })} className="line list-open">
                <Glyph icon={known.provider ? PROVIDER_ICON[known.provider] ?? NAV_ICON.terminal : NAV_ICON.terminal} size={19} />
                <span className="line-text"><strong className="truncate">{known.title}</strong>
                  <small className="truncate">{known.detail}, abierta {relativeTime(session.createdAt)}{session.attached ? ', en uso' : ''}</small></span>
              </Link>
              {session.kind === 'run' ? null : (
                <button type="button" className="icon-btn" aria-label={`Cerrar la terminal «${known.title}»`} title="Cerrarla en la máquina" disabled={pending && busy === session.name} onClick={() => void remove(session, known.title)}><Glyph icon={ACTION_ICON.reject} size={18} /></button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
