/**
 * Un turno: lo que pediste, lo que hizo y lo que contestó.
 *
 * De arriba abajo: tu mensaje, en morado y a la derecha; la cinta con lo que hizo el agente, que se
 * abre para verlo paso a paso; y su respuesta, a todo el ancho y sin burbuja, porque es lo que se
 * viene a leer. Un turno en marcha enseña su recorrido abierto y sigue abierto al terminar si se
 * estaba mirando: que se cierre solo delante de quien lee es perder el sitio.
 */
import type { JSX, ReactNode } from 'react';
import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { Attachment, Run, TranscriptMessage } from '@jarvis/contracts';
import type { HumanPart } from '@jarvis/contracts/human-text';
import { useAcknowledgeRun, useRetryRun } from '../../api/queries.js';
import { useRunActivity } from '../../api/run-activity.js';
import { clock } from '../activity.js';
import { CopyButton, ErrorNote, Link, Loading } from '../bits.jsx';
import { ACTION_ICON, Glyph, NAV_ICON } from '../icons.jsx';
import { engineLabel, isRunLive, RUN_STATUS, runEffort, runModel } from '../labels.js';
import { Markdown } from '../markdown.jsx';
import { describeActivity, Ribbon, RibbonLegend } from '../ribbon.jsx';
import { RESULT_SUMMARY_MAX, type PromptAttachment, type RoomNote, type Turn } from '../turns.js';
import { useNear } from '../use-near.js';
import { useNow } from '../use-now.js';
import { Flow, ForkButton } from './flow.jsx';
import { QueueNotice } from './queue-notice.jsx';

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
};

const hour = (iso: string | null): string | null => {
  const date = iso ? new Date(iso) : null;
  return date && !Number.isNaN(date.getTime()) ? date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' }) : null;
};

export interface TurnProps {
  turn: Turn;
  attachments: Attachment[];
  /** El último de la conversación. */
  current: boolean;
  /** Mensajes que entraron en este turno mientras corría. */
  steered: Turn[];
  blocking?: Run | undefined;
  /** Hay otro mensaje en cola delante de éste. */
  older: boolean;
  forking: boolean;
  onFork: (turn: Turn, point: 'user' | 'answer', answers?: string[]) => void;
}

/** El trabajo guarda el principio de su respuesta; la entera suele estar en la transcripción. */
function answerOf(turn: Turn, steered: Turn[]): { text: string | null; cut: boolean } {
  const summary = turn.answer?.trim() || null;
  const messages = [...(turn.messages ?? []), ...steered.flatMap((other) => other.messages ?? [])];
  const written = [...messages].reverse().find((message) => message.role === 'assistant' && message.kind === 'text'
    && message.text.trim() && (!summary || message.text.trim().startsWith(summary)))?.text ?? null;
  return { text: written ?? summary, cut: turn.kind === 'run' && !written && (summary?.length ?? 0) >= RESULT_SUMMARY_MAX };
}

export const TurnView = memo(function TurnView({ turn, attachments, current, steered, blocking, older, forking, onFork }: TurnProps): JSX.Element {
  const box = useRef<HTMLElement>(null);
  const near = useNear(box, '600px');
  const run = turn.kind === 'run' ? turn.run : null;
  const files = useMemo(() => {
    const own: PromptAttachment[] = [...turn.attachments];
    if (run) for (const file of attachments) {
      if (file.claimedRunId === run.id && !own.some((item) => item.name === file.displayName)) own.push({ name: file.displayName, mime: file.mimeType, size: file.sizeBytes });
    }
    return own;
  }, [attachments, run, turn.attachments]);

  return (
    <article ref={box} id={`turn-${turn.key}`} className={`turn ${current ? 'current' : 'past'}`}>
      {turn.room ? turn.room.map((note, index) => <RoomMessage key={index} note={note} />) : null}
      {turn.parts.length || files.length ? (
        <Mine parts={turn.parts} files={files} at={hour(turn.at)} long={!current}>
          {turn.prompt ? <CopyButton text={turn.prompt} label="Copiar mensaje" /> : null}
          {turn.prompt ? <ForkButton disabled={forking} onClick={() => onFork(turn, 'user')} /> : null}
        </Mine>
      ) : turn.room ? null : <p className="turn-gap">Sigue de lo anterior</p>}
      {run
        ? <RunBody turn={turn as Extract<Turn, { kind: 'run' }>} near={near} current={current} steered={steered} blocking={blocking} older={older} forking={forking} onFork={onFork} />
        : <TranscriptBody turn={turn as Extract<Turn, { kind: 'transcript' }>} current={current} forking={forking} onFork={onFork} />}
    </article>
  );
});

// ---- lo que escribió la persona ---------------------------------------------------

export function Mine({ parts, files = [], at, long = false, note, children }: {
  parts: HumanPart[];
  files?: PromptAttachment[];
  at: string | null;
  /** Un mensaje antiguo se puede contraer. El que se acaba de mandar, no: es el que manda. */
  long?: boolean;
  note?: string;
  children?: ReactNode;
}): JSX.Element {
  const [folded, setFolded] = useState(false);
  const foldable = long && parts.reduce((sum, part) => sum + part.text.length, 0) > 700;
  return (
    <div className="mine">
      <div className={`mine-bubble ${folded ? 'folded' : ''}`}>
        <span className="visually-hidden">Tú: </span>
        {files.length ? <ul className="mine-files">{files.map((file, index) => (
          <li key={`${file.name}-${index}`}><Glyph icon={file.mime.startsWith('image/') ? ACTION_ICON.image : ACTION_ICON.attach} size={15} /><span className="truncate">{file.name}</span>{file.size !== null ? <small>{formatBytes(file.size)}</small> : null}</li>
        ))}</ul> : null}
        {parts.map((part, index) => (part.kind === 'text' ? <p key={index}>{part.text}</p> : <Pasted key={index} text={part.text} />))}
      </div>
      <div className="mine-foot">
        {children}
        {foldable ? <button type="button" className="fold-btn" aria-expanded={!folded} onClick={() => setFolded(!folded)}>{folded ? 'Expandir mensaje' : 'Contraer mensaje'}</button> : null}
        {note ? <span>{note}</span> : null}
        {at ? <time>{at}</time> : null}
      </div>
    </div>
  );
}

/** Lo pegado de otro sitio: es de la persona, pero se lee aparte y sólo si hace falta. */
function Pasted({ text }: { text: string }): JSX.Element {
  const lines = text.split('\n').length;
  if (lines <= 3 && text.length < 240) return <blockquote className="paste-short">{text}</blockquote>;
  return <details className="paste"><summary>Texto pegado, {lines === 1 ? `${text.length} caracteres` : `${lines} líneas`}</summary><pre>{text}</pre></details>;
}

function RoomMessage({ note }: { note: RoomNote }): JSX.Element {
  return (
    <div className="from-room">
      <p className="from-room-who"><Glyph icon={NAV_ICON.room} size={14} /><strong>{note.from}</strong> desde la sala{note.direct ? ', a esta sesión' : ''}{note.important ? ', importante' : ''}</p>
      <Markdown source={note.text} />
    </div>
  );
}

// ---- lo que hizo el agente -----------------------------------------------------------

function RunBody({ turn, near, current, steered, blocking, older, forking, onFork }: {
  turn: Extract<Turn, { kind: 'run' }>; near: boolean;
} & Pick<TurnProps, 'current' | 'steered' | 'blocking' | 'older' | 'forking' | 'onFork'>): JSX.Element {
  const { run } = turn;
  const live = isRunLive(run.status);
  // Lo que se vio pasar se queda abierto al acabar; lo que ya estaba hecho llega cerrado.
  const [watched, setWatched] = useState(live);
  useEffect(() => { if (live) setWatched(true); }, [live]);
  const [manual, setManual] = useState<boolean | null>(null);
  const open = manual ?? watched;
  const answer = answerOf(turn, steered);
  const waiting = run.status === 'queued';
  const { activity, loading } = useRunActivity(run, { full: open || (answer.cut && near), enabled: near && !waiting });
  const now = useNow(live && !waiting);

  // Entregado dentro de otro turno que no está a la vista: se dice dónde fue a parar.
  if (run.steeredIntoRunId) {
    return <p className="turn-note">Entregado al trabajo que estaba en marcha. <Link to={`/runs/${run.steeredIntoRunId}`}>Ver ese trabajo</Link></p>;
  }
  if (waiting) return <QueueNotice run={run} {...(blocking ? { blocking } : {})} older={older} />;

  const started = Date.parse(run.startedAt ?? run.createdAt);
  const ms = live ? now - started : run.finishedAt ? Date.parse(run.finishedAt) - started : null;
  const lastSay = [...activity.items].reverse().find((item) => item.kind === 'say');
  const full = answer.cut && lastSay?.kind === 'say' ? lastSay.text : answer.text;
  const failed = run.status === 'failed' || run.status === 'timed_out';
  // En el recorrido ya sale lo que se mandó a mitad; cerrado, hay que enseñarlo igual.
  const showAnswer = !open && !live;

  return <>
    {steered.length && !open ? steered.map((other) => <Mine key={other.key} parts={other.parts} files={other.attachments} at={hour(other.at)} note="Enviado mientras trabajaba" />) : null}
    <button type="button" className="ribbon-row" aria-expanded={open} onClick={() => setManual(!open)}
      aria-label={`${open ? 'Ocultar' : 'Ver'} lo que hizo: ${loading ? 'cargando' : describeActivity(activity, ms)}`}>
      <Ribbon activity={activity} live={live} />
      <span className="ribbon-foot">
        {loading ? <span className="faint">{near ? 'Leyendo sus pasos…' : ''}</span> : activity.steps.length ? <RibbonLegend activity={activity} /> : <span className="faint">{live ? RUN_STATUS[run.status].name : 'Sin herramientas'}</span>}
        <span className="ribbon-time num">{ms === null ? '' : clock(ms)}</span>
        <Glyph icon={ACTION_ICON.scrollDown} size={16} className="chevron" />
      </span>
    </button>

    {open ? (
      loading && !activity.items.length
        ? live ? <p className="turn-note">En cuanto el agente diga algo aparece aquí.</p> : <Loading rows={3} shape="text" label="Cargando lo que hizo…" />
        : <Flow activity={activity} live={live} forking={forking} onFork={(answers) => onFork(turn, 'answer', answers)} />
    ) : null}
    {/* Un registro ya barrido no trae lo que se dijo: la respuesta guardada sigue siendo la respuesta. */}
    {showAnswer || (open && !live && !loading && !lastSay && full && !failed) ? (
      <Answer text={failed && full === run.errorMessage ? null : full} fold={!current} forking={forking} onFork={() => onFork(turn, 'answer')}
        meta={<TurnMeta run={run} />} cut={answer.cut && full === answer.text && !loading && near} empty={failed ? null : run.status === 'cancelled' ? null : 'Terminó sin contestar nada.'} />
    ) : null}

    {failed ? <Failure run={run} /> : null}
    {run.status === 'cancelled' ? <p className="turn-note">Lo paraste{ms === null ? '' : ` a los ${clock(ms)}`}.</p> : null}
    {!live && !(showAnswer && full && !failed) ? <p className="turn-engine"><TurnMeta run={run} />{open ? <Link to={`/runs/${run.id}`}>Abrir en Trabajo</Link> : null}</p> : null}
  </>;
}

/** Con qué se hizo y a qué hora acabó. */
const TurnMeta = ({ run }: { run: Run }): JSX.Element => <>
  <span>{runModel(run) || runEffort(run) ? engineLabel(runModel(run), runEffort(run), run.provider) : run.provider}</span>
  {hour(run.finishedAt) ? <time>{hour(run.finishedAt)}</time> : null}
</>;

function Answer({ text, fold, cut = false, empty, forking, onFork, meta }: {
  /** Al final de la fila de botones: cuándo y con qué se contestó. */
  meta?: ReactNode;
  text: string | null; fold: boolean; cut?: boolean; empty: string | null; forking: boolean; onFork: () => void;
}): JSX.Element | null {
  const [folded, setFolded] = useState(false);
  if (!text) return empty ? <p className="turn-note">{empty}</p> : null;
  return (
    <div className="answer">
      <div className={folded ? 'answer-folded' : undefined}><Markdown source={text} /></div>
      {cut ? <p className="tiny faint">Se muestra el principio: la respuesta entera ya no se conserva.</p> : null}
      <div className="answer-actions">
        <CopyButton text={text} />
        <ForkButton disabled={forking} onClick={onFork} />
        {fold && text.length > 500 ? <button type="button" className="fold-btn" aria-expanded={!folded} onClick={() => setFolded(!folded)}>{folded ? 'Expandir respuesta' : 'Contraer respuesta'}</button> : null}
        {meta ? <span className="answer-meta">{meta}</span> : null}
      </div>
    </div>
  );
}

/** Se paró mal: qué pasó y las dos salidas que hay, repetirlo o darlo por visto. */
function Failure({ run }: { run: Run }): JSX.Element {
  const retry = useRetryRun();
  const acknowledge = useAcknowledgeRun();
  return (
    <div className="failure">
      <p><Glyph icon={ACTION_ICON.error} size={16} /><strong>{run.status === 'timed_out' ? 'Se quedó sin tiempo' : 'Se paró mal'}</strong></p>
      {run.errorMessage ? <p className="failure-why">{run.errorMessage}</p> : <p className="failure-why">{RUN_STATUS[run.status].help}</p>}
      <div className="row">
        <button type="button" className="btn small" disabled={retry.isPending} onClick={() => retry.mutate(run.id)}><Glyph icon={ACTION_ICON.retry} size={14} />{retry.isPending ? 'Repitiendo…' : 'Repetir'}</button>
        {run.acknowledgedAt ? null : <button type="button" className="btn small ghost" disabled={acknowledge.isPending} onClick={() => acknowledge.mutate(run.id)}>Dar por visto</button>}
      </div>
      <ErrorNote error={retry.error ?? acknowledge.error} />
    </div>
  );
}

/**
 * Lo que se habló desde la terminal, sin pasar por Jarvis.
 *
 * De eso sólo hay texto. Se enseña la última respuesta, y las frases y comandos que hubo entre medias
 * quedan a un toque.
 */
function TranscriptBody({ turn, current, forking, onFork }: { turn: Extract<Turn, { kind: 'transcript' }> } & Pick<TurnProps, 'current' | 'forking' | 'onFork'>): JSX.Element {
  const [open, setOpen] = useState(false);
  const answers = turn.messages.filter((message) => message.role === 'assistant' && message.kind === 'text' && message.text.trim());
  const last = answers.at(-1);
  const between = turn.messages.filter((message) => message !== last && (message.role === 'assistant' || message.kind !== 'text') && message.text.trim());
  const upTo = (message: TranscriptMessage): string[] => answers.slice(0, answers.indexOf(message) + 1).map((item) => item.text);
  return <>
    {between.length ? (
      <button type="button" className="between" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? 'Ocultar lo de entre medias' : `${between.length} ${between.length === 1 ? 'mensaje' : 'mensajes'} entre medias`}<Glyph icon={ACTION_ICON.scrollDown} size={15} className="chevron" />
      </button>
    ) : null}
    {open ? <div className="flow">{between.map((message, index) => (message.kind === 'text' ? (
      <div key={index} className="answer"><Markdown source={message.text} /><div className="answer-actions"><CopyButton text={message.text} /><ForkButton disabled={forking} onClick={() => onFork(turn, 'answer', upTo(message))} /></div></div>
    ) : (
      <p key={index} className="cli-line" title={message.text}><Glyph icon={NAV_ICON.terminal} size={13} /><span className="truncate mono">{message.label}</span></p>
    )))}</div> : null}
    <Answer text={last?.text ?? turn.answer} fold={!current} forking={forking} onFork={() => (last ? onFork(turn, 'answer', upTo(last)) : onFork(turn, 'answer'))} empty={between.length ? null : 'Sin respuesta.'}
      meta={last?.at ? <time>{hour(last.at)}</time> : null} />
  </>;
}
