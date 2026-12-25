/** Lo poco que las herramientas hacen en la máquina de un trabajo: un comando corto o dejar un fichero. */
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { shellQuote, sshExec, sshFailureReason, sshSpawn, type SshConfig } from '@jarvis/agent-adapters';
import { words, type ToolCall } from './service.js';

export async function remoteSh(config: SshConfig, host: string, command: string, signal: AbortSignal, input?: string): Promise<string> {
  signal.throwIfAborted();
  const result = await sshExec({ host, command, config }, { timeoutMs: 60_000, ...(input === undefined ? {} : { input }) });
  if (result.code !== 0) throw new Error(`${host}: ${sshFailureReason(result)}`);
  return result.stdout.trim();
}

/** Deja `source` en `path`, en una carpeta sólo para quien corre el trabajo. */
export async function remotePut(config: SshConfig, host: string, path: string, source: Readable, signal: AbortSignal): Promise<void> {
  const folder = path.slice(0, path.lastIndexOf('/'));
  const child = sshSpawn({ host, command: `umask 077; mkdir -p -- ${shellQuote(folder)} && cat > ${shellQuote(path)}`, config });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4000); });
  child.stdout.resume();
  const ended = new Promise<number | null>((resolve) => { child.on('error', () => resolve(null)); child.on('close', resolve); });
  try {
    await pipeline(source, child.stdin, { signal });
  } catch (error) {
    child.kill('SIGKILL');
    throw error;
  }
  const code = await ended;
  if (code !== 0) throw new Error(`${host}: ${sshFailureReason({ code, stderr })}`);
}

/** Dónde está de verdad un fichero, que no siempre es donde corre el agente. */
export interface Source { host: string; path: string; bytes: number }

/**
 * El fichero de `ruta`, esté en la máquina del agente o en aquella sobre la que trabaja.
 *
 * Un agente del bastión que trabaja sobre otra máquina por SSH habla de las rutas de allí, así que se
 * mira primero allí. Lo que sólo está aquí —un adjunto, algo que bajó— se encuentra después.
 */
export async function findFile(config: SshConfig, { run, args, files, signal }: ToolCall): Promise<Source> {
  const asked = words(args['ruta'], 4096);
  if (!asked) throw new Error('Falta la ruta del fichero.');
  if (run.workHost !== run.executionHost) {
    const command = `f=${shellQuote(asked)}; case "$f" in '~/'*) f="$HOME/\${f#??}";; /*) ;; *) f=${run.cwd ? shellQuote(run.cwd) : '"$HOME"'}/"$f";; esac; `
      + 'if [ -f "$f" ] && [ -r "$f" ]; then wc -c < "$f"; printf "%s\\n" "$f"; fi';
    const [bytes = '', path = ''] = (await remoteSh(config, run.workHost, command, signal)).split('\n');
    if (path.startsWith('/')) return { host: run.workHost, path, bytes: Number(bytes) || 0 };
  }
  const here = files['ruta'];
  if (here && here.bytes !== null) return { host: run.executionHost, path: here.ruta, bytes: here.bytes };
  throw new Error(`No encuentro ese fichero, o no se puede leer: ${here?.ruta ?? asked}${run.workHost === run.executionHost ? '' : ` (busqué en ${run.workHost} y en ${run.executionHost})`}`);
}
