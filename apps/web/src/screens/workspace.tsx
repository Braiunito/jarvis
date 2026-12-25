/**
 * Una conversación con un agente.
 *
 * De arriba abajo: quién y dónde, en una línea; el hilo; y el muelle, con lo que está pasando ahora
 * y la caja para contestar. Lo demás —ruta, cuota, ficheros— está en los tres puntos.
 */
import type { JSX } from 'react';
import { useEffect, useState } from 'react';
import type { Workspace } from '@jarvis/contracts';
import { awaitingTranscriptIndex, TRANSCRIPT_PAGE, useRenameWorkspace, useTranscript, useWorkspace } from '../api/queries.js';
import { terminalHref } from '../api/links.js';
import { Empty, ErrorNote, Link, Loading } from '../ui/bits.jsx';
import { Dock, type Sending } from '../ui/chat/dock.jsx';
import { SessionDetails } from '../ui/chat/details.jsx';
import { Thread } from '../ui/chat/thread.jsx';
import { useChatFollow } from '../ui/chat-follow.js';
import { useChatKeyboard } from '../ui/chat-keyboard.js';
import { currentEngine } from '../ui/engine.js';
import { ACTION_ICON, Glyph, NAV_ICON } from '../ui/icons.jsx';
import { isRunLive } from '../ui/labels.js';
import { PHONE, useMedia } from '../ui/media.js';
import { openNewSession } from '../ui/new-session.jsx';
import { RunToast } from '../ui/run-toast.jsx';
import { sessionText } from '../ui/session-text.js';
import { askText } from '../ui/sheet.jsx';
import { TopBar } from '../ui/top-bar.jsx';
import { folderName } from './explorer.jsx';

export { QueueNotice } from '../ui/chat/queue-notice.jsx';

/** Los mensajes que se piden de más cada vez que se sube a por historia, y hasta dónde. */
const MORE = 80;
const MOST = 1000;

export function WorkspaceScreen({ workspaceId }: { workspaceId: string }): JSX.Element {
  // Cada conversación empieza de cero: lo abierto, lo cargado y lo escrito en una no son de otra.
  return <Conversation key={workspaceId} workspaceId={workspaceId} />;
}

function Conversation({ workspaceId }: { workspaceId: string }): JSX.Element {
  useChatKeyboard();
  const phone = useMedia(PHONE);
  const [details, setDetails] = useState(false);
  const [last, setLast] = useState(TRANSCRIPT_PAGE);
  const [sending, setSending] = useState<Sending | null>(null);
  const detail = useWorkspace(workspaceId);
  const workspace = detail.data?.workspace;
  const runs = detail.data?.runs ?? [];
  const transcript = useTranscript(workspace, runs, last);
  const { thread, away, scrollToLatest } = useChatFollow(workspaceId, Boolean(workspace) && !transcript.isLoading);
  const rename = useRenameWorkspace(workspaceId);
  const back = { to: '/', label: 'Volver a Sesiones' };

  useEffect(() => { if (sending) scrollToLatest(); }, [sending, scrollToLatest]);

  if (detail.isLoading) {
    return <><TopBar title="Sesión" tools={false} {...(phone ? { back } : {})} /><div className="chat"><Loading rows={5} shape="text" label="Cargando la sesión…" /></div></>;
  }
  if (!workspace || !detail.data) {
    return <>
      <TopBar title="Sesión" tools={false} back={back} />
      <div className="chat">
        <ErrorNote error={detail.error ?? { code: 'NOT_FOUND', message: 'Esta sesión ya no existe en Jarvis o nunca existió.' }}
          {...(detail.error ? { onRetry: () => void detail.refetch() } : {})}
          action={<Link to="/" className="btn small">Volver a Sesiones</Link>} />
      </div>
    </>;
  }

  const { attachments, draft } = detail.data;
  const engine = currentEngine(transcript.data, runs);
  const title = sessionText(workspace.title) ?? 'Sin nombre todavía';
  const live = runs.some((run) => isRunLive(run.status));
  /*
   * Una sesión que no se puede continuar ni estrenar. Lo dice el core, que lo comprobó contra la
   * máquina: las que sólo guardan un `/comando` tienen turnos que no son turnos.
   */
  const dead = transcript.data?.resumable === false;
  const changeName = async (): Promise<void> => {
    const name = await askText({ title: 'Cambiar el nombre', label: 'Nombre de la sesión', value: workspace.title ?? '', confirm: 'Guardar', maxLength: 200, oneLine: true });
    if (name?.trim()) rename.mutate(name.trim());
  };

  return <>
    <TopBar title={title} documentTitle={live ? `Trabajando: ${title}` : title} tools={false} {...(phone ? { back } : {})}
      heading={<h1 className="chat-title">{workspace.isFork ? <span title="Sesión bifurcada"><Glyph icon={ACTION_ICON.fork} size={15} /><span className="visually-hidden">Bifurcada: </span></span> : null}
        <button type="button" className="truncate" title="Cambiar el nombre" onClick={() => void changeName()}>{title}</button></h1>}
      subtitle={<><Where workspace={workspace} />{transcript.data?.cachedAt && transcript.isFetching ? ', actualizando…' : null}</>}
      actions={<>
        {phone ? null : <Link className="icon-btn" aria-label="Abrir en la terminal" title="Abrir en la terminal"
          to={terminalHref({ host: workspace.ref.host, provider: workspace.ref.provider, sessionId: workspace.ref.sessionId, from: workspace.id })}><Glyph icon={NAV_ICON.terminal} size={19} /></Link>}
        <button type="button" className="icon-btn" aria-label="Detalles de la sesión" title="Detalles de la sesión" aria-haspopup="dialog" onClick={() => setDetails(true)}><Glyph icon={ACTION_ICON.more} size={20} /></button>
      </>} />

    <div className="chat">
      <ErrorNote error={rename.error} />
      <div className="chat-thread" ref={thread}>
        <Thread workspace={workspace} runs={runs} attachments={attachments} messages={transcript.data?.messages ?? []} sending={sending}
          loading={transcript.isLoading} error={awaitingTranscriptIndex(workspace, runs, transcript.error) ? null : transcript.error}
          truncated={Boolean(transcript.data?.truncated)} loadingMore={transcript.isPlaceholderData ?? false}
          onMore={last < MOST ? () => setLast((value) => Math.min(MOST, value + MORE)) : undefined}
          onRetry={() => void transcript.refetch()} />
        {dead ? (
          <Empty title="Aquí no hay conversación que continuar"
            hint={`La sesión existe en ${workspace.ref.host} pero no guarda ningún turno. Se puede empezar otra en la misma carpeta.`}
            action={<button type="button" className="btn primary" onClick={() => openNewSession({ host: workspace.ref.host, provider: workspace.ref.provider, cwd: workspace.cwd })}><Glyph icon={ACTION_ICON.new} />Empezar una aquí</button>} />
        ) : null}
      </div>
    </div>

    <div className="chat-foot">
      {away ? <button type="button" className="to-latest" aria-label="Bajar a lo último" title="Bajar a lo último" onClick={scrollToLatest}><Glyph icon={ACTION_ICON.latest} size={20} /></button> : null}
      {dead ? null : <Dock workspaceId={workspaceId} provider={workspace.ref.provider} host={workspace.ref.host} runs={runs} draft={draft}
        attachments={attachments} engine={engine} onSending={setSending} />}
    </div>
    <SessionDetails open={details} onClose={() => setDetails(false)} onRename={() => { setDetails(false); void changeName(); }} workspace={workspace}
      runs={runs} attachments={attachments} messageCount={transcript.data?.messageCount ?? null} engine={engine} />
    <RunToast runs={runs} away={away} />
  </>;
}

/** A quién se le habla y dónde: es lo que evita mandar trabajo a la máquina equivocada. */
const Where = ({ workspace }: { workspace: Workspace }): JSX.Element => <>
  {workspace.ref.provider} en <strong>{workspace.ref.host}</strong>, {folderName(workspace.cwd)}{workspace.sessionLaunched === false ? ', sin estrenar' : ''}
</>;
