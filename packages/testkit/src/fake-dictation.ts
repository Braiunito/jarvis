/**
 * Un dictado de mentira: contesta con el tono que oye. Así una prueba sabe que el audio ha llegado
 * entero, a 16 kHz y en su orden, sin tener el modelo ni la voz de nadie.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

const RATE = 16_000;

/** El tono de un PCM de 16 bits, redondeado a cientos de hercios. Vacío si no suena nada. */
export function toneOf(pcm: Buffer): string {
  let peak = 0;
  for (let at = 0; at + 1 < pcm.length; at += 2) peak = Math.max(peak, Math.abs(pcm.readInt16LE(at)));
  if (peak < 300) return '';
  // Se cuentan los pasos por cero de lo que suena, no del silencio de los lados.
  let crossings = 0;
  let sounding = 0;
  let previous = 0;
  const window = RATE / 100;
  for (let start = 0; start + window * 2 <= pcm.length; start += window * 2) {
    let loudest = 0;
    let here = 0;
    for (let at = start; at < start + window * 2; at += 2) {
      const sample = pcm.readInt16LE(at);
      loudest = Math.max(loudest, Math.abs(sample));
      if (previous < 0 && sample > 0) here += 1;
      if (sample) previous = sample;
    }
    if (loudest > peak / 3) { crossings += here; sounding += window / RATE; }
  }
  return `tono de ${Math.round(crossings / sounding / 100) * 100}`;
}

export interface FakeDictation {
  url: string;
  /** Los segundos de cada audio que ha llegado. */
  heard: number[];
  warmed: () => number;
  /** Los próximos audios fallan. */
  fail: (times: number) => void;
  close: () => Promise<void>;
}

export async function startFakeDictation({ port = 0, delayMs = 0 }: { port?: number; delayMs?: number } = {}): Promise<FakeDictation> {
  const heard: number[] = [];
  let warmed = 0;
  let failing = 0;
  const server: Server = createServer((request, response) => {
    const answer = (status: number, body: unknown): void => { response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body)); };
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      if (request.url === '/health') { answer(200, { ok: true, loaded: warmed > 0 }); return; }
      if (request.url === '/warm') { warmed += 1; answer(202, { ok: true }); return; }
      if (request.url !== '/transcribe') { answer(404, { error: 'no existe' }); return; }
      if (failing > 0) { failing -= 1; answer(503, { error: 'el modelo se ha caído' }); return; }
      const pcm = Buffer.concat(chunks);
      heard.push(pcm.length / 2 / RATE);
      setTimeout(() => answer(200, { text: toneOf(pcm) }), delayMs);
    });
  });
  await new Promise<void>((resolve) => { server.listen(port, '127.0.0.1', resolve); });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    heard,
    warmed: () => warmed,
    fail: (times) => { failing = times; },
    close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }),
  };
}
