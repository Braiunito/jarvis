/**
 * Ir a cualquier sitio escribiendo lo que se recuerda: el nombre de una sesión, una máquina, «sala».
 *
 * Con Ctrl+K, o con la lupa. Busca en lo que ya está abierto y, además, en el índice entero de
 * sesiones: retomar trabajo no debería exigir saber si esa sesión ya se abrió alguna vez.
 */
import type { JSX, KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useHosts, useOpenWorkspace, useSessions, useWorkspaces } from '../api/queries.js';
import { navigate } from '../router.js';
import { terminalHref } from '../api/links.js';
import { openAiSearch } from './ai/open-search.js';
import { openNewSession } from './new-session.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, PROVIDER_ICON, type LucideIcon } from './icons.jsx';
import { rank, type Candidate } from './palette-rank.js';
import { sessionText } from './session-text.js';
import { Sheet } from './sheet.jsx';

const EVENT = 'jarvis:palette';

/** Abrir la paleta desde cualquier parte, sin pasar el estado por media aplicación. */
export const openCommandPalette = (): void => { window.dispatchEvent(new Event(EVENT)); };

const PLACES: Array<{ label: string; words: string; to: string; icon: LucideIcon }> = [
  { label: 'Sesiones', words: 'inicio portada buscar', to: '/', icon: NAV_ICON.sessions },
  { label: 'Trabajo', words: 'runs trabajos en curso historial', to: '/runs', icon: NAV_ICON.runs },
  { label: 'Sala de máquinas', words: 'room agentes chat', to: '/machine-room', icon: NAV_ICON.room },
  { label: 'Pregunta efímera', words: 'efimero rapida casual incognito sin registro duda chat', to: '/quick', icon: NAV_ICON.quick },
  { label: 'Terminal', words: 'consola tmux ssh', to: '/terminal', icon: NAV_ICON.terminal },
  { label: 'WhatsApp', words: 'chats mensajes conversaciones telefono', to: '/whatsapp', icon: NAV_ICON.whatsapp },
  { label: 'Alertas', words: 'avisos notificaciones campana', to: '/alerts', icon: NAV_ICON.alerts },
  { label: 'Salud', words: 'estado diagnostico maquinas escudo', to: '/health', icon: NAV_ICON.health },
];

interface Entry extends Candidate { group: string; icon: LucideIcon; hint?: string; go: () => void }

export function CommandPalette(): JSX.Element {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); setOpen((previous) => !previous); }
    };
    // Hay navegadores que se quedan Ctrl+K para su propia barra: un atajo que a veces no llega no
    // puede ser la única puerta, y por eso además hay un botón.
    const onRequest = (): void => setOpen(true);
    window.addEventListener('keydown', onKey);
    window.addEventListener(EVENT, onRequest);
    return () => { window.removeEventListener('keydown', onKey); window.removeEventListener(EVENT, onRequest); };
  }, []);

  return (
    <Sheet open={open} onClose={() => setOpen(false)} title="Ir a" className="palette">
      <Finder onDone={() => setOpen(false)} />
    </Sheet>
  );
}

/** Se monta con la hoja: abrirla otra vez empieza en blanco. */
function Finder({ onDone }: { onDone: () => void }): JSX.Element {
  const [query, setQuery] = useState('');
  /** La fila a la que se llegó con las flechas o el ratón. Sin elegir, manda la primera. */
  const [picked, setPicked] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const id = useId();
  const asked = query.trim();
  const workspaces = useWorkspaces();
  const hosts = useHosts();
  const openWorkspace = useOpenWorkspace();
  // Buscar en el índice sólo cuando hay algo escrito: cada pulsación no puede costar una consulta.
  const sessions = useSessions(asked.length >= 3 ? { q: asked } : {});
  const open = openWorkspace.mutate;

  const entries = useMemo((): Entry[] => {
    const go = (to: string) => (): void => { onDone(); navigate(to); };
    const known = workspaces.data?.workspaces ?? [];
    const opened = new Set(known.map((workspace) => `${workspace.ref.host}|${workspace.ref.provider}|${workspace.ref.sessionId}`));
    const found = asked.length >= 3 ? (sessions.data?.sessions ?? [])
      .filter((session) => !session.empty && !opened.has(`${session.ref.host}|${session.ref.provider}|${session.ref.sessionId}`)).slice(0, 8) : [];
    return [
      ...known.map((workspace): Entry => ({
        key: workspace.id, group: 'Seguir con', icon: PROVIDER_ICON[workspace.ref.provider] ?? NAV_ICON.sessions, hint: workspace.ref.host,
        label: sessionText(workspace.title) ?? 'Sin nombre todavía', words: `${workspace.ref.host} ${workspace.cwd ?? ''} ${workspace.ref.sessionId}`, go: go(`/w/${workspace.id}`),
      })),
      // El índice ya las encontró por lo que se habló en ellas: aquí no se vuelve a juzgar.
      ...found.map((session): Entry => ({
        key: `${session.ref.host}:${session.ref.sessionId}`, group: 'En las máquinas', icon: PROVIDER_ICON[session.ref.provider] ?? NAV_ICON.sessions, hint: session.ref.host, matched: true,
        label: sessionText(session.workspaceTitle) ?? sessionText(session.title) ?? sessionText(session.preview) ?? 'Sin nombre todavía', words: session.cwd ?? '',
        go: () => open({ ref: session.ref, cwd: session.cwd, title: sessionText(session.title) }, { onSuccess: (result) => go(`/w/${result.workspace.id}`)() }),
      })),
      { key: 'new', group: 'Hacer', icon: ACTION_ICON.new, label: 'Empezar una sesión', words: 'nueva crear de cero', go: () => { onDone(); openNewSession(); } },
      ...(hosts.data?.hosts ?? []).filter((host) => host.tmux).map((host): Entry => ({
        key: `tty:${host.host}`, group: 'Hacer', icon: NAV_ICON.terminal, label: `Terminal en ${host.host}`, words: host.providers.join(' '), hint: host.providers.join(', ') || 'sin agentes',
        go: go(terminalHref({ host: host.host })),
      })),
      ...PLACES.map((place): Entry => ({ key: place.to, group: 'Pantallas', icon: place.icon, label: place.label, words: place.words, go: go(place.to) })),
    ];
  }, [asked.length, hosts.data, onDone, open, sessions.data, workspaces.data]);

  // Sin escribir nada: lo último que se abrió y las pantallas. Escribiendo: lo que más se parece, primero.
  const groups = useMemo(() => {
    const shown = asked ? rank(entries, asked).slice(0, 30) : entries.filter((entry, index) => entry.group !== 'Seguir con' || index < 6);
    const byGroup = new Map<string, Entry[]>();
    for (const entry of shown) byGroup.set(entry.group, [...(byGroup.get(entry.group) ?? []), entry]);
    // Siempre la última: es para cuando nada de lo de arriba era.
    if (asked.length >= 3) byGroup.set('Si no aparece', [{ key: 'ai', group: 'Si no aparece', icon: ACTION_ICON.aiSearch, label: `Buscar «${asked}» con IA`, words: '', go: () => { onDone(); openAiSearch('sessions', asked); } }]);
    return [...byGroup];
  }, [asked, entries, onDone]);
  const flat = groups.flatMap(([, rows]) => rows);
  const active = flat.find((entry) => entry.key === picked) ?? flat[0];

  const move = (event: ReactKeyboardEvent): void => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter') { event.preventDefault(); active?.go(); return; }
    const at = active ? flat.indexOf(active) : -1;
    const to = { ArrowDown: (at + 1) % flat.length, ArrowUp: (at - 1 + flat.length) % flat.length }[event.key];
    if (to === undefined || !flat.length) return;
    event.preventDefault();
    setPicked(flat[to]!.key);
    list.current?.querySelector(`[data-key="${CSS.escape(flat[to]!.key)}"]`)?.scrollIntoView({ block: 'nearest' });
  };

  return <>
    <div className="search-row">
      <Glyph icon={ACTION_ICON.search} size={17} className="search-glyph" />
      <input className="input" data-autofocus="" value={query} placeholder="Ir a una sesión, una terminal…" enterKeyHint="go" autoComplete="off" autoCorrect="off" spellCheck={false}
        role="combobox" aria-label="Ir a" aria-expanded="true" aria-autocomplete="list" aria-controls={`${id}-list`} aria-activedescendant={active ? `${id}-${active.key}` : undefined}
        onChange={(event) => { setQuery(event.target.value); setPicked(null); }} onKeyDown={move} />
    </div>
    <div ref={list} id={`${id}-list`} className="palette-list" role="listbox" aria-label="Sitios">
      {groups.map(([name, rows]) => (
        <div key={name} role="group" aria-labelledby={`${id}-${name}`}>
          <p className="palette-group" id={`${id}-${name}`}>{name}</p>
          {rows.map((entry) => (
            <div key={entry.key} id={`${id}-${entry.key}`} data-key={entry.key} className="option" role="option" aria-selected={entry === active}
              onPointerMove={() => { if (entry !== active) setPicked(entry.key); }} onClick={entry.go}>
              <Glyph icon={entry.icon} size={17} /><span className="grow truncate">{entry.label}</span>{entry.hint ? <span className="row-meta nowrap">{entry.hint}</span> : null}
            </div>
          ))}
        </div>
      ))}
    </div>
    {flat.length === 0 ? <p className="palette-empty" role="status">{asked.length < 3 ? 'Sigue escribiendo para buscar en todas las sesiones.' : sessions.isFetching ? 'Buscando…' : 'Nada con ese nombre.'}</p> : null}
    {openWorkspace.error ? <p className="notice danger" role="alert">No se pudo abrir: {openWorkspace.error.message}</p> : null}
  </>;
}
