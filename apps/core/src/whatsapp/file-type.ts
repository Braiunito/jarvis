/**
 * Qué es un fichero de WhatsApp, por cómo empieza.
 *
 * El motor sirve muchas notas de voz como `application/octet-stream`. Lo que ponga el nombre lo eligió
 * quien lo mandó, así que cuando el tipo no dice nada se mira el contenido.
 */
import { Readable } from 'node:stream';
import type { ReadableStream } from 'node:stream/web';

const EXTENSION: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/3gpp': '3gp', 'video/webm': 'webm',
  'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/aac': 'aac', 'audio/amr': 'amr', 'audio/wav': 'wav',
  'application/pdf': 'pdf', 'application/zip': 'zip', 'text/plain': 'txt', 'text/csv': 'csv', 'text/vcard': 'vcf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};
const UNKNOWN = 'application/octet-stream';
/** Lo que hace falta ver: en un documento de Office, los primeros nombres del zip. */
const HEAD = 4096;

export function sniff(head: Buffer): string {
  const text = head.toString('latin1');
  if (text.startsWith('OggS')) return 'audio/ogg';
  if (text.startsWith('%PDF')) return 'application/pdf';
  if (text.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (text.startsWith('\x89PNG')) return 'image/png';
  if (text.startsWith('GIF8')) return 'image/gif';
  if (text.startsWith('RIFF')) return { WEBP: 'image/webp', WAVE: 'audio/wav' }[text.slice(8, 12)] ?? UNKNOWN;
  if (text.slice(4, 8) === 'ftyp') return text.startsWith('M4A', 8) ? 'audio/mp4' : text.startsWith('3gp', 8) ? 'video/3gpp' : 'video/mp4';
  if (text.startsWith('\x1a\x45\xdf\xa3')) return 'video/webm';
  if (text.startsWith('#!AMR')) return 'audio/amr';
  if (/^\xff[\xf0\xf1\xf8\xf9]/.test(text)) return 'audio/aac';
  if (/^(?:ID3|\xff[\xe2\xe3\xf2\xf3\xfa\xfb])/.test(text)) return 'audio/mpeg';
  if (text.startsWith('PK\x03\x04')) {
    const office = /(word|xl|ppt)\//.exec(text)?.[1];
    const kind = office && { word: 'wordprocessingml.document', xl: 'spreadsheetml.sheet', ppt: 'presentationml.presentation' }[office];
    return kind ? `application/vnd.openxmlformats-officedocument.${kind}` : 'application/zip';
  }
  return UNKNOWN;
}

/** Su tipo y su extensión, y el fichero otra vez entero para guardarlo. */
export async function fileType(declared: string | null, stream: ReadableStream<Uint8Array>): Promise<{ type: string; extension: string; body: Readable }> {
  const said = (declared ?? '').split(';')[0]!.trim().toLowerCase();
  const source = Readable.fromWeb(stream);
  if (EXTENSION[said]) return { type: said, extension: EXTENSION[said], body: source };
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const seen: Buffer[] = [];
  for (let size = 0; size < HEAD;) {
    const next = await chunks.next();
    if (next.done) break;
    seen.push(next.value);
    size += next.value.length;
  }
  const found = sniff(Buffer.concat(seen).subarray(0, HEAD));
  const type = found === UNKNOWN && said ? said : found;
  const body = Readable.from((async function* () { yield* seen; yield* { [Symbol.asyncIterator]: () => chunks }; })(), { objectMode: false });
  return { type, extension: EXTENSION[type] ?? 'bin', body };
}
