/**
 * Buscar describiendo: «aquello del login que hicimos en la app del gimnasio».
 *
 * La lupa de siempre encuentra palabras; ésta entiende de qué se habla y dice por qué ha elegido cada
 * una. Lo último que se buscó se queda puesto: se abre un resultado, no era, y al volver sigue ahí.
 */
import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import type { AiMatch } from '@jarvis/contracts';
import { useAi, useAiTask } from '../../api/ai.js';
import { navigate } from '../../router.js';
import { folderName, placeOf, shortWhen, useOpenSession } from '../../screens/explorer.jsx';
import { ErrorNote } from '../bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON, PROVIDER_ICON } from '../icons.jsx';
import { AI_NAME, runTitle } from '../labels.js';
import { Segmented } from '../primitives.jsx';
import { sessionText } from '../session-text.js';
import { Sheet } from '../sheet.jsx';
import { isSubmitKey } from '../submit-key.js';
import { EngineChoice } from './engine-choice.jsx';
import { AI_SEARCH_EVENT, type AiSearchRequested } from './open-search.js';

type Scope = AiSearchRequested['scope'];

export function AiSearch(): JSX.Element {
  const [open, setOpen] = useState(false);
  const [scope, setScope] = useState<Scope>('sessions');
  const [query, setQuery] = useState('');
  const task = useAiTask(`search:${scope}`);
  const ai = useAi(open);
  const session = useOpenSession(() => setOpen(false));

  useEffect(() => {
    const onOpen = (event: Event): void => {
      const wanted = (event as CustomEvent<AiSearchRequested>).detail;
      setScope(wanted.scope);
      if (wanted.query.trim()) setQuery(wanted.query.trim());
      setOpen(true);
    };
    window.addEventListener(AI_SEARCH_EVENT, onOpen);
    return () => window.removeEventListener(AI_SEARCH_EVENT, onOpen);
  }, []);

  const ask = (): void => {
    const text = query.trim();
    if (text && !task.running) task.start('search', { engine: ai.data?.settings.engine ?? 'auto', query: text, scope }, text);
  };
  const go = (match: AiMatch): void => {
    if (match.session) session.go(match.session);
    else if (match.run) { setOpen(false); navigate(`/runs/${match.run.id}`); }
  };
  const matches = task.running ? null : task.job?.matches ?? null;

  return (
    <Sheet open={open} onClose={() => setOpen(false)} title="Buscar con IA" className="ai-search"
      footer={<button type="button" className="btn primary" disabled={!query.trim() || task.running} onClick={ask}><Glyph icon={ACTION_ICON.aiSearch} />{task.running ? 'Buscando…' : 'Buscar'}</button>}>
      <Segmented label="Dónde" value={scope} onChange={setScope} options={[{ value: 'sessions', label: 'En sesiones', icon: NAV_ICON.sessions }, { value: 'runs', label: 'En trabajos', icon: NAV_ICON.runs }]} />
      <textarea className="textarea" rows={2} aria-label="Qué estás buscando" maxLength={1000} value={query} data-autofocus
        placeholder="Cuéntalo como lo recuerdes: «lo del login que falló la semana pasada en la app del gimnasio»"
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => { if (isSubmitKey(event)) { event.preventDefault(); ask(); } }} />
      {task.running ? <p className="ai-waiting" role="status"><Glyph icon={ACTION_ICON.aiSearch} size={17} />Leyendo la lista{task.job?.engine ? ` con ${AI_NAME[task.job.engine]}` : ''}…</p> : null}
      {task.error ? <p className="notice danger" role="alert">{task.error}</p> : null}
      <ErrorNote error={session.error} />
      {matches ? (
        <section aria-label="Resultados">
          <p className="ai-asked" role="status">{matches.length ? `${matches.length} ${matches.length === 1 ? 'encaja' : 'encajan'} con «${task.asked}»` : `Nada encaja con «${task.asked}». Prueba con otro detalle: la carpeta, la máquina o cuándo fue.`}</p>
          <div className="options">
            {matches.map((match) => <Found key={match.run?.id ?? `${match.session!.ref.host}:${match.session!.ref.sessionId}`} match={match} disabled={session.pending} onOpen={() => go(match)} />)}
          </div>
        </section>
      ) : null}
      {matches || task.running ? null : <EngineChoice />}
    </Sheet>
  );
}

function Found({ match: { session, run, why }, disabled, onOpen }: { match: AiMatch; disabled: boolean; onOpen: () => void }): JSX.Element {
  const title = run ? runTitle(run, 110) : sessionText(session!.workspaceTitle) ?? sessionText(session!.title) ?? sessionText(session!.preview) ?? 'Sin nombre todavía';
  const where = run ? placeOf(run) : `${folderName(session!.cwd)} en ${session!.ref.host}`;
  return (
    <button type="button" className="option ai-found" disabled={disabled} onClick={onOpen}>
      <Glyph icon={PROVIDER_ICON[run?.provider ?? session!.ref.provider] ?? NAV_ICON.sessions} size={17} />
      <span className="option-text"><strong>{title}</strong>{why ? <small>{why}</small> : null}<span className="row-meta">{where}, {shortWhen(run ? run.createdAt : session!.lastActivityAt ?? session!.startedAt)}</span></span>
    </button>
  );
}
