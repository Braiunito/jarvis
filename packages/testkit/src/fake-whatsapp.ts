/**
 * Un motor de WhatsApp de mentira: contesta con las formas del de verdad (GOWA v10.8.0) y con gente que
 * no existe. Nada de aquí sale de una conversación real, ni puede salir: el repositorio es público.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface FakeMessage { id: string; from: string; name?: string; text?: string; at: string; mine?: boolean; media?: string; file?: string; bytes?: number; replyTo?: string; emoji?: string }
export interface FakeChat { jid: string; name: string; archived?: boolean; messages: FakeMessage[] }

const PERSON = '5490000000001@s.whatsapp.net';
const GROUP = '120363000000000001@g.us';
const ME = '5490000000009@s.whatsapp.net';
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR42mNkYPhfz4AHMI6sNAAfXgsBZ1Nf1QAAAABJRU5ErkJggg==', 'base64');

/** Un PDF mínimo con una línea de texto, para comprobar que se lee de verdad. */
export function tinyPdf(text: string): Buffer {
  const stream = `BT /F1 12 Tf 20 100 Td (${text.replace(/[()\\]/g, '')}) Tj ET`;
  const objects = ['<</Type/Catalog/Pages 2 0 R>>', '<</Type/Pages/Kids[3 0 R]/Count 1>>', '<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>',
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`, '<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>'];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const at = out.length; out += `${index + 1} 0 obj${object}endobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(out, 'latin1');
}

export function sampleChats(now = Date.now()): FakeChat[] {
  const ago = (minutes: number): string => new Date(now - minutes * 60_000).toISOString().replace(/\.\d+Z/, 'Z');
  return [
    { jid: PERSON, name: 'Marta Ejemplo', messages: [
      { id: 'A7', from: PERSON, at: ago(90), media: 'video', file: 'recorrido.mp4', bytes: 9_400_000 },
      { id: 'A6', from: PERSON, at: ago(100), media: 'image', text: 'así quedaría', bytes: 240_000, emoji: '👍' },
      { id: 'A5', from: PERSON, at: ago(270), media: 'ptt', bytes: 42_000 },
      { id: 'A4', from: PERSON, at: ago(280), text: 'Empezamos el lunes 4 de enero, son $ 850.000 con materiales', replyTo: 'A3' },
      { id: 'A3', from: ME, at: ago(290), mine: true, text: 'Gracias, lo miro. ¿Para cuándo sería?' },
      { id: 'A2', from: PERSON, at: ago(299), media: 'document', file: 'presupuesto-baño.pdf', bytes: 182_000 },
      { id: 'A1', from: PERSON, at: ago(300), text: 'Hola! Te paso el presupuesto del baño' },
    ] },
    { jid: GROUP, name: 'Obra calle Falsa', messages: Array.from({ length: 130 }, (_, index) => ({
      id: `G${130 - index}`, from: `549000000001${index % 4}@s.whatsapp.net`, name: ['Ana Prueba', 'Beto Prueba', '5490000000012', 'Dora Prueba'][index % 4]!, at: ago(400 + index * 10), text: `Mensaje de obra número ${130 - index}`,
    })) },
    { jid: '5490000000003@s.whatsapp.net', name: 'Archivo Ejemplo', archived: true, messages: [{ id: 'Z1', from: '5490000000003@s.whatsapp.net', at: ago(5000), text: 'De hace mucho' }] },
    { jid: 'status@broadcast', name: 'Status', messages: [] },
  ];
}

export interface FakeWhatsapp {
  url: string;
  /** Todo lo que llegó, en orden: `GET /chats?limit=30`. */
  requests: string[];
  devices: Map<string, { state: string; jid?: string }>;
  chats: FakeChat[];
  files: Map<string, Buffer>;
  /** Lo que haría la persona con el teléfono: escanear el código. */
  scan(id: string): void;
  /** Vaciar los adjuntos del disco, como hace la limpieza diaria. */
  sweep(): void;
  close(): Promise<void>;
}

export async function startFakeWhatsapp({ password = 'fake', port = 0, chats = sampleChats(), scanAfterMs }: { password?: string; port?: number; chats?: FakeChat[]; scanAfterMs?: number } = {}): Promise<FakeWhatsapp> {
  const requests: string[] = [];
  const devices: FakeWhatsapp['devices'] = new Map();
  const files: FakeWhatsapp['files'] = new Map([['A2', tinyPdf('Total del presupuesto: 850000')], ['A6', PIXEL]]);
  const disk = new Map<string, Buffer>();
  let counter = 0;
  const scan = (id: string): void => { devices.set(id, { state: 'logged_in', jid: ME }); };

  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://fake');
    const path = decodeURIComponent(url.pathname);
    let body = '';
    req.on('data', (chunk) => { body += String(chunk); });
    req.on('end', () => {
      requests.push(`${req.method} ${decodeURIComponent(req.url ?? '')}`);
      const json = (status: number, code: string, results: unknown = null, message = code): void => { res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ code, message, results })); };
      const list = (all: unknown[], total = all.length): Record<string, unknown> => ({ data: all, pagination: { limit: 0, offset: 0, total } });
      if (req.headers.authorization !== `Basic ${Buffer.from(`jarvis:${password}`).toString('base64')}`) return json(401, 'UNAUTHORIZED');

      if (path.startsWith('/statics/')) {
        const file = disk.get(path);
        if (!file) return void res.writeHead(404).end();
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        const type = path.endsWith('.png') ? 'image/png' : path.endsWith('.pdf') ? 'application/pdf' : 'text/html';
        if (!range) return void res.writeHead(200, { 'content-type': type, 'content-length': file.length, 'accept-ranges': 'bytes' }).end(file);
        const from = Number(range[1]);
        const to = range[2] ? Number(range[2]) : file.length - 1;
        return void res.writeHead(206, { 'content-type': type, 'content-length': to - from + 1, 'content-range': `bytes ${from}-${to}/${file.length}` }).end(file.subarray(from, to + 1));
      }

      const device = /^\/devices(?:\/([^/]+)(\/.*)?)?$/.exec(path);
      if (device) {
        const [, id, action] = device;
        if (!id) {
          if (req.method === 'POST') { devices.set((JSON.parse(body) as { device_id: string }).device_id, { state: 'disconnected' }); return json(200, 'SUCCESS'); }
          return json(200, 'SUCCESS', list([...devices].map(([key, value]) => ({ id: key, ...value, ...(value.jid ? { phone_number: value.jid.split('@')[0] } : {}) }))));
        }
        if (!devices.has(id)) return json(404, 'DEVICE_NOT_FOUND');
        if (req.method === 'DELETE') { devices.delete(id); return json(200, 'SUCCESS'); }
        if (action === '/login') {
          counter += 1;
          disk.set(`/statics/qrcode/scan-qr-${counter}.png`, PIXEL);
          if (scanAfterMs !== undefined) setTimeout(() => scan(id), scanAfterMs).unref();
          return json(200, 'SUCCESS', { device_id: id, qr_duration: 30, qr_link: `http://otro-nombre:3000/statics/qrcode/scan-qr-${counter}.png` });
        }
        if (action === '/login/code') return json(200, 'SUCCESS', { pair_code: 'ABCD-1234' });
        if (action === '/reconnect') { devices.set(id, { ...devices.get(id)!, state: 'logged_in' }); return json(200, 'SUCCESS'); }
        return json(404, 'NOT_FOUND');
      }

      const id = String(req.headers['x-device-id'] ?? '');
      if (!devices.has(id)) return json(404, 'DEVICE_NOT_FOUND');
      const page = <T,>(all: T[]): T[] => { const offset = Number(url.searchParams.get('offset') ?? 0); return all.slice(offset, offset + Number(url.searchParams.get('limit') ?? 25)); };
      const shape = (chat: FakeChat): Record<string, unknown> => ({ jid: chat.jid, name: chat.name, archived: chat.archived === true, last_message_time: chat.messages[0]?.at ?? '2026-01-01T00:00:00Z' });

      if (path === '/chats') {
        const search = (url.searchParams.get('search') ?? '').toLowerCase();
        const archived = url.searchParams.get('archived');
        const found = chats.filter((chat) => chat.name.toLowerCase().includes(search) && (archived === null || String(chat.archived === true) === archived));
        return json(200, 'SUCCESS', list(page(found).map(shape), found.length));
      }
      const read = /^\/chat\/([^/]+)\/messages$/.exec(path);
      if (read) {
        const chat = chats.find((one) => one.jid === read[1]);
        const start = Date.parse(url.searchParams.get('start_time') ?? '') || -Infinity;
        const end = Date.parse(url.searchParams.get('end_time') ?? '') || Infinity;
        const found = (chat?.messages ?? []).filter((message) => Date.parse(message.at) >= start && Date.parse(message.at) <= end && (url.searchParams.get('media_only') !== 'true' || message.media));
        return json(200, 'SUCCESS', { ...list(page(found).map((message) => ({
          id: message.id, chat_jid: chat!.jid, sender_jid: message.from, sender_display_name: message.name ?? message.from.split('@')[0], content: message.text ?? '', timestamp: message.at, is_from_me: message.mine === true,
          media_type: message.media ?? '', filename: message.file ?? '', file_length: message.bytes ?? 0,
          ...(message.replyTo ? { context_metadata: JSON.stringify({ replied_to_id: message.replyTo }) } : {}), ...(message.emoji ? { reactions: [{ emoji: message.emoji, sender_jid: ME }] } : {}),
        })), found.length), ...(chat ? { chat_info: shape(chat) } : {}) });
      }
      const download = /^\/message\/([^/]+)\/download$/.exec(path);
      if (download) {
        const file = files.get(download[1]!);
        if (!file) return json(500, 'INTERNAL_SERVER_ERROR', null, 'failed to download media: media expired');
        counter += 1;
        const at = `statics/media/5490000000001/2026-12-24/${counter}${file === PIXEL ? '.png' : file.subarray(0, 4).toString() === '%PDF' ? '.pdf' : '.html'}`;
        disk.set(`/${at}`, file);
        return json(200, 'SUCCESS', { file_path: at, file_size: file.length });
      }
      return json(404, 'NOT_FOUND');
    });
  });
  await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, requests, devices, chats, files, scan,
    sweep: () => disk.clear(),
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
