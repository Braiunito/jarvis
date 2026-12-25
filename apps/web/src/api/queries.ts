/**
 * Los datos del servidor viven en TanStack Query, no en un store propio.
 *
 * Los defaults se fijan por dominio a propósito: una consola operativa no puede aceptar «todo es
 * stale al instante y se refresca al enfocar la ventana» para cosas que cuestan un SSH.
 */
import { useEffect, useRef } from 'react';
import {
  queryOptions, useInfiniteQuery, useMutation, useQuery, useQueryClient, type QueryClient, type UseQueryResult,
} from '@tanstack/react-query';
import type {
  Alert, AlertImportance, AlertList, AlertOriginKind, Attachment, CreateRunRequest, Draft, Health, MediaView, HostCapabilities, ModelCatalog, PushDevice, PushStatus, PushSubscriptionRequest, Run, RunEvent, SessionSearchResult, SessionSummary, TargetPlan, TerminalSession, TranscriptMessage, UsageSnapshot, Workspace,
} from '@jarvis/contracts';
import { isRunLive } from '../ui/labels.js';
import { api, ApiError, get, post, put } from './client.js';
import { uploadAttachment } from './upload.js';

export interface MetricsSnapshot {
  window: { hours: number; from: string; to: string };
  runs: {
    total: number;
    previousTotal: number;
    deltaPercent: number | null;
    active: number;
    needsAttention: number;
    byProvider: Array<{ provider: string; runs: number; percent: number }>;
    byStatus: Array<{ status: string; runs: number }>;
    totalDurationMs: number;
    medianDurationMs: number | null;
    buckets: Array<{ at: string; runs: number; failed: number }>;
  };
  workspaces: { total: number; openedInWindow: number };
  /** La ventana de cuota más apretada de cada cuenta, sin tocar la red. */
  usage?: Array<{
    provider: string;
    executionHost: string;
    plan: string | null;
    label: string;
    remainingPercent: number;
    resetsAt: string | null;
    fetchedAt: string;
    stale: boolean;
  }>;
  /**
   * Terminales interactivas abiertas en la flota.
   *
   * Es lo último que se sabe, con su marca: contar de verdad cuesta una conexión por máquina, así
   * que el core lo cachea. Con `at` en null no se ha contado nunca todavía —y ahí es mejor no
   * pintar nada que pintar un cero que no es cierto.
   */
  terminals?: { open: number; byHost: Array<{ host: string; open: number }>; at: string | null; stale: boolean };
}

export const keys = {
  health: ['health'] as const,
  hosts: ['hosts'] as const,
  sessions: (query: SessionQuery) => ['sessions', query] as const,
  workspaces: ['workspaces'] as const,
  workspace: (id: string) => ['workspace', id] as const,
  target: (id: string, profile: string) => ['target', id, profile] as const,
  transcript: (host: string, provider: string, sessionId: string) => ['transcript', host, provider, sessionId] as const,
  run: (id: string) => ['run', id] as const,
  runEvents: (id: string) => ['run-events', id] as const,
  runs: ['runs'] as const,
  usage: (workspaceId: string) => ['usage', workspaceId] as const,
  terminals: (host: string) => ['terminals', host] as const,
  metrics: (hours: number) => ['metrics', hours] as const,
  models: ['models'] as const,
  /** Todo lo de alertas cuelga de `['alerts']`, para invalidarlo de una vez cuando llega una. */
  alerts: ['alerts'] as const,
  alertBadge: ['alerts', 'badge'] as const,
  alertList: (filter: AlertFilter) => ['alerts', 'list', filter] as const,
  push: ['alerts', 'push'] as const,
};

export interface SessionQuery {
  q?: string;
  host?: string;
  provider?: string;
}

export interface WorkspaceDetail {
  workspace: Workspace;
  draft: Draft;
  runs: Run[];
  attachments: Attachment[];
  /** El core está poniéndole nombre a esto ahora mismo. Ver `useWorkspace`. */
  titlePending?: boolean;
}

const search = (query: SessionQuery): string => {
  const params = new URLSearchParams();
  if (query.q) params.set('q', query.q);
  if (query.host) params.set('host', query.host);
  if (query.provider) params.set('provider', query.provider);
  return params.toString() ? `?${params.toString()}` : '';
};

/** Salud: cambia sola y se mira a menudo, pero sondear hosts cuesta un SSH por host. */
export const useHealth = (): UseQueryResult<Health> => useQuery({
  queryKey: keys.health,
  queryFn: () => get<Health>('/api/health'),
  staleTime: 15_000,
  refetchInterval: 60_000,
  retry: 1,
});

/**
 * La flota, para pintar selectores: lo último que se sabe, sin esperar a un sondeo.
 *
 * `probe` la convierte en la consulta cara —una conexión SSH por host— que sólo tiene sentido en
 * la pantalla de Salud.
 */
/**
 * Los agregados del panel.
 *
 * Se piden al servidor y no se calculan aquí: el navegador sólo tiene la última página de runs, y
 * de ahí no sale una comparación con el periodo anterior que se pueda creer.
 */
export const useMetrics = (hours = 24): UseQueryResult<MetricsSnapshot> => useQuery({
  queryKey: keys.metrics(hours),
  queryFn: () => get<MetricsSnapshot>(`/api/metrics?hours=${hours}`),
  staleTime: 20_000,
  refetchInterval: 60_000,
});

export const useHosts = (
  { probe = false, enabled = true }: { probe?: boolean; enabled?: boolean } = {},
): UseQueryResult<{ hosts: HostCapabilities[]; bastionHost: string; probed: boolean }> => useQuery({
  queryKey: [...keys.hosts, probe] as const,
  queryFn: () => get<{ hosts: HostCapabilities[]; bastionHost: string; probed: boolean }>(
    `/api/hosts${probe ? '?probe=1' : ''}`,
  ),
  staleTime: probe ? 30_000 : 5 * 60_000,
  enabled,
});

/**
 * Buscar sesiones no cambia nada y puede devolver datos viejos: es preferible enseñarlos fechados
 * a dejar la pantalla en blanco mientras el índice se recupera.
 */
export const useSessions = (query: SessionQuery): UseQueryResult<SessionSearchResult> => useQuery({
  queryKey: keys.sessions(query),
  queryFn: () => get<SessionSearchResult>(`/api/sessions${search(query)}`),
  staleTime: 30_000,
  placeholderData: (previous) => previous,
});

/**
 * Los modelos que se pueden elegir al mandar trabajo: los alias de cada CLI y lo que la flota ya
 * ha usado. Cambia cuando se usa uno nuevo, que es raro: no hace falta preguntar a menudo.
 */
export const useModels = (): UseQueryResult<ModelCatalog> => useQuery({
  queryKey: keys.models,
  queryFn: () => get<ModelCatalog>('/api/models'),
  staleTime: 5 * 60_000,
  retry: 0,
});

export const useWorkspaces = (): UseQueryResult<{ workspaces: Workspace[] }> => useQuery({
  queryKey: keys.workspaces,
  queryFn: () => get<{ workspaces: Workspace[] }>('/api/workspaces?limit=25'),
  staleTime: 10_000,
});

/**
 * El detalle del workspace.
 *
 * Abrirlo puede disparar el nombrado automático en el core: cuando el título que traía la sesión
 * es un hash o el preámbulo de una CLI, se sustituye por lo que la persona pidió. Eso tarda unos
 * segundos y ocurre en el servidor, así que mientras `titlePending` esté puesto se vuelve a
 * preguntar; en cuanto llega el nombre, se deja de preguntar. Sin esto habría que recargar para
 * ver el título nuevo.
 */
export const useWorkspace = (id: string | null): UseQueryResult<WorkspaceDetail> => useQuery({
  queryKey: keys.workspace(id ?? 'none'),
  queryFn: () => get<WorkspaceDetail>(`/api/workspaces/${id as string}`),
  enabled: Boolean(id),
  staleTime: 5_000,
  // Con trabajo pendiente se vuelve a preguntar: el flujo en vivo lo cuenta antes, pero si se corta
  // o el trabajo cambia mientras espera su turno, la conversación no puede quedarse en lo de antes.
  refetchInterval: (query) => {
    const live = query.state.data?.runs.filter((run) => isRunLive(run.status)) ?? [];
    if (live.some((run) => run.status !== 'running')) return 2_000;
    return query.state.data?.titlePending ? 4_000 : live.length ? 10_000 : false;
  },
});

export function awaitingTranscriptIndex(workspace: Workspace | undefined, runs: Run[], error: unknown, now = Date.now()): boolean {
  if (!workspace || !(error instanceof ApiError) || error.code !== 'NOT_FOUND'
    || !error.message.startsWith('the index does not know session ')) return false;
  if (workspace.sessionLaunched === false) return true;
  const first = runs.find((run) => run.startsSession);
  const started = first?.startedAt ?? first?.createdAt;
  const age = started ? now - Date.parse(started) : NaN;
  return age >= 0 && age < 5 * 60_000;
}

/** Cuántos mensajes finales se piden al abrir. El core deja leídos los mismos al acabar un trabajo. */
export const TRANSCRIPT_PAGE = 40;

/**
 * La conversación, tal y como está en su máquina.
 *
 * Leerla allí son varios segundos. La primera vez se pide la última lectura que tenga el core, que
 * llega al momento, y en cuanto está en pantalla se pide la de verdad.
 */
export function useTranscript(workspace: Workspace | undefined, runs: Run[] = [], last = TRANSCRIPT_PAGE) {
  const client = useQueryClient();
  const query = useQuery(transcriptQuery(client, workspace, runs, last));
  const { refetch } = query;
  const cachedAt = query.isPlaceholderData ? undefined : query.data?.cachedAt;
  useEffect(() => { if (cachedAt) void refetch(); }, [cachedAt, refetch]);
  return query;
}

const transcriptKey = (workspace: Workspace | undefined, last: number) => (workspace
  ? [...keys.transcript(workspace.ref.host, workspace.ref.provider, workspace.ref.sessionId), last]
  : ['transcript', 'none']);

const transcriptQuery = (client: QueryClient, workspace: Workspace | undefined, runs: Run[], last: number) => queryOptions({
  queryKey: transcriptKey(workspace, last),
  // Al pedir más historia se sigue leyendo la que ya estaba; al cambiar de sesión, no.
  placeholderData: (previous, query) => (workspace && query?.queryKey[3] === workspace.ref.sessionId
    && query.queryKey[1] === workspace.ref.host ? previous : undefined),
  queryFn: () => get<{
    // El tipo del contrato, no una copia a mano: cuando el core añadió `kind` y `label` para
    // distinguir un comando de la CLI de algo que escribió una persona, la copia se quedó vieja.
    messages: TranscriptMessage[];
    truncated: boolean;
    /** Los mensajes que tiene la sesión, que no son los que caben en esta página. */
    messageCount: number | null;
    /**
     * Si esta conversación se puede continuar.
     *
     * Lo afirma el core comprobándolo contra la máquina, no se deduce del número de mensajes: hay
     * sesiones con turnos que no son turnos —un `/comando` y su salida— y no tienen nada que
     * reanudar.
     */
    resumable?: boolean;
    /** El último modelo con el que trabajó la sesión, si el índice lo sabe. */
    model?: string | null;
    effort?: string | null;
    /** Cuándo se leyó, si es una lectura anterior y no la de ahora. */
    cachedAt?: string;
  }>(
    `/api/sessions/transcript?host=${encodeURIComponent(workspace!.ref.host)}`
    + `&provider=${workspace!.ref.provider}&sessionId=${encodeURIComponent(workspace!.ref.sessionId)}&last=${last}${client.getQueryData(transcriptKey(workspace, last)) ? '' : '&cached=1'}`,
  ),
  enabled: Boolean(workspace),
  staleTime: 60_000,
  retry: 0,
  refetchInterval: (query) => awaitingTranscriptIndex(workspace, runs, query.state.error) ? 5_000 : false,
});

/** El destino efectivo. Se pide por perfil porque el perfil puede cambiar la estrategia. */
export const useTarget = (workspaceId: string | null, permissionProfile: string) => useQuery({
  queryKey: keys.target(workspaceId ?? 'none', permissionProfile),
  queryFn: () => get<{ target: TargetPlan }>(`/api/workspaces/${workspaceId as string}/target?permissionProfile=${permissionProfile}`),
  enabled: Boolean(workspaceId),
  staleTime: 60_000,
  retry: 0,
});

export const useRuns = (): UseQueryResult<{ runs: Run[] }> => useQuery({
  queryKey: keys.runs,
  queryFn: () => get<{ runs: Run[] }>('/api/runs?limit=50'),
  staleTime: 3_000,
  refetchInterval: 10_000,
});

/**
 * El historial de Trabajo, tan largo como se haya pedido.
 *
 * Va bajo la misma clave que la lista corta para refrescarse con ella: lo que cambia un trabajo los
 * cambia a los dos.
 */
export const useRunHistory = (limit: number): UseQueryResult<{ runs: Run[] }> => useQuery({
  queryKey: [...keys.runs, 'history', limit] as const,
  queryFn: () => get<{ runs: Run[] }>(`/api/runs?limit=${limit}`),
  staleTime: 3_000,
  refetchInterval: 10_000,
  placeholderData: (previous) => previous,
});

/** Un trabajo con lo que se pidió entero: en las listas `promptPreview` llega recortado. */
export const useRun = (runId: string | null): UseQueryResult<{ run: Run; prompt?: string | null }> => useQuery({
  queryKey: keys.run(runId ?? 'none'),
  queryFn: () => get<{ run: Run; prompt?: string | null }>(`/api/runs/${encodeURIComponent(runId as string)}`),
  enabled: Boolean(runId),
  staleTime: 2_000,
});

/**
 * Cuenta y cuota del agente.
 *
 * El TTL de cinco minutos vive en el servidor, así que preguntar de más no arranca una CLI ni
 * gasta cuota: devuelve el mismo snapshot. Por eso aquí sí se refresca al volver a la ventana —lo
 * que importa es no mirar un número de hace media hora antes de mandar trabajo—, con el intervalo
 * un poco por encima del TTL para no pedir justo en la frontera.
 *
 * OpenCode no publica cuota: preguntar por él es un 400 garantizado, así que ni se pregunta.
 */
export const useUsage = (workspace: Workspace | undefined): UseQueryResult<UsageSnapshot> => {
  const client = useQueryClient();
  const workspaceId = workspace?.id ?? null;
  const enabled = Boolean(workspaceId) && workspace?.ref.provider !== 'opencode';
  const query = useQuery({
    queryKey: keys.usage(workspaceId ?? 'none'),
    queryFn: () => get<UsageSnapshot>(`/api/usage?workspaceId=${workspaceId as string}`),
    enabled,
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000 + 5_000,
    refetchOnWindowFocus: true,
    retry: 0,
  });

  /**
   * El sondeo a medias, reintentado una sola vez.
   *
   * A un Claude recién instalado le sale una pantalla de bienvenida antes de `/usage`, y el primer
   * sondeo vuelve con la cuenta pero sin cuotas. Se reintenta a los diez segundos saltándose el
   * TTL; **una vez**, porque convertir un fallo permanente en un sondeo cada diez segundos sería
   * peor que el hueco que arregla.
   */
  const retried = useRef<string | null>(null);
  const data = query.data;
  useEffect(() => {
    if (!enabled || !workspaceId || !data) return undefined;
    if (data.provider !== 'claude' || data.limits.length > 0) return undefined;
    if (retried.current === workspaceId) return undefined;
    retried.current = workspaceId;
    const timer = window.setTimeout(() => {
      void get<UsageSnapshot>(`/api/usage?workspaceId=${workspaceId}&retryPartial=1`)
        .then((fresh) => client.setQueryData(keys.usage(workspaceId), fresh))
        .catch(() => undefined);
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [client, data, enabled, workspaceId]);

  return query;
};

/**
 * Las sesiones de terminal cambian por acciones que no pasan por esta pestaña —otra persona, un
 * run, uno mismo desde el móvil—, así que al volver a la pantalla se vuelven a pedir. Servir la
 * caché de hace un rato aquí significa enseñar una lista vacía cuando la sesión existe.
 */
export const useTerminals = (host: string | null): UseQueryResult<{ sessions: TerminalSession[] }> => useQuery({
  queryKey: keys.terminals(host ?? 'none'),
  queryFn: () => get<{ sessions: TerminalSession[] }>(`/api/terminal/sessions?host=${encodeURIComponent(host as string)}`),
  enabled: Boolean(host),
  staleTime: 2_000,
  refetchOnMount: 'always',
});

/**
 * Estrenar una sesión.
 *
 * Dos formas que no son la misma cosa: un trabajo deja evidencia y una terminal es un TTY. Y en
 * la primera, el prompt es opcional: sin él se crea el workspace vacío y la primera tarea se
 * escribe en el compositor, como en cualquier otro.
 */
export interface StartSessionResult {
  mode: 'task' | 'terminal';
  workspace: Workspace;
  run?: Run;
  terminal: { name: string; host: string; created: boolean };
}

export function useStartSession() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (input: {
      host: string;
      provider: string;
      mode: 'task' | 'terminal';
      cwd?: string | null;
      permissionProfile?: string;
      prompt?: string;
      model?: string;
      effort?: string;
    }) => post<StartSessionResult>('/api/sessions/new', input),
    onSuccess: (_data, variables) => {
      void client.invalidateQueries({ queryKey: ['sessions'] });
      void client.invalidateQueries({ queryKey: keys.workspaces });
      void client.invalidateQueries({ queryKey: keys.runs });
      void client.invalidateQueries({ queryKey: keys.terminals(variables.host) });
      void client.invalidateQueries({ queryKey: ['metrics'] });
    },
  });
}

export function useOpenWorkspace() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { ref: { host: string; provider: string; sessionId: string }; cwd?: string | null; title?: string | null }) =>
      post<{ workspace: Workspace; created: boolean }>('/api/workspaces', input),
    onSuccess: ({ workspace }) => {
      void client.invalidateQueries({ queryKey: keys.workspaces });
      // La lista ya pintada aprende que esta sesión se conoce, sin esperar a pedirla otra vez.
      client.setQueriesData<{ sessions: SessionSummary[] }>({ queryKey: ['sessions'] }, (known) => known && {
        ...known,
        sessions: known.sessions.map((session) => (session.workspaceId || session.ref.sessionId !== workspace.ref.sessionId || session.ref.host !== workspace.ref.host || session.ref.provider !== workspace.ref.provider
          ? session : { ...session, workspaceId: workspace.id })),
      });
    },
  });
}

/** El nombre que pone una persona: a partir de ahí, el automático no vuelve a tocarlo. */
export function useRenameWorkspace(workspaceId: string | null) {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (title: string) => put<{ workspace: Workspace }>(`/api/workspaces/${workspaceId as string}/title`, { title }),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.workspace(workspaceId ?? 'none') });
      void client.invalidateQueries({ queryKey: keys.workspaces });
    },
  });
}

export function useSaveDraft(workspaceId: string | null) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: (input: { body: string; expectedVersion: number }) =>
      put<Draft>(`/api/workspaces/${workspaceId as string}/draft`, input),
    onSuccess: (draft) => {
      client.setQueryData(keys.workspace(workspaceId ?? 'none'), (previous: WorkspaceDetail | undefined) =>
        previous ? { ...previous, draft } : previous);
    },
    // Escrito también en otro sitio: se pregunta por la versión de allí para que el próximo guardado valga.
    onError: () => { void client.invalidateQueries({ queryKey: keys.workspace(workspaceId ?? 'none') }); },
  });
}

/** Lo que se vio y se escuchó en un vídeo o un audio. Una vez hecho no cambia. */
export const useMedia = (id: string, enabled: boolean): UseQueryResult<{ media: MediaView }> => useQuery({
  queryKey: ['media', id],
  queryFn: () => get<{ media: MediaView }>(`/api/media/${id}`),
  enabled,
  staleTime: Infinity,
  retry: 1,
});

/** Subir un fichero para que el agente lo lea. Va en crudo, directo a la máquina que lo va a usar. */
export function useUploadAttachment(workspaceId: string | null) {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (input: { file: File; onProgress?: (fraction: number) => void; signal?: AbortSignal }) =>
      uploadAttachment(workspaceId as string, input.file, input.onProgress, input.signal),
    onSuccess: ({ attachment }) => {
      client.setQueryData(keys.workspace(workspaceId ?? 'none'), (previous: WorkspaceDetail | undefined) =>
        (previous && !previous.attachments.some((other) => other.id === attachment.id)
          ? { ...previous, attachments: [...previous.attachments, attachment] } : previous));
    },
  });
}

export function useCreateRun(workspaceId: string | null) {
  const client = useQueryClient();
  return useMutation({
    // Nunca se reintenta sola una mutación con efectos: la clave de idempotencia la pone quien
    // llama, y sólo entonces repetir es seguro.
    retry: 0,
    mutationFn: (input: { prompt: string; permissionProfile: string; idempotencyKey: string; attachmentIds?: string[]; model?: string; effort?: string; media?: boolean; timeZone?: string; whatsapp?: CreateRunRequest['whatsapp']; use?: CreateRunRequest['use'] }) =>
      post<{ run: Run; target: TargetPlan; replayed: boolean }>('/api/runs', { workspaceId, ...input }),
    onSuccess: (data, variables) => {
      // El mensaje se ve en el hilo en cuanto el servidor lo tiene, sin esperar a volver a pedirlo.
      client.setQueryData(keys.workspace(workspaceId ?? 'none'), (previous: WorkspaceDetail | undefined) =>
        (previous && data?.run && !previous.runs.some((other) => other.id === data.run.id)
          ? { ...previous, runs: [data.run, ...previous.runs] } : previous));
      void client.invalidateQueries({ queryKey: keys.runs });
      // Un modelo escrito a mano pasa a ser de los usados: que aparezca la próxima vez.
      if (variables.model) void client.invalidateQueries({ queryKey: keys.models });
      void client.invalidateQueries({ queryKey: ['metrics'] });
      void client.invalidateQueries({ queryKey: keys.workspace(workspaceId ?? 'none') });
    },
  });
}

/**
 * Abrir (o retomar) una terminal.
 *
 * Es una mutación y no una llamada suelta porque **cambia lo que hay en la máquina**: si la lista
 * de sesiones no se entera, enseña el mundo de hace un rato. Eso pasaba: abrías una terminal,
 * volvías a la pantalla y la lista seguía diciendo que no había ninguna.
 */
export function useOpenTerminal() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (input: {
      host: string;
      provider: string;
      sessionId?: string | null;
      /**
       * De dónde sacar la carpeta.
       *
       * El `cwd` no viaja desde el navegador a propósito: es la parte más delicada de abrir una
       * terminal. Si llegara mal, alguien se pone a editar los ficheros equivocados creyendo que
       * está donde debe —y en una terminal viva eso no lo ve nadie hasta que es tarde—. Se manda
       * el workspace y lo resuelve el core, que es quien sabe.
       */
      workspaceId?: string | null;
      permissionProfile?: string;
    }) =>
      post<{ name: string; host: string; created: boolean }>('/api/terminal/open', {
        host: input.host,
        provider: input.provider,
        sessionId: input.sessionId ?? null,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        ...(input.permissionProfile ? { permissionProfile: input.permissionProfile } : {}),
      }),
    onSuccess: (_data, variables) => {
      void client.invalidateQueries({ queryKey: keys.terminals(variables.host) });
      // El contador del carril vive en `metrics`: sin esto, abres una terminal y el número sigue
      // diciendo lo de antes hasta el siguiente sondeo.
      void client.invalidateQueries({ queryKey: ['metrics'] });
    },
  });
}

/**
 * Destruir una terminal.
 *
 * Es lo contrario de salir de la pantalla: salir no mata nada —la tmux sigue viva al otro lado—,
 * y esto sí. Por eso es una acción aparte, con su confirmación, y no un efecto de navegar.
 */
export function useDestroyTerminal() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: ({ host, name }: { host: string; name: string }) =>
      post<{ ok: true }>('/api/terminal/destroy', { host, name }),
    onSuccess: (_data, variables) => {
      void client.invalidateQueries({ queryKey: keys.terminals(variables.host) });
      // Destruir mueve el contador del core en el acto; pedir de nuevo las métricas hace que el
      // carril vea ese cero ahora, en vez de conservar el badge anterior en su caché.
      void client.invalidateQueries({ queryKey: ['metrics'] });
    },
  });
}

/**
 * Dar por visto un trabajo que reclamaba atención.
 *
 * No cambia su estado: sigue fallido, con sus eventos y su evidencia. Lo único que cambia es que
 * deja de contar en «requieren atención», que es lo que hacía que el aviso se quedara encendido
 * para siempre por cuatro fallos de la semana pasada.
 */
export function useAcknowledgeRun() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (runId: string | null) =>
      post<{ acknowledged: number }>(runId ? `/api/runs/${runId}/ack` : '/api/runs/ack'),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.runs });
      void client.invalidateQueries({ queryKey: ['metrics'] });
      void client.invalidateQueries({ queryKey: ['run'] });
    },
  });
}

export function useCancelRun() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (runId: string) => post<{ run: Run }>(`/api/runs/${runId}/cancel`),
    onSuccess: ({ run }) => {
      client.setQueryData(keys.run(run.id), { run });
      void client.invalidateQueries({ queryKey: keys.runs });
      void client.invalidateQueries({ queryKey: ['metrics'] });
    },
  });
}

/** Sacar un mensaje de la cola: dentro del turno en marcha, o parándolo. */
export function useSendNow() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (input: { runId: string; mode: 'inject' | 'interrupt' }) =>
      post<{ run: Run }>(`/api/runs/${input.runId}/send-now`, { mode: input.mode }),
    onSettled: () => {
      void client.invalidateQueries({ queryKey: keys.runs });
      void client.invalidateQueries({ queryKey: ['workspace'] });
    },
  });
}

export function useRetryRun() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (runId: string) => post<{ run: Run }>(`/api/runs/${runId}/retry`),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.runs });
      void client.invalidateQueries({ queryKey: ['metrics'] });
    },
  });
}

// ---- alertas ---------------------------------------------------------------

export interface AlertFilter {
  importance?: AlertImportance[];
  kind?: AlertOriginKind;
  host?: string;
  unread?: boolean;
  q?: string;
}

const ALERT_PAGE = 50;

const alertSearch = (filter: AlertFilter, extra: Record<string, string> = {}): string => {
  const params = new URLSearchParams(extra);
  if (filter.importance?.length) params.set('importance', filter.importance.join(','));
  if (filter.kind) params.set('kind', filter.kind);
  if (filter.host) params.set('host', filter.host);
  if (filter.unread) params.set('unread', '1');
  if (filter.q?.trim()) params.set('q', filter.q.trim());
  return `?${params.toString()}`;
};

/**
 * El contador de la campana: sólo cuántas sin leer y la más grave.
 *
 * Se pide una alerta y no la lista, porque esto se sondea en todas las pantallas. Cada 30 s es
 * para quien no tiene el push activado; con push, el worker avisa a la ventana en el momento y
 * esto se invalida antes.
 */
export const useAlertBadge = (): UseQueryResult<AlertList> => useQuery({
  queryKey: keys.alertBadge,
  queryFn: () => get<AlertList>('/api/alerts?limit=1'),
  staleTime: 10_000,
  refetchInterval: 30_000,
  retry: 1,
});

/** La lista, por páginas hacia atrás en el tiempo: la siguiente empieza antes de la última vista. */
export function useAlerts(filter: AlertFilter) {
  return useInfiniteQuery({
    queryKey: keys.alertList(filter),
    queryFn: ({ pageParam }) => get<AlertList>(`/api/alerts${alertSearch(filter, {
      limit: String(ALERT_PAGE),
      ...(pageParam ? { before: pageParam } : {}),
    })}`),
    initialPageParam: null as string | null,
    getNextPageParam: (last) =>
      // La bandeja se ordena por el último movimiento de cada alerta, y la página sigue ese orden.
      last.alerts.length >= ALERT_PAGE ? (last.alerts.at(-1)?.updatedAt ?? last.alerts.at(-1)?.createdAt) ?? null : null,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

/** Lo último, para el desplegable de la campana: sólo se pide mientras está abierto. */
export const useAlertPreview = (enabled: boolean): UseQueryResult<AlertList> => useQuery({
  queryKey: ['alerts', 'preview'],
  queryFn: () => get<AlertList>('/api/alerts?limit=6'),
  enabled,
  staleTime: 5_000,
});

/** Una alerta concreta: la que abre un enlace `/alerts/<id>` aunque no esté en la página cargada. */
export const useAlert = (id: string | null): UseQueryResult<Alert> => useQuery({
  queryKey: ['alerts', 'one', id],
  queryFn: () => get<Alert>(`/api/alerts/${encodeURIComponent(id ?? '')}`),
  enabled: Boolean(id),
  retry: 0,
});

export function useClearReadAlerts() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: () => post<{ removed: number }>('/api/alerts/clear', {}),
    onSuccess: () => { void client.invalidateQueries({ queryKey: keys.alerts }); },
  });
}

export function useMarkAlertsRead() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (request: { ids: string[] } | { all: true }) =>
      post<{ updated: number }>('/api/alerts/read', request),
    onSuccess: () => { void client.invalidateQueries({ queryKey: keys.alerts }); },
  });
}

export function useDeleteAlert() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (id: string) => api<void>(`/api/alerts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: keys.alerts }); },
  });
}

/** La clave pública del core y los dispositivos que ya reciben. */
export const usePushStatus = (): UseQueryResult<PushStatus> => useQuery({
  queryKey: keys.push,
  queryFn: () => get<PushStatus>('/api/alerts/push'),
  staleTime: 60_000,
});

export function useSavePushSubscription() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (request: PushSubscriptionRequest) => post<PushDevice>('/api/alerts/push/subscriptions', request),
    onSuccess: () => { void client.invalidateQueries({ queryKey: keys.push }); },
  });
}

export function useRemovePushDevice() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: (target: { endpoint: string } | { id: string }) =>
      post<void>('/api/alerts/push/unsubscribe', target),
    onSuccess: () => { void client.invalidateQueries({ queryKey: keys.push }); },
  });
}

export function useSendTestAlert() {
  const client = useQueryClient();
  return useMutation({
    retry: 0,
    mutationFn: () => post<Alert>('/api/alerts/push/test'),
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: keys.alerts });
    },
  });
}

export type { Run, RunEvent, Workspace };
