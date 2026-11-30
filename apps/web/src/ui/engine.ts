/**
 * Con qué modelo y effort está trabajando una sesión ahora.
 *
 * Hay dos testigos: los trabajos de Jarvis, que lo saben en cuanto el agente habla, y el índice,
 * que lee el transcript de la máquina y por eso incluye lo hecho desde la terminal pero llega con
 * retraso. Gana el trabajo en marcha; si no hay, el más reciente de los dos. Los dos datos salen
 * siempre del mismo testigo: un effort de otro modelo sería un dato falso.
 */
import type { Run, TranscriptMessage } from '@jarvis/contracts';
import { isRunLive, runEffort, runModel } from './labels.js';

export interface Engine {
  model: string | null;
  effort: string | null;
}

export function currentEngine(
  transcript: { model?: string | null; effort?: string | null; messages?: TranscriptMessage[] } | undefined,
  runs: Run[],
): Engine {
  const newest = [...runs]
    .filter((run) => !run.steeredIntoRunId && run.status !== 'queued' && (runModel(run) || runEffort(run)))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const live = newest.find((run) => isRunLive(run.status));
  const indexed: Engine = { model: transcript?.model ?? null, effort: transcript?.effort ?? null };
  const last = live ?? newest[0];
  if (!last) return indexed;
  const own: Engine = { model: runModel(last), effort: runEffort(last) };
  const lastSeen = [...(transcript?.messages ?? [])].reverse().find((message) => message.at)?.at;
  const runIsNewer = !lastSeen || !last.finishedAt || Date.parse(last.finishedAt) + 60_000 >= Date.parse(lastSeen);
  if (!live && !runIsNewer && (indexed.model || indexed.effort)) return indexed;
  // Lo que al trabajo le falte lo completa el índice sólo si habla del mismo modelo.
  const same = !own.model || own.model === indexed.model;
  return {
    model: own.model ?? indexed.model,
    effort: own.effort ?? (same ? indexed.effort : null),
  };
}
