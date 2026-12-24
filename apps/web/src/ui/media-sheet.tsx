/**
 * Lo que se vio y se escuchó en un vídeo o un audio: el informe, con cada fotograma en su sitio.
 *
 * El markdown de la casa no pinta imágenes, y con razón: las escribe un modelo y podrían venir de
 * fuera. Aquí sólo se enseñan las que están en la carpeta de este informe, que el core conoce.
 */
import type { JSX } from 'react';
import { useMemo } from 'react';
import type { MediaFrame, MediaView } from '@jarvis/contracts';
import { useMedia } from '../api/queries.js';
import { clock } from './activity.js';
import { ErrorNote, Loading } from './bits.jsx';
import { ACTION_ICON, Glyph } from './icons.jsx';
import { Markdown } from './markdown.jsx';
import { Sheet } from './sheet.jsx';

export type ReportPiece = { kind: 'text'; text: string } | { kind: 'frame'; frame: MediaFrame };

/** El informe por trozos: texto, y los fotogramas que de verdad están en la carpeta. */
export function reportPieces(report: string, frames: MediaFrame[]): ReportPiece[] {
  const pieces: ReportPiece[] = [];
  const shown = new Set<string>();
  let text: string[] = [];
  const flush = (): void => { if (text.join('').trim()) pieces.push({ kind: 'text', text: text.join('\n').trim() }); text = []; };
  for (const line of report.split('\n')) {
    const file = /^\s*!\[[^\]]*\]\(([^)\s]+)\)\s*$/.exec(line)?.[1];
    if (file === undefined) { text.push(line); continue; }
    const frame = frames.find((candidate) => candidate.file === file);
    if (!frame || shown.has(file)) continue;
    shown.add(file);
    flush();
    pieces.push({ kind: 'frame', frame });
  }
  flush();
  return pieces;
}

const stamp = (seconds: number): string => {
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), Math.floor(seconds % 60)];
  return [...(h ? [h] : []), String(m).padStart(2, '0'), String(s).padStart(2, '0')].join(':');
};

export function MediaSheet({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }): JSX.Element {
  const { data, error, isLoading } = useMedia(id, open);
  const media = data?.media;
  return (
    <Sheet open={open} onClose={onClose} title={media?.name ?? 'Informe'}
      description={media?.seconds ? `${clock(media.seconds * 1000)}, visto con ${media.model ?? 'Astra'}` : undefined}>
      {isLoading ? <Loading /> : null}
      <ErrorNote error={error} />
      {media ? <Report media={media} /> : null}
    </Sheet>
  );
}

function Report({ media }: { media: MediaView }): JSX.Element {
  const pieces = useMemo(() => reportPieces(media.report ?? '', media.frames), [media]);
  const url = (file: string): string => `/api/media/${media.id}/files/${file}`;
  const base = media.name.replace(/\.[^.]+$/, '');
  return (
    <div className="media-report">
      {media.wanted ? <p className="media-wanted">Se pidió: {media.wanted}</p> : null}
      {media.error ? <p className="notice danger">{media.error}</p> : null}
      {pieces.map((piece, index) => (piece.kind === 'text' ? <Markdown key={index} source={piece.text} /> : (
        <figure key={piece.frame.file} className="media-frame">
          <a href={url(piece.frame.file)} target="_blank" rel="noreferrer"><img src={url(piece.frame.file)} alt={piece.frame.what} loading="lazy" /></a>
          <figcaption><time>{stamp(piece.frame.at)}</time>{piece.frame.what}</figcaption>
        </figure>
      )))}
      {media.status === 'completed' ? (
        <div className="media-files">
          {media.transcript ? <a className="btn" href={url('transcripcion.md')} download={`${base}-transcripcion.md`}><Glyph icon={ACTION_ICON.download} size={16} />Transcripción</a> : null}
          <a className="btn" href={url('informe.md')} download={`${base}-informe.md`}><Glyph icon={ACTION_ICON.download} size={16} />Informe</a>
        </div>
      ) : null}
    </div>
  );
}
