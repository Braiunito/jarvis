/**
 * El texto de un PDF que mandó cualquiera.
 *
 * Se lee en un hilo aparte, sin el entorno del proceso, con la memoria y el tiempo contados: un PDF
 * hecho a mala idea puede no acabar nunca, y el core tiene más cosas que hacer.
 */
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

const SOURCE = `
const { parentPort, workerData } = require('node:worker_threads');
import(workerData.library).then(async ({ getDocumentProxy, extractText }) => {
  const pdf = await getDocumentProxy(workerData.bytes, { isEvalSupported: false, disableFontFace: true, useSystemFonts: false });
  const { text } = await extractText(pdf, { mergePages: true });
  parentPort.postMessage(text.slice(0, workerData.max));
});`;

/** `null` si no hay texto que sacar: escaneado, protegido, roto o demasiado lento. */
export function pdfText(bytes: Uint8Array, { max = 40_000, timeoutMs = 20_000 }: { max?: number; timeoutMs?: number } = {}): Promise<string | null> {
  return new Promise((resolve) => {
    const library = pathToFileURL(createRequire(import.meta.url).resolve('unpdf')).href;
    const worker = new Worker(SOURCE, {
      eval: true, env: {}, stdout: true, stderr: true, workerData: { library, bytes, max }, resourceLimits: { maxOldGenerationSizeMb: 256 },
    });
    const done = (text: string | null): void => { clearTimeout(timer); resolve(text); void worker.terminate(); };
    const timer = setTimeout(() => done(null), timeoutMs);
    worker.once('message', (text: string) => done(text.trim() || null));
    worker.once('error', () => done(null));
    worker.once('exit', () => done(null));
  });
}
