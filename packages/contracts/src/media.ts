/**
 * Ver vídeos y escuchar audios (contrato MEDIA-01, docs/media.md).
 *
 * Quien trabaja —Claude, Codex, OpenCode— no ve vídeo ni oye. GPT-6.3 Astra sí, así que le pasan el
 * fichero con una herramienta de Jarvis y reciben una carpeta: el informe, la transcripción y los
 * fotogramas que hagan falta.
 */
export const MEDIA_STATUSES = ['running', 'completed', 'failed', 'cancelled'] as const;
export type MediaStatus = (typeof MEDIA_STATUSES)[number];

export interface MediaFrame {
  /** Dentro de la carpeta: `fotogramas/01-20-pantalla-de-error.jpg`. */
  file: string;
  /** En qué segundo del fichero original. */
  at: number;
  what: string;
}

/** Un vídeo o un audio que un trabajo mandó ver. */
export interface MediaView {
  id: string;
  runId: string;
  name: string;
  /** Lo que se pidió sacar de él. */
  wanted: string;
  status: MediaStatus;
  /** Markdown. Los fotogramas van en su línea, con su ruta dentro de la carpeta. */
  report: string | null;
  error: string | null;
  seconds: number | null;
  model: string | null;
  frames: MediaFrame[];
  transcript: boolean;
  createdAt: string;
  finishedAt: string | null;
}

export const MEDIA_TOOL = 'ver_medio';

const EXTENSION = /\.(?:mp4|m4v|mov|mkv|webm|avi|3gp|mpe?g|mp3|m4a|aac|ogg|oga|opus|wav|flac|wma|amr)$/i;
/** Por el tipo que dice el navegador o, si no lo sabe, por la extensión. */
export const isMediaFile = (name: string, mimeType: string): boolean => /^(?:video|audio)\//i.test(mimeType) || EXTENSION.test(name);

/** El nombre de la herramienta tal como la escribe cada CLI: Claude y Codex, y OpenCode. */
export const isMediaTool = (name: string): boolean => name === `mcp__jarvis__${MEDIA_TOOL}` || name === `jarvis_${MEDIA_TOOL}`;

export const MEDIA_ID = /^[a-f0-9]{16}$/;
/** Qué medio es, según la carpeta que la herramienta dice haber dejado. */
export const mediaIdIn = (output: string): string | null => /\/media\/([a-f0-9]{16})\b/.exec(output)?.[1] ?? null;
