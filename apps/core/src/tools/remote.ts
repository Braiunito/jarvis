/** Lo poco que las herramientas hacen en la máquina de un trabajo: un comando corto o dejar un fichero. */
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { shellQuote, sshExec, sshFailureReason, sshSpawn, type SshConfig } from '@jarvis/agent-adapters';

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
