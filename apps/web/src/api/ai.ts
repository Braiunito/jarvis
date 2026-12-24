/**
 * La IA de la casa, desde el navegador.
 *
 * Lo que se le pide tarda entre unos segundos y un par de minutos. Por eso la tarea no es de la hoja que
 * la lanzó: vive aquí, en un hueco con nombre, y se sigue aunque se cierre la hoja o se cambie de
 * pantalla. Al volver está por donde iba, o con su resultado.
 */
import { useSyncExternalStore } from 'react';
import { useMutation, useQuery, useQueryClient, type QueryClient, type UseQueryResult } from '@tanstack/react-query';
import type { AiJob, AiSettings, AiState } from '@jarvis/contracts';
import { get, post, put } from './client.js';
import { keys } from './queries.js';

const POLL_MS = 900;
const reason = (error: unknown): string => (error instanceof Error && error.message ? error.message : 'No se pudo preguntar a la IA.');
const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Lo que se le puede pedir: por su nombre, o la ruta entera de otra sección que también la usa. */
export type AiPath = 'names' | 'search' | 'polish' | 'quick' | `/api/whatsapp/${string}`;

/** Lanza una tarea y la sigue hasta que acaba. Un corte de red no la da por perdida: se vuelve a preguntar. */
export async function runAi(path: AiPath, body: object, onJob: (job: AiJob) => void = () => {}): Promise<AiJob> {
  const own = path.startsWith('/');
  const jobs = own ? '/api/whatsapp/jobs' : '/api/ai/jobs';
  const { id } = await post<{ id: string }>(own ? path : `/api/ai/${path}`, body);
  for (let failures = 0; ;) {
    await pause(POLL_MS);
    try {
      const { job } = await get<{ job: AiJob }>(`${jobs}/${encodeURIComponent(id)}`);
      failures = 0;
      onJob(job);
      if (job.status !== 'running') return job;
    } catch (error) {
      failures += 1;
      if (failures >= 5 || (error as { status?: number }).status === 404) throw error;
    }
  }
}

// ---- los huecos --------------------------------------------------------------------

export interface AiTask {
  running: boolean;
  job: AiJob | null;
  error: string | null;
  /** Lo que se escribió para pedirla, para volver a enseñarlo. */
  asked: string;
}

const NONE: AiTask = { running: false, job: null, error: null, asked: '' };
const tasks = new Map<string, AiTask>();
const listeners = new Set<() => void>();
const keep = (slot: string, task: AiTask): void => {
  tasks.set(slot, task);
  for (const listener of listeners) listener();
};
/** Para las pruebas: cada una empieza sin tareas de la anterior. */
export const forgetAiTasks = (): void => { tasks.clear(); for (const listener of listeners) listener(); };

const refreshNames = (client: QueryClient): void => {
  for (const queryKey of [['sessions'], keys.workspaces, ['workspace'], keys.runs, ['run']]) void client.invalidateQueries({ queryKey });
};

export function useAiTask(slot: string): AiTask & {
  start: (path: AiPath, body: object, asked?: string) => void;
  undo: () => void;
  clear: () => void;
} {
  const client = useQueryClient();
  const task = useSyncExternalStore((listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; }, () => tasks.get(slot) ?? NONE);
  return {
    ...task,
    start: (path, body, asked = '') => {
      if (tasks.get(slot)?.running) return;
      const mine: AiTask = { running: true, job: null, error: null, asked };
      keep(slot, mine);
      const update = (patch: Partial<AiTask>): void => keep(slot, { ...tasks.get(slot)!, ...patch });
      void runAi(path, body, (job) => update({ job })).then(
        (job) => update({ running: false, job, error: job.status === 'failed' ? job.error ?? 'No se pudo.' : null }),
        (error: unknown) => update({ running: false, error: reason(error) }),
      ).finally(() => { if (path === 'names') refreshNames(client); });
    },
    undo: () => {
      const { job } = tasks.get(slot) ?? NONE;
      if (!job) return;
      post<{ job: AiJob }>(`/api/ai/jobs/${encodeURIComponent(job.id)}/undo`).then(
        (result) => { keep(slot, { ...NONE, job: result.job }); refreshNames(client); },
        (error: unknown) => keep(slot, { ...tasks.get(slot)!, error: reason(error) }),
      );
    },
    clear: () => { if (!tasks.get(slot)?.running) keep(slot, NONE); },
  };
}

// ---- con quién ---------------------------------------------------------------------

const KEY = ['ai'] as const;

export const useAi = (enabled = true): UseQueryResult<AiState> => useQuery({ queryKey: KEY, queryFn: () => get<AiState>('/api/ai'), staleTime: 60_000, enabled });

export function useSaveAiSettings() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (patch: Partial<AiSettings>) => put<{ settings: AiSettings }>('/api/ai/settings', patch),
    // Se ve elegido al tocarlo; si el servidor no lo acepta, vuelve a lo que tenga.
    onMutate: (patch) => client.setQueryData<AiState>(KEY, (state) => (state ? { ...state, settings: { ...state.settings, ...patch } } : state)),
    onSettled: () => client.invalidateQueries({ queryKey: KEY }),
  });
}
