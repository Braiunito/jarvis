/** Qué es un fichero de WhatsApp cuando el motor no lo dice, y que llega entero. */
import { expect, it } from 'vitest';
import { fileType } from '../src/whatsapp/file-type.js';

const read = async (declared: string | null, bytes: Buffer) => {
  const { type, extension, body } = await fileType(declared, new Response(new Uint8Array(bytes)).body as never);
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.from(chunk as Buffer));
  return { type, extension, whole: Buffer.concat(chunks).equals(bytes) };
};

it('una nota de voz sin tipo es un ogg, y no pierde nada por mirarla', async () => {
  const voice = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(200_000, 7)]);
  expect(await read('application/octet-stream', voice)).toEqual({ type: 'audio/ogg', extension: 'ogg', whole: true });
  expect(await read(null, voice)).toMatchObject({ extension: 'ogg', whole: true });
});

it('lo que el motor sí sabe se respeta', async () => {
  expect(await read('audio/ogg; codecs=opus', Buffer.from('x'))).toEqual({ type: 'audio/ogg', extension: 'ogg', whole: true });
});

it('reconoce lo que se suele mandar, y lo que no, lo deja en .bin', async () => {
  const of = async (bytes: Buffer) => (await read('application/octet-stream', bytes)).extension;
  const zip = (name: string) => Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(26), Buffer.from(name)]);
  expect(await Promise.all([
    of(Buffer.from('%PDF-1.7')), of(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), of(Buffer.from('\0\0\0\x18ftypmp42')), of(Buffer.from('\0\0\0\x18ftypM4A ')),
    of(Buffer.from([0xff, 0xfb, 0x90])), of(zip('word/document.xml')), of(zip('xl/workbook.xml')), of(zip('foto.jpg')), of(Buffer.from('nada')), of(Buffer.alloc(0)),
  ])).toEqual(['pdf', 'jpg', 'mp4', 'm4a', 'mp3', 'docx', 'xlsx', 'zip', 'bin', 'bin']);
});
