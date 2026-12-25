/**
 * Ficheros que un agente le entrega a la persona, para bajarlos desde el chat.
 *
 * El fichero puede estar en cualquier máquina de la flota, y un enlace a la red de casa no abre en un
 * teléfono que está fuera ni desde una página con certificado. Aquí se copia y se sirve por el mismo sitio
 * que la consola: con su certificado y sólo para quien ha entrado.
 *
 * Una carpeta por entrega, con el contenido y una ficha. No va en la base: ni la engorda ni entra en la copia.
 */
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { JarvisError } from '@jarvis/contracts';
import { PRIVATE_MEDIA, shellQuote, sshFailureReason, sshSpawn, type SshConfig } from '@jarvis/agent-adapters';
import type { Clock } from '../platform/clock.js';
import { findFile, type Source } from '../tools/remote.js';
import { words, type AgentTool, type ToolCall } from '../tools/service.js';

const MAX_BYTES = 2 * 1024 ** 3;
const QUOTA_BYTES = 20 * 1024 ** 3;
const KEEP_DAYS = 30;
const ID = /^[a-f0-9]{16}$/;

/** Lo que el teléfono sabe abrir al bajarlo. Lo demás va sin tipo: aquí no se sirve nada que se ejecute. */
const TYPES: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  mp4: 'video/mp4', mp3: 'audio/mpeg', ogg: 'audio/ogg', zip: 'application/zip', csv: 'text/csv', txt: 'text/plain',
  apk: 'application/vnd.android.package-archive',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

interface Card { name: string; bytes: number; runId: string; createdAt: string }
export interface Delivered extends Card { type: string; body: Readable }

export interface FilesDeps { root: string; clock: Clock; sshConfig: SshConfig }

export class FileService {
  readonly #deps: FilesDeps;
  constructor(deps: FilesDeps) { this.#deps = deps; }

  tool(): AgentTool {
    return {
      name: 'entregar',
      title: 'Entregar un fichero',
      description: 'Le da un fichero a la persona para que lo baje desde el chat, también desde el teléfono y fuera de casa. Úsala siempre que hagas o encuentres un fichero que la persona quiera tener (un PDF, una hoja de cálculo, una imagen, un APK…): una ruta de la máquina o un enlace a la red local no los puede abrir. Devuelve un enlace que tienes que poner tal cual en tu respuesta. Varios ficheros o una carpeta, en un zip.',
      inputSchema: {
        type: 'object',
        properties: {
          ruta: { type: 'string', description: 'El fichero. Absoluta o desde la carpeta de trabajo. Si trabajas sobre otra máquina por SSH, vale su ruta allí.' },
          nombre: { type: 'string', maxLength: 150, description: 'Con qué nombre lo baja, con su extensión. Si no se dice, el que tiene.' },
        },
        required: ['ruta'],
      },
      annotations: { readOnlyHint: true },
      ficheros: ['ruta'],
      perRun: 50,
      repeatable: true,
      run: (call) => this.#deliver(call),
    };
  }

  async open(id: string): Promise<Delivered> {
    const card = ID.test(id) ? await this.#card(id) : null;
    if (!card || this.#expired(card)) throw new JarvisError('NOT_FOUND', `Ese fichero ya no está: se guardan ${KEEP_DAYS} días. Pídeselo otra vez al agente.`, { retryable: false });
    const type = TYPES[card.name.split('.').at(-1)!.toLowerCase()] ?? 'application/octet-stream';
    return { ...card, type, body: createReadStream(join(this.#deps.root, id, 'contenido')) };
  }

  async #deliver(call: ToolCall): Promise<string> {
    const source = await findFile(this.#deps.sshConfig, call);
    // Lo de un chat no se queda en Jarvis (ADR-0011).
    if (source.path.includes(`/${PRIVATE_MEDIA}/`)) throw new Error('Eso vino de WhatsApp y no se guarda en Jarvis. La persona lo puede bajar en la sección WhatsApp, abriendo ese chat.');
    if (source.bytes > MAX_BYTES) throw new Error('Ese fichero pasa de 2 GB.');
    const name = clean(words(call.args['nombre'], 150)) || clean(source.path.split('/').at(-1)!) || 'fichero';
    await this.#makeRoom(source.bytes);
    const folder = join(this.#deps.root, call.id);
    // Se hace aparte y aparece entero: un corte a mitad no deja un enlace a medio fichero.
    const work = `${folder}.part`;
    await rm(work, { recursive: true, force: true });
    await mkdir(work, { recursive: true, mode: 0o700 });
    try {
      const bytes = await this.#copy(source, join(work, 'contenido'), call.signal);
      const card: Card = { name, bytes, runId: call.run.id, createdAt: this.#deps.clock.nowIso() };
      await writeFile(join(work, 'ficha.json'), JSON.stringify(card), { mode: 0o600 });
      await rm(folder, { recursive: true, force: true });
      await rename(work, folder);
    } catch (error) {
      await rm(work, { recursive: true, force: true });
      throw error;
    }
    const url = `/api/files/${call.id}/${encodeURIComponent(name).replace(/[()*'!]/g, (char) => `%${char.charCodeAt(0).toString(16)}`)}`;
    return `Listo. Pon esta línea tal cual en tu respuesta, y ahí le sale el botón para bajarlo:\n\n[${name.replace(/[[\]`*_]/g, ' ')}](${url})\n\nVale ${KEEP_DAYS} días. Es una copia: si cambias el fichero, entrégalo otra vez.`;
  }

  async #copy({ host, path }: Source, target: string, signal: AbortSignal): Promise<number> {
    const child = sshSpawn({ host, command: `cat -- ${shellQuote(path)}`, config: this.#deps.sshConfig });
    child.stdin.on('error', () => undefined).end();
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
    const ended = new Promise<number | null>((resolve) => { child.on('error', () => resolve(null)); child.on('close', resolve); });
    let bytes = 0;
    try {
      await pipeline(child.stdout, async function* (chunks: AsyncIterable<Buffer>) {
        for await (const chunk of chunks) {
          bytes += chunk.length;
          if (bytes > MAX_BYTES) throw new Error('Ese fichero pasa de 2 GB.');
          yield chunk;
        }
      }, createWriteStream(target, { mode: 0o600 }), { signal });
    } catch (error) {
      child.kill('SIGKILL');
      throw error;
    }
    const code = await ended;
    if (code !== 0) throw new Error(`No se pudo copiar el fichero (${host}): ${sshFailureReason({ code, stderr })}`);
    return bytes;
  }

  /** Se va lo caducado y, si aun así no cabe, lo más viejo. */
  async #makeRoom(wanted: number): Promise<void> {
    const { root } = this.#deps;
    await mkdir(root, { recursive: true, mode: 0o700 });
    const all = (await Promise.all((await readdir(root)).filter((id) => ID.test(id)).map(async (id) => ({ id, card: await this.#card(id) }))))
      .sort((a, b) => (b.card?.createdAt ?? '').localeCompare(a.card?.createdAt ?? ''));
    let used = wanted;
    for (const { id, card } of all) {
      used += card?.bytes ?? 0;
      if (!card || this.#expired(card) || used > QUOTA_BYTES) await rm(join(root, id), { recursive: true, force: true });
    }
  }

  #expired(card: Card): boolean { return this.#deps.clock.nowMs() - Date.parse(card.createdAt) > KEEP_DAYS * 24 * 3600_000; }

  async #card(id: string): Promise<Card | null> {
    try { return JSON.parse(await readFile(join(this.#deps.root, id, 'ficha.json'), 'utf8')) as Card; } catch { return null; }
  }
}

/** Una etiqueta, nunca una ruta. */
// eslint-disable-next-line no-control-regex
const clean = (name: string): string => name.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069/\\]/g, ' ').replace(/\s+/g, ' ').trim();
