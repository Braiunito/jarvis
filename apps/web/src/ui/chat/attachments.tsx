/**
 * Los ficheros que van con el próximo mensaje.
 *
 * Se suben al elegirlos, de uno en uno: el core reserva cuota por fichero y así un rechazo dice cuál
 * falló. Una imagen enseña su miniatura, que sale del propio navegador; la que ya estaba subida de
 * otra visita se queda en su icono. Quitar uno no lo borra de la máquina: allí caduca solo.
 */
import type { JSX } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { Attachment } from '@jarvis/contracts';
import { isMediaFile } from '@jarvis/contracts/media';
import { useUploadAttachment } from '../../api/queries.js';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { formatBytes } from './turn.jsx';

interface Upload { key: string; file: File; preview: string | null; progress: number; error: string | null; id: string | null; abort: AbortController }

export interface AttachmentTray {
  uploads: Upload[];
  /** Los que irán con el mensaje. */
  ready: Attachment[];
  staged: Attachment[];
  excluded: string[];
  busy: boolean;
  add: (files: File[]) => void;
  retry: (key: string) => void;
  dismiss: (key: string) => void;
  toggle: (id: string) => void;
  preview: (id: string) => string | null;
}

let counter = 0;

export function useAttachments(workspaceId: string, attachments: Attachment[]): AttachmentTray {
  const upload = useUploadAttachment(workspaceId);
  const [uploads, setUploads] = useState<Upload[]>([]);
  const [excluded, setExcluded] = useState<string[]>([]);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const previews = useRef(new Map<string, string>());
  const made = useRef<string[]>([]);
  useEffect(() => () => { made.current.forEach((url) => URL.revokeObjectURL(url)); }, []);

  const patch = (key: string, change: Partial<Upload>): void => setUploads((list) => list.map((item) => (item.key === key ? { ...item, ...change } : item)));
  const start = (entry: Upload): void => {
    chain.current = chain.current.then(async () => {
      if (entry.abort.signal.aborted) return;
      try {
        const { attachment } = await upload.mutateAsync({ file: entry.file, signal: entry.abort.signal, onProgress: (progress) => patch(entry.key, { progress }) });
        if (entry.preview) previews.current.set(attachment.id, entry.preview);
        setUploads((list) => list.filter((item) => item.key !== entry.key));
      } catch (error) {
        if (!entry.abort.signal.aborted) patch(entry.key, { error: error instanceof Error ? error.message : 'No se pudo subir.' });
      }
    });
  };
  const add = useCallback((files: File[]) => {
    const entries = files.map((file): Upload => {
      const preview = file.type.startsWith('image/') && typeof URL.createObjectURL === 'function' ? URL.createObjectURL(file) : null;
      if (preview) made.current.push(preview);
      counter += 1;
      return { key: `u${counter}`, file, preview, progress: 0, error: null, id: null, abort: new AbortController() };
    });
    setUploads((list) => [...list, ...entries]);
    entries.forEach(start);
    // `start` sólo usa la mutación y referencias, que no cambian de una pintura a otra.
  }, [workspaceId]);

  const staged = attachments.filter((file) => file.state === 'staged');
  return {
    uploads, staged, excluded, add,
    ready: staged.filter((file) => !excluded.includes(file.id)),
    busy: uploads.some((item) => !item.error),
    retry: (key) => { const entry = uploads.find((item) => item.key === key); if (entry) { patch(key, { error: null, progress: 0 }); start(entry); } },
    dismiss: (key) => { uploads.find((item) => item.key === key)?.abort.abort(); setUploads((list) => list.filter((item) => item.key !== key)); },
    toggle: (id) => setExcluded((list) => (list.includes(id) ? list.filter((other) => other !== id) : [...list, id])),
    preview: (id) => previews.current.get(id) ?? null,
  };
}

export function AttachmentStrip({ tray }: { tray: AttachmentTray }): JSX.Element | null {
  if (!tray.uploads.length && !tray.staged.length) return null;
  return (
    <ul className="tray" aria-label="Ficheros preparados">
      {tray.staged.map((file) => {
        const off = tray.excluded.includes(file.id);
        const preview = tray.preview(file.id);
        return (
          <li key={file.id} className={`tray-item ${off ? 'off' : ''}`} title={file.displayName}>
            <Thumb preview={preview} icon={iconOf(file.displayName, file.mimeType)} />
            <span className="tray-text"><span className="truncate">{file.displayName}</span><small>{off ? 'No se envía' : formatBytes(file.sizeBytes)}</small></span>
            <button type="button" className="icon-btn" aria-label={`${off ? 'Incluir' : 'Quitar'} ${file.displayName}`} onClick={() => tray.toggle(file.id)}>
              <Glyph icon={off ? ACTION_ICON.new : ACTION_ICON.reject} size={16} />
            </button>
          </li>
        );
      })}
      {tray.uploads.map((item) => (
        <li key={item.key} className={`tray-item ${item.error ? 'failed' : 'uploading'}`} title={item.error ?? item.file.name}>
          <Thumb preview={item.preview} icon={iconOf(item.file.name, item.file.type)} />
          <span className="tray-text"><span className="truncate">{item.file.name}</span>
            {item.error ? <small role="alert">{item.error}</small> : <progress max={1} value={item.progress} aria-label={`Subiendo ${item.file.name}`} />}</span>
          {item.error ? <button type="button" className="icon-btn" aria-label={`Volver a subir ${item.file.name}`} onClick={() => tray.retry(item.key)}><Glyph icon={ACTION_ICON.retry} size={16} /></button> : null}
          <button type="button" className="icon-btn" aria-label={`Quitar ${item.file.name}`} onClick={() => tray.dismiss(item.key)}><Glyph icon={ACTION_ICON.reject} size={16} /></button>
        </li>
      ))}
    </ul>
  );
}

const iconOf = (name: string, mime: string): LucideIcon => (mime.startsWith('image/') ? ACTION_ICON.image : isMediaFile(name, mime) ? ACTION_ICON.media : ACTION_ICON.attach);

const Thumb = ({ preview, icon }: { preview: string | null; icon: LucideIcon }): JSX.Element => (preview
  ? <img className="tray-thumb" src={preview} alt="" />
  : <span className="tray-thumb"><Glyph icon={icon} size={17} /></span>);
