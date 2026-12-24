/**
 * El hilo: los turnos de una conversación, del más antiguo al que está pasando.
 *
 * La fecha se dice una vez por día y la hora va en cada mensaje. Lo anterior a lo cargado se pide al
 * llegar arriba, y lo que se estaba leyendo no se mueve de sitio al llegar lo nuevo.
 */
import type { JSX } from 'react';
import { Fragment, useLayoutEffect, useMemo, useRef } from 'react';
import type { Attachment, Run, TranscriptMessage, Workspace } from '@jarvis/contracts';
import { useAnnounceOnChange } from '../announce.jsx';
import { Empty, ErrorNote, Loading } from '../bits.jsx';
import { Boundary } from '../boundary.jsx';
import { ACTION_ICON } from '../icons.jsx';
import { isRunLive, RUN_STATUS } from '../labels.js';
import { buildTurns, type Turn } from '../turns.js';
import type { Sending } from './dock.jsx';
import { Mine, TurnView } from './turn.jsx';
import { useFork } from './use-fork.js';

const dayOf = (iso: string | null): string | null => {
  const date = iso ? new Date(iso) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  const start = (value: Date): number => new Date(value).setHours(0, 0, 0, 0);
  const days = Math.round((start(new Date()) - start(date)) / 86_400_000);
  if (days === 0) return 'Hoy';
  if (days === 1) return 'Ayer';
  const sameYear = date.getFullYear() === new Date().getFullYear();
  const text = date.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }) });
  return text.charAt(0).toUpperCase() + text.slice(1);
};

const blockingFor = (turn: Turn, runs: Run[]): Run | undefined => (turn.kind !== 'run' || turn.run.status !== 'queued' ? undefined
  : runs.find((other) => other.id !== turn.run.id && other.status !== 'queued' && isRunLive(other.status) && other.createdAt <= turn.run.createdAt));

const olderQueued = (turn: Turn, runs: Run[]): boolean => turn.kind === 'run' && turn.run.status === 'queued'
  && runs.some((other) => other.id !== turn.run.id && other.status === 'queued' && !other.steeringIntoRunId && other.createdAt < turn.run.createdAt);

const NONE: Turn[] = [];

export function Thread({ workspace, runs, attachments, messages, loading, error, truncated, onMore, loadingMore, onRetry, sending }: {
  workspace: Workspace;
  runs: Run[];
  attachments: Attachment[];
  messages: TranscriptMessage[];
  loading: boolean;
  error: unknown;
  truncated: boolean;
  /** Pedir más historia. Sin esto, lo anterior no se puede traer. */
  onMore?: (() => void) | undefined;
  loadingMore: boolean;
  /** Un mensaje que ya salió de la caja y el servidor aún no ha confirmado. */
  sending: Sending | null;
  onRetry: () => void;
}): JSX.Element {
  const turns = useMemo(() => buildTurns(messages, runs), [messages, runs]);
  const { forking, error: forkError, link, fork } = useFork(workspace, turns, runs, truncated);

  /*
   * Un mensaje entregado a mitad de turno se enseña dentro del turno que lo recibió: como turno
   * aparte aparecía dos veces, y el estado «Trabajando» quedaba en el que no era.
   */
  const { shown, steered } = useMemo(() => {
    const inside = new Map<string, Turn[]>();
    const present = new Set(turns.flatMap((turn) => (turn.kind === 'run' ? [turn.run.id] : [])));
    const rest = turns.filter((turn) => {
      const target = turn.kind === 'run' ? turn.run.steeredIntoRunId : null;
      if (!target || !present.has(target)) return true;
      inside.set(target, [...(inside.get(target) ?? []), turn]);
      return false;
    });
    return { shown: rest, steered: inside };
  }, [turns]);

  const active = runs.find((run) => isRunLive(run.status));
  useAnnounceOnChange(
    active ? `${active.id}:${active.status}` : null,
    (value) => (value && active ? `El trabajo está ${RUN_STATUS[active.status].name.toLowerCase()}.` : null),
  );

  // Lo que llega por arriba empuja lo que se leía; se compensa para que siga donde estaba. Los
  // navegadores que ya anclan el desplazamiento no se mueven y aquí la diferencia sale cero.
  const box = useRef<HTMLElement>(null);
  const before = useRef<{ key: string; top: number } | null>(null);
  const firstKey = shown[0]?.key;
  const more = (): void => {
    const first = box.current?.querySelector<HTMLElement>('.turn');
    before.current = first ? { key: first.id, top: first.getBoundingClientRect().top } : null;
    onMore?.();
  };
  useLayoutEffect(() => {
    const mark = before.current;
    if (!mark) return;
    const element = document.getElementById(mark.key);
    if (!element) { before.current = null; return; }
    const moved = element.getBoundingClientRect().top - mark.top;
    if (box.current?.querySelector('.turn')?.id === mark.key) return;
    before.current = null;
    if (Math.abs(moved) > 1) window.scrollBy({ top: moved, behavior: 'instant' });
  }, [firstKey]);

  if (loading && turns.length === 0) return <Loading rows={4} shape="text" label="Cargando la conversación…" />;

  let day: string | null = null;
  return (
    <section className="thread" aria-label="Conversación" ref={box}>
      {error ? <ErrorNote error={error} onRetry={onRetry} /> : null}
      {truncated ? (
        <button type="button" className="thread-more" onClick={more} disabled={!onMore || loadingMore}>
          {loadingMore ? 'Trayendo lo anterior…' : onMore ? 'Ver lo anterior' : 'Lo anterior está en la terminal'}
        </button>
      ) : null}
      {shown.map((turn, index) => {
        const when = dayOf(turn.at);
        const heading = when && when !== day ? when : null;
        if (when) day = when;
        return (
          <Fragment key={turn.key}>
            {heading ? <p className="day"><span>{heading}</span></p> : null}
            <Boundary what="este turno">
              <TurnView turn={turn} attachments={attachments} current={index === shown.length - 1}
                steered={turn.kind === 'run' ? steered.get(turn.run.id) ?? NONE : NONE}
                blocking={blockingFor(turn, runs)} older={olderQueued(turn, runs)} forking={forking} onFork={fork} />
            </Boundary>
          </Fragment>
        );
      })}
      {sending ? <article className="turn current"><Mine parts={sending.text.trim() ? [{ kind: 'text', text: sending.text.trim() }] : []} files={sending.files} at={null} note="Enviando…" /></article> : null}
      {!loading && !error && !sending && turns.length === 0 ? (
        <Empty tight icon={ACTION_ICON.message}
          title={workspace.sessionLaunched === false ? 'Sesión sin estrenar' : 'Todavía no hay mensajes'}
          hint={`Escribe abajo lo que quieres que haga ${workspace.ref.provider} en ${workspace.ref.host}.`} />
      ) : null}
      {forkError ? <p className="notice danger" role="alert"><span>{forkError} {link ? <a href={link} target="_blank" rel="noopener noreferrer">Abrir la conversación creada</a> : null}</span></p> : null}
    </section>
  );
}
