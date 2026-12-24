/** Lo que se consulta de vez en cuando de una sesión: dónde vive, con qué, su cuota y sus ficheros. */
import type { JSX } from 'react';
import type { Attachment, Run, Workspace } from '@jarvis/contracts';
import { useTarget, useUsage } from '../../api/queries.js';
import { terminalHref } from '../../api/links.js';
import { CopyButton, Link, relativeTime } from '../bits.jsx';
import type { Engine } from '../engine.js';
import { ACTION_ICON, Glyph, NAV_ICON } from '../icons.jsx';
import { effortLabel, modelLabel } from '../labels.js';
import { openNewSession } from '../new-session.jsx';
import { Sheet } from '../sheet.jsx';
import { UsageMeters } from '../usage.jsx';
import { formatBytes } from './turn.jsx';

const ATTACHMENT_STATE: Record<string, string> = {
  staged: 'sin usar todavía',
  claimed: 'usado en un trabajo',
  released: 'borrado de la máquina',
  release_pending: 'pendiente de borrar',
  expired: 'caducado',
  failed: 'falló al subir',
};

export function SessionDetails({ open, onClose, onRename, workspace, runs, attachments, messageCount, engine }: {
  open: boolean;
  onClose: () => void;
  onRename: () => void;
  workspace: Workspace;
  runs: Run[];
  attachments: Attachment[];
  messageCount: number | null;
  engine: Engine;
}): JSX.Element {
  const usage = useUsage(workspace);
  const target = useTarget(workspace.id, 'safe');
  const { ref } = workspace;
  return (
    <Sheet open={open} onClose={onClose} title="Esta sesión">
      <div className="options">
        <Link className="option" to={terminalHref({ host: ref.host, provider: ref.provider, sessionId: ref.sessionId, from: workspace.id })}>
          <Glyph icon={NAV_ICON.terminal} size={18} /><span className="option-text"><strong>Abrir en la terminal</strong><small>La misma conversación, en la máquina.</small></span>
        </Link>
        <button type="button" className="option" onClick={onRename}>
          <Glyph icon={ACTION_ICON.rename} size={18} /><span className="option-text"><strong>Cambiar el nombre</strong></span>
        </button>
        <button type="button" className="option" onClick={() => { onClose(); openNewSession({ host: ref.host, provider: ref.provider, cwd: workspace.cwd }); }}>
          <Glyph icon={ACTION_ICON.new} size={18} /><span className="option-text"><strong>Empezar otra en esta carpeta</strong></span>
        </button>
      </div>
      <UsageMeters query={usage} />
      <dl className="facts-list">
        <dt>Carpeta</dt><dd className="mono">{workspace.cwd ?? 'sin carpeta'}{workspace.cwd ? <CopyButton text={workspace.cwd} label="Copiar la ruta" /> : null}{workspace.cwdSource === 'derived' ? <span className="faint"> (deducida)</span> : null}</dd>
        <dt>Máquina</dt><dd>{ref.host}{target.data?.target && target.data.target.executionHost !== ref.host ? `, se ejecuta desde ${target.data.target.executionHost}` : ''}</dd>
        <dt>Agente</dt><dd>{ref.provider}</dd>
        <dt>Modelo</dt><dd>{engine.model ? <span title={engine.model}>{modelLabel(engine.model)}</span> : 'todavía sin dato'}</dd>
        <dt>Razonamiento</dt><dd>{engine.effort ? effortLabel(engine.effort) : ref.provider === 'opencode' ? 'OpenCode no lo informa' : 'todavía sin dato'}</dd>
        {messageCount === null ? null : <><dt>Mensajes</dt><dd>{messageCount}</dd></>}
        <dt>Trabajos</dt><dd>{runs.length} desde Jarvis</dd>
        <dt>En Jarvis</dt><dd>{relativeTime(workspace.createdAt)}</dd>
        <dt>Id de sesión</dt><dd className="mono">{workspace.sessionPending ? 'asignándose…' : ref.sessionId}{workspace.sessionPending ? null : <CopyButton text={ref.sessionId} label="Copiar el identificador" />}</dd>
      </dl>
      {attachments.length ? (
        <section className="stack detail-files">
          <h2 className="field-label">Ficheros</h2>
          <ul>{attachments.map((file) => (
            <li key={file.id}><Glyph icon={file.mimeType.startsWith('image/') ? ACTION_ICON.image : ACTION_ICON.attach} size={15} /><span className="truncate grow">{file.displayName}</span><small>{formatBytes(file.sizeBytes)}, {ATTACHMENT_STATE[file.state] ?? file.state}</small></li>
          ))}</ul>
        </section>
      ) : null}
    </Sheet>
  );
}
