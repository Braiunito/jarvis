/**
 * `RunService`: el único sitio donde un run cambia de estado.
 *
 * Ninguna ruta escribe `status` directamente. Una transición fuera de la tabla de
 * `RUN_TRANSITIONS` es un fallo de programación, no un «best effort», y se trata como tal.
 *
 * La regla que hace esto recuperable: el core confirma intención y estado en SQLite; el host
 * confirma proceso y salida en el spool. Ante duda sobre si un comando con efectos ocurrió,
 * fallar con evidencia es preferible a duplicarlo.
 */
import { createHash } from 'node:crypto';
import type {
  AgentEvent, CreateRunRequest, PermissionProfile, Provider, Run, RunEvent, RunEventType, RunStatus,
  TargetPlan, UserIdentity, Workspace,
} from '@jarvis/contracts';
import { canTransition, canInject, hideChatName, hidePrivate, hidePrivateIn, isEffortFor, isModelId, isTerminalStatus, JarvisError, PERMISSION_PROFILES } from '@jarvis/contracts';
import {
  BRIDGE_SCRIPT, explainResumeFailure, getAdapter, readsServerInstructions, remoteScript, resolveTarget, strategyPreamble, tmuxRunName, toolLaunch,
  type BridgeRequest, type CapabilityCache, type RunnerMeta, type SshConfig,
} from '@jarvis/agent-adapters';
import type { Clock } from '../platform/clock.js';
import { newRunId } from '../platform/ids.js';
import { resolveSpoolRoot, spoolRootOf } from './spool.js';
import type { AuditLog } from '../platform/audit.js';
import type { WorkspaceService } from '../workspaces/use-cases.js';
import type { RunEventBus } from './events-bus.js';
import type { EventInput, RunRepository } from './repository.js';
import type { RemoteRunner } from './remote-runner.js';
import type { AttachmentService } from '../attachments/service.js';
import { mediaPrompt, type MediaService } from '../media/service.js';
import { askedToolsPrompt, readAskedTools, storedAskedTools } from '../tools/asked.js';
import { promptInstructions } from '../tools/instructions.js';
import type { ToolService } from '../tools/service.js';
import type { WhatsappAgentTools } from '../whatsapp/agent-tools.js';
import { DELEGATE_TIMEOUT_MS, delegatedPrompt, mirrored, taskEvent, type Delegation } from './delegate.js';

export interface RunServiceDeps {
  repository: RunRepository;
  runner: RemoteRunner;
  workspaces: WorkspaceService;
  capabilities: CapabilityCache;
  bus: RunEventBus;
  audit: AuditLog;
  clock: Clock;
  sshConfig: SshConfig;
  attachments?: AttachmentService;
  /** Lo que Jarvis hace por sus agentes cuando se lo piden (TOOLS-01). */
  tools?: ToolService;
  media?: Pick<MediaService, 'available'>;
  /** Qué chats deja leer la persona en cada mensaje (ADR-0011). */
  whatsapp?: Pick<WhatsappAgentTools, 'allow' | 'prompt'>;
  /**
   * Encuentra el directorio de una sesión cuyo workspace no lo sabe (TEC-11). Opcional: sin él
   * todo sigue funcionando, sólo que una sesión sin `cwd` volverá a fallar con «no encuentro esa
   * conversación» en vez de arreglarse sola.
   */
  cwd?: { resolve(ref: { host: string; provider: Provider; sessionId: string }): Promise<{ cwd: string; source: 'index' | 'derived'; alsoMatched: string[] } | null> };
  limits: {
    maxConcurrentRuns: number;
    defaultPermissionProfile: PermissionProfile;
    allowYolo: boolean;
    runTimeoutMs: number;
    maxToolOutputBytes: number;
    maxEventTextBytes: number;
    remotePath: string;
    /** Raíz del spool tal como se configuró; puede venir con `$HOME` sin expandir. */
    spoolRoot: string;
  };
}

const TRUNCATED_PREFIX = '[earlier output omitted]\n';

/** Recorta por el final conservando lo último, que es lo que se estaba leyendo. */
function boundedTail(value: string, maxBytes: number): { text: string; truncated: boolean; originalBytes: number } {
  const originalBytes = Buffer.byteLength(value, 'utf8');
  if (originalBytes <= maxBytes) return { text: value, truncated: false, originalBytes };
  const room = Math.max(0, maxBytes - Buffer.byteLength(TRUNCATED_PREFIX, 'utf8'));
  let tail = value.slice(-room);
  while (tail && Buffer.byteLength(tail, 'utf8') > room) {
    tail = tail.slice(Math.max(1, Math.ceil(tail.length * 0.05)));
  }
  return { text: `${TRUNCATED_PREFIX}${tail}`, truncated: true, originalBytes };
}

export class RunService {
  readonly #deps: RunServiceDeps;
  /** Runs cuya sesión ya se dio por estrenada: evita repetir la escritura en cada sondeo. */
  readonly #launched = new Set<string>();

  /**
   * Qué hacer cuando un run llega a estado terminal.
   *
   * Es un gancho y no una dependencia porque lo que cuelga de aquí es accesorio —poner nombre al
   * workspace, por ejemplo—: si falla, el run ya terminó igual y nadie debería enterarse.
   */
  onRunFinished: ((run: Run, prompt: string) => void) | null = null;

  /** Un trabajo que se queda esperando una respuesta o un permiso de la persona. Mismo trato de gancho. */
  onRunWaiting: ((run: Run, prompt: string) => void) | null = null;

  /**
   * Lo que el agente contó sobre la cuota de su cuenta mientras trabajaba.
   *
   * Mismo trato de gancho accesorio: llega dentro del stream de un trabajo y no puede afectarlo.
   */
  onQuota: ((quota: {
    provider: Provider;
    executionHost: string;
    windows: Array<{ label: string; utilization: number; resetsAt?: number | null }>;
  }) => void) | null = null;

  constructor(deps: RunServiceDeps) {
    this.#deps = deps;
  }

  get repository(): RunRepository { return this.#deps.repository; }
  get bus(): RunEventBus { return this.#deps.bus; }

  // ---- consulta -----------------------------------------------------------

  find(runId: string): Run | null { return this.#deps.repository.find(runId); }

  require(runId: string): Run {
    const run = this.find(runId);
    if (!run) throw new JarvisError('NOT_FOUND', `unknown run ${runId}`, { scope: { runId } });
    return run;
  }

  /** Lo que se escribió, entero: sin los preámbulos que el core le añade al agente. */
  promptOf(runId: string): string | null {
    return this.#deps.repository.row(runId)?.prompt ?? null;
  }

  events(runId: string, afterSeq: number): RunEvent[] {
    return this.#deps.repository.events(runId, { afterSeq });
  }

  listRecent(limit?: number): Run[] { return this.#deps.repository.listRecent(limit); }
  listByWorkspace(workspaceId: string, limit?: number): Run[] {
    return this.#deps.repository.listByWorkspace(workspaceId, limit);
  }

  // ---- creación -----------------------------------------------------------

  /**
   * Resuelve el destino efectivo *antes* de crear nada: lo que se muestra en el composer es
   * exactamente lo que se guarda como snapshot y lo que la auditoría afirma después.
   */
  async planTarget(workspace: Workspace, request: { permissionProfile?: PermissionProfile; preferredStrategy?: 'auto' | 'A' | 'B' }): Promise<TargetPlan> {
    const permissionProfile = request.permissionProfile ?? this.#deps.limits.defaultPermissionProfile;
    if (!PERMISSION_PROFILES.includes(permissionProfile)) {
      throw new JarvisError('BAD_REQUEST', `unknown permission profile: ${permissionProfile}`);
    }
    if (permissionProfile === 'yolo' && !this.#deps.limits.allowYolo) {
      throw new JarvisError('PERMISSION_PROFILE_DISABLED',
        'the "yolo" profile is disabled here (set JARVIS_ALLOW_YOLO=1 only if you understand that '
        + 'the agent may run anything, unsandboxed)');
    }
    return resolveTarget({
      sessionHost: workspace.ref.host,
      provider: workspace.ref.provider,
      permissionProfile,
      cwd: workspace.cwd,
      preferred: request.preferredStrategy ?? 'auto',
      capabilities: this.#deps.capabilities,
      bastionHost: this.#deps.sshConfig.bastionHost,
    });
  }

  /**
   * Crea el run y devuelve enseguida: la ejecución larga no cuelga de esta petición.
   *
   * La clave de idempotencia protege el caso real del móvil — doble toque, reintento tras
   * reconectar — devolviendo el mismo run en vez de creando otro.
   */
  /**
   * El spool del host, con el `$HOME` resuelto.
   *
   * La configuración lo escribe como `$HOME/.local/state/jarvis/runs` porque cada usuario remoto
   * tiene el suyo, pero ese path viaja dentro de comandos entrecomillados y nadie lo expande: hay
   * que resolverlo aquí con el home que devolvió la sonda de capacidades. Sin resolverlo, un
   * despliegue con la configuración por defecto no puede lanzar ni un solo trabajo.
   */
  #spoolRootFor(host: string, home: string | null | undefined): string {
    return resolveSpoolRoot(this.#deps.limits.spoolRoot, host, home);
  }

  /**
   * Aprende el directorio de una sesión y lo deja escrito en su workspace.
   *
   * Sin lanzar: si el índice no responde o el host no contesta, se devuelve el workspace tal cual
   * y el trabajo sigue su camino. Perder la deducción es peor que no tenerla, pero mucho mejor que
   * no poder lanzar nada.
   */
  async #learnCwd(workspace: Workspace): Promise<Workspace> {
    try {
      const found = await this.#deps.cwd?.resolve(workspace.ref);
      if (!found) return workspace;
      this.#deps.workspaces.setCwd?.(workspace.id, found.cwd, found.source);
      this.#deps.audit.record({
        actorUser: 'system',
        eventType: 'workspace.cwd_resolved',
        workspaceId: workspace.id,
        host: workspace.ref.host,
        payload: { cwd: found.cwd, source: found.source, alsoMatched: found.alsoMatched },
      });
      return { ...workspace, cwd: found.cwd, cwdSource: found.source };
    } catch {
      return workspace;
    }
  }

  /** De dónde salió el directorio del workspace. Sin lanzar: sólo sirve para explicar un fallo. */
  /** Bajo estrategia A el trabajo no lleva carpeta, porque la suya está en otra máquina: es la de la conversación. */
  workFolder(run: Run): string | null {
    // La de un encargo hecho desde el bastión va dicha en el propio encargo.
    if (run.cwd || run.strategy !== 'A' || run.delegatedBy) return run.cwd;
    try { return this.#deps.workspaces.require(run.workspaceId).cwd; } catch { return null; }
  }

  #cwdSourceOf(workspaceId: string): 'index' | 'derived' | 'user' | null {
    try {
      return this.#deps.workspaces.require(workspaceId).cwdSource ?? null;
    } catch {
      return null;
    }
  }

  /** El root con el que se creó un run. Se lee del propio run, no de la configuración de hoy. */
  #spoolRootOf(run: Run): string | undefined {
    return spoolRootOf(this.#deps.repository.row(run.id)?.remote_spool_dir, run.id);
  }

  async create(request: CreateRunRequest, user: UserIdentity, requestId: string): Promise<{ run: Run; target: TargetPlan; replayed: boolean }> {
    const { repository, workspaces, clock, limits } = this.#deps;
    const workspace = workspaces.require(request.workspaceId);
    const use = readAskedTools(request.use);
    if (use?.agents && request.whatsapp) {
      throw new JarvisError('BAD_REQUEST', 'Lo que se lee en WhatsApp no se le pasa a otros agentes: elige una de las dos cosas.', { retryable: false });
    }

    const hash = createHash('sha256').update(JSON.stringify({
      workspaceId: request.workspaceId,
      prompt: request.prompt,
      permissionProfile: request.permissionProfile ?? null,
      preferredStrategy: request.preferredStrategy ?? null,
      model: request.model ?? null,
      effort: request.effort ?? null,
      attachmentIds: request.attachmentIds ?? [],
      ...(request.media === true ? { media: true } : {}),
      ...(use ? { use } : {}),
      ...(request.whatsapp ? { whatsapp: request.whatsapp } : {}),
      user: user.userId,
    })).digest('hex');

    if (request.idempotencyKey) {
      const previous = repository.findIdempotent('createRun', request.idempotencyKey);
      if (previous) {
        if (previous.requestHash !== hash) {
          throw new JarvisError('IDEMPOTENCY_CONFLICT',
            'that idempotency key was already used with a different request');
        }
        const run = previous.resourceId ? repository.find(previous.resourceId) : null;
        if (run) {
          return {
            run,
            target: JSON.parse(previous.responseJson ?? '{}') as TargetPlan,
            replayed: true,
          };
        }
      }
    }

    /*
     * El modelo acaba de argumento de la CLI en otra máquina. Se acepta un nombre de modelo y
     * nada más: sobre todo, nada que empiece por guion y se lea como otra bandera.
     */
    if (request.model && !isModelId(request.model)) {
      throw new JarvisError('BAD_REQUEST', 'that is not a model name');
    }
    if (request.effort && !isEffortFor(workspace.ref.provider, request.effort)) {
      throw new JarvisError('BAD_REQUEST', `${workspace.ref.provider} does not take that effort level`);
    }
    const prompt = String(request.prompt ?? '');
    const attachmentIds = request.attachmentIds ?? [];
    if (!prompt.trim() && attachmentIds.length === 0) {
      throw new JarvisError('BAD_REQUEST', 'a prompt or an attachment is required');
    }
    const allowWhatsapp = this.#deps.whatsapp?.allow(request.whatsapp, user, request.timeZone);
    if (repository.countActive() >= limits.maxConcurrentRuns) {
      throw new JarvisError('RATE_LIMITED',
        `too many runs in flight (limit ${limits.maxConcurrentRuns}); cancel one or wait`);
    }

    /**
     * ¿Este trabajo estrena la conversación o la continúa?
     *
     * Lo decide el core y no quien llama: una sesión creada desde Jarvis no existe en la máquina
     * hasta su primer trabajo, así que el primero arranca el agente limpio y los siguientes
     * reanudan. Que la interfaz tuviera que acordarse de mandar la bandera era pedirle que
     * recordara un estado que el servidor ya conoce.
     */
    const startsSession = workspace.sessionLaunched === false;
    /**
     * Una sesión que ya existe pero cuyo directorio no sabemos.
     *
     * Claude archiva por carpeta: sin el `cwd` correcto, `--resume` no la encuentra y el trabajo
     * muere diciendo que no existe. Se intenta averiguar aquí, una vez, y el resultado se guarda
     * en el workspace para que el siguiente trabajo ya no pague la consulta. Si no se consigue, el
     * trabajo sale igual: fallará, pero con una explicación que dice de verdad qué pasó.
     */
    const effective = !workspace.cwd && !startsSession && this.#deps.cwd
      ? await this.#learnCwd(workspace)
      : workspace;
    const target = await this.planTarget(effective, request);
    // El spool vive en el host que ejecuta, así que su raíz se resuelve con el home de ESE host.
    const executionCapabilities = await this.#deps.capabilities.detect(target.executionHost);
    const spoolRoot = this.#spoolRootFor(target.executionHost, executionCapabilities.home);
    const runId = newRunId();
    const at = clock.nowIso();

    const insertRun = (): void => repository.insert({
      id: runId,
      workspaceId: workspace.id,
      createdBy: user.username,
      provider: workspace.ref.provider,
      sessionId: workspace.ref.sessionId,
      prompt,
      workHost: target.workHost,
      executionHost: target.executionHost,
      strategy: target.strategy,
      strategyReason: target.reason,
      cwd: target.cwd,
      permissionProfile: target.permissionProfile,
      model: request.model || null,
      effort: request.effort || null,
      attempt: 1,
      parentRunId: null,
      remoteName: tmuxRunName(runId),
      startsSession: startsSession,
      media: request.media === true,
      askedTools: use ? JSON.stringify(use) : null,
      remoteSpoolDir: this.#deps.runner.layout(runId, spoolRoot).dir,
      createdAt: at,
      deadlineAt: new Date(clock.nowMs() + limits.runTimeoutMs).toISOString(),
    });

    /**
     * Reservar la clave, crear el run y reclamar sus adjuntos: una sola escritura.
     *
     * Si el adjunto es de otra persona o de otro host, no queda un run huérfano esperando a que
     * el supervisor lo prepare: la transacción entera se deshace y no ha existido nunca.
     *
     * Y la clave de idempotencia entra **aquí dentro** y no al final. Antes se comprobaba al
     * principio, se hacían varias esperas, se insertaba el run y sólo entonces se guardaba la
     * clave: dos peticiones simultáneas con la misma clave veían las dos «no existe» y creaban dos
     * trabajos. Un corte entre insertar el run y guardar la clave hacía lo mismo al reintentar.
     * Con la reserva dentro, la gana uno solo y el otro devuelve el trabajo del ganador, que es lo
     * que la idempotencia promete: la misma petición, el mismo resultado, una vez.
     */
    let lost: { requestHash: string; resourceId: string | null; responseJson: string | null } | null = null;
    repository.db.transaction(() => {
      if (request.idempotencyKey) {
        const claim = repository.claimIdempotent('createRun', request.idempotencyKey, hash,
          { type: 'run', id: runId }, JSON.stringify(target), at,
          new Date(clock.nowMs() + 24 * 3600 * 1000).toISOString());
        if (!claim.won) {
          lost = claim.existing;
          // Nada de lo de abajo llega a escribirse: se sale de la transacción sin dejar rastro.
          return;
        }
      }
      insertRun();
      /*
       * Aquí **no** se marca la sesión como estrenada, aunque este trabajo vaya a estrenarla.
       *
       * Crear un run es decir que se va a intentar, no que haya ocurrido. Si este primer trabajo
       * muere antes de arrancar el agente —host caído, sin tmux, el `cwd` no existe, el perfil
       * prohibido—, la conversación no llegó a existir en la máquina y el workspace estaría
       * mintiendo: todos los trabajos siguientes saldrían con `--resume` contra algo que no está y
       * fallarían para siempre. Con Codex y OpenCode es peor, porque su identificador provisional
       * ya no se adopta nunca. Se marca cuando el agente habla, en `ingest`.
       */
      if (attachmentIds.length && this.#deps.attachments) {
        this.#deps.attachments.claim(attachmentIds, { user, runId, executionHost: target.executionHost });
      }
      allowWhatsapp?.(runId);
    })();

    /**
     * Otro ganó la carrera: se devuelve **su** trabajo, no uno nuevo.
     *
     * Si la petición no era la misma, es un error del cliente y se dice: reutilizar una clave para
     * otra cosa es justo lo que la idempotencia tiene que impedir.
     */
    if (lost) {
      const perdida = lost as { requestHash: string; resourceId: string | null; responseJson: string | null };
      if (perdida.requestHash !== hash) {
        throw new JarvisError('IDEMPOTENCY_CONFLICT',
          'that idempotency key was already used with a different request');
      }
      const ganador = perdida.resourceId ? repository.find(perdida.resourceId) : null;
      if (ganador) {
        return { run: ganador, target: JSON.parse(perdida.responseJson ?? '{}') as TargetPlan, replayed: true };
      }
      // La clave existe pero su run no: la fila está a medias y reintentar tampoco arreglaría nada.
      throw new JarvisError('CONFLICT',
        'esa clave de idempotencia está reservada por una petición que no llegó a terminar');
    }

    repository.appendBatch(runId, [{
      type: 'run.target',
      at,
      payload: { target, workspace: workspace.id, createdBy: user.username, attachmentIds },
    }]);

    this.#deps.audit.record({
      actorUser: user.username,
      eventType: 'run.created',
      requestId,
      workspaceId: workspace.id,
      runId,
      host: target.executionHost,
      // Se audita el destino y el permiso, nunca el texto del prompt.
      payload: {
        provider: workspace.ref.provider,
        strategy: target.strategy,
        workHost: target.workHost,
        permissionProfile: target.permissionProfile,
        promptBytes: Buffer.byteLength(prompt, 'utf8'),
        attachments: attachmentIds.length,
      },
    });

    const run = repository.find(runId) as Run;
    this.#deps.bus.notify(runId);
    return { run, target, replayed: false };
  }

  // ---- encargos a otros agentes --------------------------------------------

  delegatedTo(runId: string): Array<{ call: string; run: Run }> { return this.#deps.repository.delegatedTo(runId); }

  /** Todo lo que contestó, no su resumen recortado. */
  reportOf(runId: string): string | null {
    return this.#deps.repository.lastAgentText(runId) ?? this.find(runId)?.resultSummary ?? null;
  }

  /** Por qué no acabó bien, si no fue porque lo pararan. */
  failureOf(runId: string): string | null {
    return this.#deps.repository.lastAgentError(runId) ?? this.find(runId)?.errorMessage ?? null;
  }

  /**
   * Lanza a otro agente por cuenta de uno que está trabajando (`delegate.ts`).
   *
   * Es un trabajo de la misma conversación, pero no una vuelta suya: no reanuda la sesión, no espera
   * turno y no sale en las listas. La misma llamada devuelve siempre el mismo trabajo.
   */
  async delegate(parent: Run, call: string, asked: Delegation): Promise<Run> {
    const { repository, capabilities, clock, limits, sshConfig } = this.#deps;
    const known = repository.delegatedTo(parent.id).find((one) => one.call === call);
    if (known) return known.run;
    if (asked.permission === 'yolo' && !limits.allowYolo) throw new JarvisError('PERMISSION_PROFILE_DISABLED', 'Aquí no se permite trabajar sin restricciones.');
    const target = await resolveTarget({
      sessionHost: asked.host, provider: asked.provider, permissionProfile: asked.permission, cwd: asked.cwd,
      capabilities, bastionHost: sshConfig.bastionHost,
    });
    const { home } = await capabilities.detect(target.executionHost);
    // Mientras se preguntaba a la máquina, quien lo pidió pudo acabar o pararse.
    if (this.require(parent.id).status !== 'running') throw new JarvisError('CONFLICT', 'el trabajo que lo encargó ya no está en marcha');
    const id = newRunId();
    const at = clock.nowIso();
    repository.insert({
      id, workspaceId: parent.workspaceId, createdBy: parent.createdBy, provider: asked.provider, sessionId: null,
      prompt: delegatedPrompt(asked.task, target.strategy === 'A' ? asked.cwd : null),
      workHost: target.workHost, executionHost: target.executionHost, strategy: target.strategy, strategyReason: target.reason,
      cwd: target.cwd, permissionProfile: target.permissionProfile, model: asked.model, attempt: 1, parentRunId: null,
      remoteName: tmuxRunName(id), remoteSpoolDir: this.#deps.runner.layout(id, this.#spoolRootFor(target.executionHost, home)).dir,
      createdAt: at, deadlineAt: new Date(clock.nowMs() + Math.min(limits.runTimeoutMs, DELEGATE_TIMEOUT_MS)).toISOString(),
      delegated: { by: parent.id, call, title: asked.title },
    });
    this.#deps.audit.record({
      actorUser: parent.createdBy, eventType: 'run.delegated', runId: id, workspaceId: parent.workspaceId, host: target.executionHost,
      payload: { by: parent.id, provider: asked.provider, workHost: target.workHost, permissionProfile: target.permissionProfile, promptBytes: Buffer.byteLength(asked.task, 'utf8') },
    });
    this.#tellParent(parent.id, [taskEvent(at, { subtype: 'task_started', task_id: id, title: asked.title, agent: asked.provider, host: target.workHost, model: asked.model })]);
    this.#deps.bus.notify(id);
    return this.require(id);
  }

  /** Lo que hace un encargado se cuenta también en el trabajo que lo encargó, mientras éste siga. */
  #tellParent(parentId: string, events: EventInput[]): void {
    const parent = events.length ? this.#deps.repository.row(parentId) : null;
    if (!parent || isTerminalStatus(parent.status as RunStatus)) return;
    this.#deps.repository.appendBatch(parentId, events);
    this.#deps.bus.notify(parentId);
  }

  /** Quien los encargó ya no los espera: se paran con él. */
  #stopDelegated(run: Run): void {
    for (const { run: child } of this.#deps.repository.delegatedTo(run.id)) {
      if (isTerminalStatus(child.status) || child.status === 'cancelling') continue;
      void this.cancel(child.id, { userId: run.createdBy, username: run.createdBy }, 'delegated').catch(() => undefined);
    }
  }

  // ---- transiciones -------------------------------------------------------

  /**
   * Cambia el estado registrando el cambio como evento en la misma transacción.
   *
   * Un estado terminal es inmutable: llegar dos veces al mismo terminal es idempotente y llegar
   * a otro distinto es un error, no una corrección.
   */
  transition(runId: string, to: RunStatus, patch: {
    reason?: string;
    exitCode?: number | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    resultOk?: boolean | null;
    resultSummary?: string | null;
    extraEvents?: EventInput[];
  } = {}): Run {
    const { repository, clock } = this.#deps;
    const row = repository.row(runId);
    if (!row) throw new JarvisError('NOT_FOUND', `unknown run ${runId}`, { scope: { runId } });
    const from = row.status as RunStatus;
    if (from === to) return repository.find(runId) as Run;

    if (isTerminalStatus(from)) {
      throw new JarvisError('INVALID_TRANSITION',
        `run ${runId} is already ${from} and cannot become ${to}`, { scope: { runId } });
    }
    if (!canTransition(from, to)) {
      throw new JarvisError('INVALID_TRANSITION',
        `run ${runId} cannot go from ${from} to ${to}`, { scope: { runId } });
    }

    const at = clock.nowIso();
    const events: EventInput[] = [
      ...(patch.extraEvents ?? []),
      { type: 'run.status', at, payload: { from, to, reason: patch.reason ?? null } },
    ];

    repository.appendBatch(runId, events, {
      status: to,
      ...(to === 'running' && !row.started_at ? { startedAt: at } : {}),
      ...(isTerminalStatus(to) ? { finishedAt: at } : {}),
      ...(patch.exitCode !== undefined ? { exitCode: patch.exitCode } : {}),
      ...(patch.errorCode !== undefined ? { errorCode: patch.errorCode } : {}),
      ...(patch.errorMessage !== undefined ? { errorMessage: patch.errorMessage } : {}),
      ...(patch.resultOk !== undefined ? { resultOk: patch.resultOk } : {}),
      ...(patch.resultSummary !== undefined ? { resultSummary: patch.resultSummary } : {}),
    });

    /*
     * Un mensaje entregado dentro de otro turno «termina» sin haber corrido: sus adjuntos los está
     * usando aquel turno, y no hay un final que avisar ni que resumir.
     */
    const steered = Boolean(repository.row(runId)?.steered_into_run_id);
    if (isTerminalStatus(to)) {
      // Uno entregado dentro de otro turno sigue haciendo falta allí: lo suelta aquél al acabar.
      if (!steered) this.#deps.tools?.release(runId);
      this.#settleSteering(runId);
      if (this.#deps.attachments && !steered) {
        // Los adjuntos de un run terminado ya no le hacen falta a nadie.
        for (const id of [runId, ...repository.steeredInto(runId)]) void this.#deps.attachments.releaseForRun(id);
      }
    }

    this.#deps.bus.notify(runId);
    const updated = repository.find(runId) as Run;
    if (isTerminalStatus(to) || to === 'cancelling') this.#stopDelegated(updated);
    if (updated.delegatedBy) {
      // Lo cuenta la herramienta a quien lo encargó: ni avisos ni nombre para la conversación.
      if (isTerminalStatus(to)) {
        const status = to === 'completed' && updated.resultOk !== false ? 'completed' : to === 'cancelled' ? 'stopped' : 'failed';
        this.#tellParent(updated.delegatedBy, [taskEvent(at, {
          subtype: 'task_notification', task_id: runId, status, summary: (status === 'completed' ? this.reportOf(runId) : status === 'failed' ? this.failureOf(runId) : null)?.slice(0, 8000) ?? '',
        })]);
      }
      return updated;
    }
    if (to === 'waiting' && this.onRunWaiting) {
      try {
        this.onRunWaiting(updated, row.prompt);
      } catch {
        // Igual que al terminar: avisar es accesorio.
      }
    }
    if (isTerminalStatus(to) && !steered && this.onRunFinished) {
      try {
        this.onRunFinished(updated, row.prompt);
      } catch {
        // Lo accesorio no puede estropear una transición que ya está confirmada.
      }
    }
    return updated;
  }

  // ---- enviar ahora --------------------------------------------------------

  /**
   * Saca un mensaje de la cola sin esperar a que termine el turno en marcha.
   *
   * `inject` lo mete dentro de ese turno; la entrega la confirma el puente desde la máquina, así
   * que hasta entonces el mensaje sigue en cola —y si no llega a entrar, correrá como siempre—.
   * `interrupt` para el turno en marcha para que éste arranque. Quién pide cuál lo dice la
   * persona: parar trabajo ajeno nunca es un plan B silencioso.
   */
  async sendNow(runId: string, mode: 'inject' | 'interrupt', user: UserIdentity, requestId: string): Promise<Run> {
    const { repository, runner } = this.#deps;
    const run = this.require(runId);
    const row = repository.row(runId);
    if (!row) throw new JarvisError('NOT_FOUND', `unknown run ${runId}`, { scope: { runId } });
    if (run.steeredIntoRunId || (mode === 'inject' && run.steeringIntoRunId)) return run;
    const conflict = (message: string): JarvisError => new JarvisError('CONFLICT', message, { scope: { runId } });
    if (run.status !== 'queued') throw conflict('este mensaje ya no está en cola');
    if (run.steeringIntoRunId) throw conflict('este mensaje se está entregando ahora mismo');
    const blocking = repository.activeInWorkspace(run.workspaceId, run.id);
    if (!blocking) throw conflict('no hay ningún turno por delante: este mensaje está a punto de empezar');
    const target = this.require(blocking.id);
    const audit = (): void => this.#deps.audit.record({
      actorUser: user.username, eventType: 'run.send_now', requestId,
      runId, workspaceId: run.workspaceId, host: target.executionHost,
      payload: { mode, into: target.id },
    });

    if (mode === 'interrupt') {
      const older = repository.listByStatus(['queued']).some((other) =>
        other.workspaceId === run.workspaceId && other.id !== run.id && !other.delegatedBy && !other.steeringIntoRunId && other.createdAt < run.createdAt);
      if (older) throw conflict('hay un mensaje anterior en cola; interrumpir haría empezar aquel');
      audit();
      await this.cancel(target.id, user, requestId);
      return this.require(runId);
    }

    if (!canInject(run, target)) {
      throw conflict('el turno en marcha no admite este mensaje a mitad de camino');
    }
    const text = [
      this.#deps.attachments?.promptFor(runId), row.prompt,
      await this.#askedFor(runId, target.executionHost),
    ].filter(Boolean).join('\n\n');
    // Se reserva antes de salir hacia la máquina: la confirmación puede llegar antes que la respuesta.
    if (!repository.claimSteer(runId, target.id)) return this.require(runId);
    audit();
    this.#deps.bus.notify(runId);
    const spoolRoot = this.#spoolRootOf(target);
    // Si la llamada falla no se sabe si entró: la reserva se queda y lo decide lo que diga la
    // máquina. Sin `claimed` al terminar el turno, el mensaje corre como un trabajo normal.
    const accepted = await runner.submit({
      host: target.executionHost, runId: target.id, messageId: runId, text, ...(spoolRoot ? { spoolRoot } : {}),
    });
    if (!accepted) {
      if (repository.row(runId)?.steer_target_run_id === target.id) repository.clearSteer(runId);
      this.#deps.bus.notify(runId);
      throw conflict('ese turno ya está cerrando: el mensaje sigue en cola y empezará en seguida');
    }
    return this.require(runId);
  }

  /** Lo que se estaba entregando en un turno que acaba de terminar. */
  #settleSteering(targetId: string): void {
    for (const waiting of this.#deps.repository.steeringInto(targetId)) {
      if (!waiting.steer_claimed) {
        // Nunca llegó al agente: vuelve a ser un mensaje en cola cualquiera.
        this.#deps.repository.clearSteer(waiting.id);
        this.#deps.bus.notify(waiting.id);
        continue;
      }
      const message = 'El turno terminó sin confirmar si este mensaje llegó. Revisa su respuesta antes de reenviarlo.';
      this.#deps.repository.clearSteer(waiting.id);
      this.transition(waiting.id, 'failed', {
        reason: 'delivery uncertain', errorCode: 'SEND_UNCERTAIN', errorMessage: message,
      });
    }
  }

  /** Lo que el puente cuenta sobre un mensaje. Devuelve el evento para el turno que lo recibe. */
  #noteSteer(target: Run, record: { id?: unknown; state?: unknown; reason?: unknown }, at: string): EventInput | null {
    const { repository } = this.#deps;
    const row = typeof record.id === 'string' ? repository.row(record.id) : null;
    if (!row || row.steer_target_run_id !== target.id || row.status !== 'queued') return null;
    if (record.state === 'claimed') {
      repository.markSteerClaimed(row.id);
      return null;
    }
    const delivered = record.state === 'delivered';
    if (!delivered && record.state !== 'rejected') return null;
    const event: EventInput = {
      type: 'run.steer', at,
      payload: {
        runId: row.id, state: record.state, prompt: row.prompt.slice(0, 8000),
        ...(typeof record.reason === 'string' ? { reason: record.reason.slice(0, 500) } : {}),
      },
    };
    if (delivered) {
      repository.completeSteer(row.id, target.id);
      this.transition(row.id, 'cancelled', {
        reason: 'delivered into the running turn',
        resultSummary: 'Entregado al trabajo en curso: la respuesta está en ese turno.',
        extraEvents: [{ type: 'run.steer', at, payload: { runId: target.id, state: 'delivered' } }],
      });
    } else {
      repository.clearSteer(row.id);
      this.#deps.bus.notify(row.id);
    }
    return event;
  }

  // ---- preparación remota -------------------------------------------------

  /** Construye el comando del agente con el preámbulo de estrategia y el contexto de adjuntos. */
  buildAgentCommand(run: Run, prompt: string, attachmentContext: string | null): string {
    return this.buildAgent(run, prompt, attachmentContext, null).command;
  }

  /**
   * El comando del agente y los ficheros que necesita.
   *
   * Con `bridgeDir`, la CLI corre detrás del puente y el turno admite mensajes nuevos; sin él, se
   * lanza directamente con el encargo en la línea de comandos.
   */
  buildAgent(run: Run, prompt: string, attachmentContext: string | null, bridgeDir: string | null, { toolsDir = null, asked = null }: {
    /** El spool donde viven las herramientas de Jarvis, si se le pueden dar. */
    toolsDir?: string | null;
    /** Lo que la persona pidió para este mensaje con los botones de la caja. */
    asked?: string | null;
  } = {}): {
    command: string; injectable: boolean; files?: Record<string, string>; dirs?: string[];
  } {
    const adapter = getAdapter(run.provider);
    const preamble = strategyPreamble({
      strategy: run.strategy,
      workHost: run.workHost,
      cwd: this.workFolder(run),
      provider: run.provider,
      sessionId: run.sessionId,
    });
    const tools = toolsDir && this.#deps.tools ? toolLaunch(run.provider, toolsDir, this.#deps.tools.catalog) : null;
    // Lo fijo va por el servidor MCP, una vez. Sólo donde ese canal no existe viaja en cada mensaje.
    // Un agente encargado no escribe en el chat ni tiene herramientas: nada de eso va con él.
    const ephemeral = Boolean(run.delegatedBy);
    const fixed = ephemeral || (tools && readsServerInstructions(run.provider)) ? null : promptInstructions(Boolean(tools));
    const finalPrompt = [preamble, attachmentContext, prompt, asked, fixed].filter(Boolean).join('\n\n');

    // Bajo estrategia A el agente corre en el bastión y la sesión pertenece a otra máquina: su
    // transcript no está aquí, así que `--resume` fallaría y `sourceRoot` apuntaría a un path del
    // host de trabajo que aquí no existe.
    const sessionIsLocal = run.strategy !== 'A';
    /**
     * Estrenar no es reanudar: el primer trabajo de una sesión nueva arranca el agente limpio.
     *
     * El identificador se sigue pasando porque Claude deja fijarlo (`--session-id`) y así la
     * conversación nace con el mismo id que ya tiene el workspace. Los CLI que no lo permiten lo
     * ignoran y dicen el suyo en su primer evento, que es cuando el core lo adopta.
     */
    const resume = sessionIsLocal && !run.startsSession && !ephemeral;
    const { argv, env } = adapter.buildRun({
      sessionId: sessionIsLocal ? run.sessionId : null,
      prompt: finalPrompt,
      permissionProfile: run.permissionProfile,
      model: run.model,
      effort: run.effort ?? null,
      resume,
      ephemeral,
    });
    // `codex exec` y `codex app-server` llevan la configuración en sitios distintos: abajo.
    if (tools && run.provider !== 'codex') argv.push(...tools.argv);
    let request: BridgeRequest | null = null;
    if (bridgeDir && run.provider === 'claude') {
      // El encargo es el argumento que sigue a `-p`: por el puente entra por la entrada.
      request = { provider: 'claude', argv: [...argv.slice(0, 2), ...argv.slice(3)], prompt: finalPrompt };
    } else if (bridgeDir && run.provider === 'codex') {
      request = {
        provider: 'codex',
        argv: ['codex', 'app-server', ...(tools?.argv ?? [])],
        prompt: finalPrompt,
        codex: {
          threadId: resume ? run.sessionId : null,
          sandbox: adapter.permissionMode(run.permissionProfile),
          model: run.model,
          effort: run.effort ?? null,
          ...(ephemeral ? { ephemeral } : {}),
        },
      };
    }
    const command = remoteScript({
      argv: request ? ['python3', `${bridgeDir}/bridge.py`, bridgeDir as string] : argv,
      cwd: run.cwd,
      // Que el hook de avisos de la máquina no avise por un encargo: de eso se entera quien lo pidió.
      env: { ...env, ...tools?.env, ...(ephemeral ? { JARVIS_ALERTS_HOOK: 'off' } : {}) },
      pathExtra: this.#deps.limits.remotePath,
      stdinFromNull: true,
      // El PID que se publica tiene que ser el del agente (o el del puente, que le pasa las
      // señales), no el de un shell intermedio: es el que recibe la señal de «parar».
      execFinal: true,
    });
    return {
      command,
      injectable: Boolean(request),
      files: { ...tools?.files, ...(request ? { 'bridge.py': BRIDGE_SCRIPT, 'request.json': JSON.stringify(request) } : {}) },
      dirs: tools?.dirs ?? [],
    };
  }

  /** Si a un agente de esa máquina se le pueden dar las herramientas de Jarvis: el servidor es Python. */
  async #hasTools(host: string): Promise<boolean> {
    return Boolean(this.#deps.tools && (await this.#deps.capabilities.detect(host)).binaries['python3']);
  }

  /** Lo que la persona pidió con los botones de la caja, dicho al agente. */
  async #askedFor(runId: string, host: string): Promise<string | null> {
    const row = this.#deps.repository.row(runId);
    const tools = await this.#hasTools(host);
    return [
      row?.media ? mediaPrompt(tools && Boolean(await this.#deps.media?.available())) : null,
      this.#deps.whatsapp?.prompt(runId, tools) ?? null,
      askedToolsPrompt(storedAskedTools(row?.asked_tools), tools),
    ].filter(Boolean).join('\n\n') || null;
  }

  asksOffset(runId: string): number { return this.#deps.tools?.offset(runId) ?? 0; }

  /** Lo que un trabajo en marcha le ha pedido a Jarvis. */
  noteAsks(run: Run, asks: string): void {
    this.#deps.tools?.note(run, this.#deps.runner.layout(run.id, this.#spoolRootOf(run)).dir, asks);
  }

  async prepare(runId: string): Promise<Run> {
    const { repository, runner, clock } = this.#deps;
    const row = repository.row(runId);
    if (!row) throw new JarvisError('NOT_FOUND', `unknown run ${runId}`, { scope: { runId } });
    const run = this.require(runId);
    /*
     * Comprobar y reclamar, **sin un `await` entre medias**. Esto sostiene N04 y es lo que lo hace
     * frágil, así que va escrito aquí y no sólo en la prueba.
     *
     * El supervisor recorre los runs con `Promise.all`, y `activeInWorkspace` no cuenta los
     * `queued`: dos trabajos en cola del mismo workspace deberían poder colarse los dos. No lo
     * hacen porque estas dos líneas son síncronas — cuando el segundo callback pregunta, el primero
     * ya consta como `preparing`, y el `return` de arriba lo devuelve tal cual.
     *
     * O sea que la exclusión no la garantiza una transacción ni un `SELECT ... FOR UPDATE`: la
     * garantiza que Node no interrumpe código síncrono. **Meter cualquier `await` aquí —resolver
     * una ruta, leer configuración, consultar un host— abre la carrera de verdad**, y el síntoma no
     * sale en Jarvis: son dos `--resume` a la vez sobre el mismo historial, con el transcript
     * entrelazado en la máquina.
     *
     * Medido el 2026-09-06 forzando la condición (dos `createRun` en paralelo, no encadenados):
     * no se reproduce. Lo que se anota no es que esté roto, es de qué depende que no lo esté.
     */
    if (run.status !== 'queued') return run;

    this.transition(runId, 'preparing');

    const spoolRoot = this.#spoolRootOf(run);
    const attachmentContext = this.#deps.attachments?.promptFor(runId) ?? null;
    const meta: RunnerMeta = {
      version: 1,
      runId,
      provider: run.provider,
      target: {
        workHost: run.workHost,
        executionHost: run.executionHost,
        strategy: run.strategy,
        reason: run.strategyReason,
        cwd: run.cwd,
        provider: run.provider,
        permissionProfile: run.permissionProfile,
      },
      createdAt: run.createdAt,
      createdBy: run.createdBy,
      wrapper: 'v1',
    };

    try {
      // OpenCode no tiene por dónde recibir un mensaje a mitad de turno; los otros dos, sí.
      const python = Boolean((await this.#deps.capabilities.detect(run.executionHost)).binaries['python3']);
      const bridged = (run.provider === 'claude' || run.provider === 'codex') && python;
      const spoolDir = runner.layout(runId, spoolRoot).dir;
      const agent = this.buildAgent(run, row.prompt, attachmentContext, bridged ? spoolDir : null, {
        toolsDir: python && !run.delegatedBy ? spoolDir : null, asked: await this.#askedFor(runId, run.executionHost),
      });
      repository.setInjectable(runId, agent.injectable);
      const { outcome } = await runner.prepare({
        host: run.executionHost, runId, meta, agentCommand: agent.command, cwd: run.cwd,
        ...(agent.files ? { files: agent.files } : {}), ...(agent.dirs ? { dirs: agent.dirs } : {}),
        ...(spoolRoot ? { spoolRoot } : {}),
      });
      // `already-running` no es un error: es exactamente lo que la idempotencia debe producir si
      // el core murió entre mandar el comando y confirmarlo.
      if (outcome === 'already-finished' || outcome === 'already-running' || outcome === 'started') {
        return this.transition(runId, 'running', { reason: outcome });
      }
      return this.require(runId);
    } catch (error) {
      const failure = error instanceof JarvisError ? error : new JarvisError('INTERNAL', (error as Error).message);
      return this.transition(runId, 'failed', {
        reason: 'prepare failed',
        errorCode: failure.code,
        errorMessage: failure.message,
        extraEvents: [{ type: 'agent.error', at: clock.nowIso(), payload: { message: failure.message, code: failure.code } }],
      });
    }
  }

  // ---- ingesta ------------------------------------------------------------

  /**
   * Normaliza un trozo del spool y lo confirma.
   *
   * Sólo se consumen líneas completas: el resto de bytes se relee en el próximo poll, que es
   * la razón por la que un corte a mitad de línea no produce un evento inventado.
   */
  ingest(runId: string, chunk: string, offsetBefore: number): { consumedBytes: number; events: number } {
    if (!chunk) return { consumedBytes: 0, events: 0 };
    const lastNewline = chunk.lastIndexOf('\n');
    if (lastNewline === -1) return { consumedBytes: 0, events: 0 };
    const usable = chunk.slice(0, lastNewline + 1);
    const consumedBytes = Buffer.byteLength(usable, 'utf8');

    const run = this.require(runId);
    const adapter = getAdapter(run.provider);
    const at = this.#deps.clock.nowIso();
    const events: EventInput[] = [];
    let sessionId: string | null | undefined;
    let resultOk: boolean | null | undefined;
    let resultSummary: string | null | undefined;
    // Lo último que dijo el agente en este trozo. Sirve de resumen cuando su evento final no
    // repite el texto: Codex 0.152 cierra el turno con métricas y sin respuesta, y sin esto el
    // trabajo termina «bien» y con el resultado en blanco.
    let lastText: string | null = null;

    for (const line of usable.split('\n')) {
      if (!line.trim()) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch {
        // No toda línea es JSON: banners y prints sueltos pasan. Se conservan visibles.
        events.push({ type: 'agent.raw', at, payload: { text: hidePrivate(line).slice(0, 4000) } });
        continue;
      }
      const own = parsed as { type?: unknown; id?: unknown; state?: unknown; reason?: unknown; model?: unknown; effort?: unknown } | null;
      if (own?.type === 'jarvis.steer') {
        const steer = this.#noteSteer(run, own, at);
        if (steer) events.push(steer);
        continue;
      }
      if (own?.type === 'jarvis.meta') {
        const model = typeof own.model === 'string' && isModelId(own.model) ? own.model : null;
        const effort = typeof own.effort === 'string' && /^[a-z]{1,16}$/.test(own.effort) ? own.effort : null;
        this.#deps.repository.setReported(runId, { model, effort });
        events.push({ type: 'agent.raw', at, payload: { type: 'raw', note: 'modelo y esfuerzo', payload: { model, effort } } });
        continue;
      }
      const normalized = adapter.normalize(parsed);
      for (const event of Array.isArray(normalized) ? normalized : [normalized]) {
        if (!event) continue;
        const bounded = this.#bound(event);
        events.push({ type: `agent.${event.type}` as RunEventType, at, payload: bounded });
        if ('sessionId' in event && event.sessionId) sessionId = event.sessionId;
        if (event.type === 'started' && event.model) this.#deps.repository.setReported(runId, { model: event.model });
        if (event.type === 'text' && event.text.trim()) lastText = event.text.slice(0, 4000);
        // Una sesión estrenada en Codex o en OpenCode dice aquí con qué id se guardó: el workspace
        // lo adopta, y sólo mientras siga esperándolo.
        if ('sessionId' in event && event.sessionId && run.startsSession) {
          this.#deps.workspaces.adoptSession?.(run.workspaceId, event.sessionId);
        }
        /*
         * El agente ha hablado: la conversación existe ya en la máquina y el siguiente trabajo
         * tiene que continuarla, no estrenarla otra vez. Vale cualquier evento suyo y no sólo el
         * de arranque, porque no todos los CLI emiten uno y quedarse esperándolo dejaría al
         * workspace estrenando en bucle.
         */
        if (run.startsSession && !this.#launched.has(run.id)) {
          this.#launched.add(run.id);
          this.#deps.workspaces.markSessionLaunched?.(run.workspaceId);
        }
        // La cuota que el agente cuenta de paso: vale más que un sondeo, porque es de ahora mismo.
        if (event.type === 'raw') this.#noteQuota(run, event.payload);
        if (event.type === 'result') {
          resultOk = event.ok;
          /**
           * El resumen sale del texto del propio resultado; si no lo trae, del último que dijo el
           * agente.
           *
           * Y ese «último» se busca **en el trabajo entero**, no en esta lectura. Con sondeos de
           * menos de un segundo, el texto y el cierre del turno llegan casi siempre en trozos
           * distintos —Codex cierra con métricas y sin respuesta—, así que mirar sólo lo que hay
           * en memoria dejaba el resultado en blanco justo en el caso normal: tarjeta vacía,
           * titulador sin material y síntesis sin nada que citar.
           */
          resultSummary = typeof event.text === 'string' && event.text.trim()
            ? event.text.slice(0, 4000)
            : lastText ?? this.#deps.repository.lastAgentText(runId)?.slice(0, 4000) ?? null;
          /**
           * «No conversation found with session ID» no significa lo que parece.
           *
           * El CLI archiva por directorio, así que ese mensaje quiere decir «aquí no está», no
           * «no existe». Quien lo lee ve la sesión listada en Jarvis y concluye que se ha perdido
           * algo. Se traduce a lo que de verdad pasó, y se deja como resultado del trabajo: es el
           * único texto que se mira cuando algo termina en rojo.
           */
          if (!event.ok) {
            const hint = explainResumeFailure({
              provider: run.provider,
              text: resultSummary,
              sessionId: run.sessionId,
              cwd: run.cwd,
              workHost: run.workHost,
              // De dónde salió el directorio cambia lo que significa el fallo: si lo dedujimos del
              // propio archivo de la conversación, la carpeta no es el problema. Se lee del
              // workspace, que es local y sólo se consulta cuando algo ya ha fallado.
              cwdSource: this.#cwdSourceOf(run.workspaceId),
            });
            if (hint) {
              events.push({ type: 'agent.error', at, payload: { message: hint, code: 'SESSION_NOT_IN_CWD' } });
              resultSummary = hint;
            }
          }
        }
      }
    }

    if (!events.length) {
      this.#deps.repository.updateCursor(runId, offsetBefore + consumedBytes);
      return { consumedBytes, events: 0 };
    }

    this.#deps.repository.appendBatch(runId, events, {
      cursorBytes: offsetBefore + consumedBytes,
      ...(sessionId !== undefined ? { sessionId } : {}),
      ...(resultOk !== undefined ? { resultOk } : {}),
      ...(resultSummary !== undefined ? { resultSummary } : {}),
    });
    if (run.delegatedBy) this.#tellParent(run.delegatedBy, events.flatMap((event) => mirrored(runId, event)));
    this.#deps.bus.notify(runId);
    return { consumedBytes, events: events.length };
  }

  /**
   * Traduce el aviso de límite de uso que emite el agente, si es que lo emitió.
   *
   * Con guardas y sin lanzar: llega dentro del stream de un trabajo, y un formato que cambie en la
   * próxima versión del CLI no puede tumbar una ejecución.
   */
  #noteQuota(run: Run, payload: unknown): void {
    if (!this.onQuota || !payload || typeof payload !== 'object') return;
    const info = payload as { type?: string; rate_limit_info?: unknown };
    if (info.type !== 'rate_limit_event') return;
    const unified = (info.rate_limit_info as { unifiedWindows?: Record<string, unknown> } | undefined)?.unifiedWindows;
    if (!unified || typeof unified !== 'object') return;

    // Los nombres de las ventanas del agente se traducen a los que ya usa la consola.
    const names: Record<string, string> = { five_hour: 'session', seven_day: 'week' };
    const windows: Array<{ label: string; utilization: number; resetsAt?: number | null }> = [];
    for (const [key, value] of Object.entries(unified)) {
      const window = value as { utilization?: unknown; resetsAt?: unknown };
      if (typeof window.utilization !== 'number') continue;
      windows.push({
        label: names[key] ?? key,
        utilization: window.utilization,
        resetsAt: typeof window.resetsAt === 'number' ? window.resetsAt : null,
      });
    }
    if (windows.length) {
      this.onQuota({ provider: run.provider, executionHost: run.executionHost, windows });
    }
  }

  /** Aplica los presupuestos por evento. Nada se recorta en silencio: va marcado y con tamaño. */
  #bound(seen: AgentEvent): AgentEvent {
    const { maxToolOutputBytes, maxEventTextBytes } = this.#deps.limits;
    // Antes de recortar: un recorte podría llevarse justo la marca que dice que algo es privado.
    const event = hideChatName(hidePrivateIn(seen));
    if (event.type === 'text' || event.type === 'reasoning') {
      const bounded = boundedTail(event.text, maxEventTextBytes);
      if (!bounded.truncated) return event;
      return { ...event, text: bounded.text };
    }
    if (event.type === 'tool') {
      const tool = { ...event.tool };
      if (typeof tool.output === 'string') {
        const bounded = boundedTail(tool.output, maxToolOutputBytes);
        if (bounded.truncated) {
          tool.output = bounded.text;
          tool.truncated = true;
          tool.originalBytes = bounded.originalBytes;
        }
      }
      if (tool.input !== undefined) {
        const serialized = JSON.stringify(tool.input) ?? '';
        if (Buffer.byteLength(serialized, 'utf8') > maxToolOutputBytes) {
          tool.input = { truncated: true, preview: boundedTail(serialized, maxToolOutputBytes).text };
          tool.truncated = true;
          tool.originalBytes = Buffer.byteLength(serialized, 'utf8');
        }
      }
      return { ...event, tool };
    }
    return event;
  }

  // ---- cancelación --------------------------------------------------------

  /**
   * Pide parar. Es idempotente y **no** marca `cancelled` hasta observar que el proceso remoto
   * terminó o que quedó inequívocamente ausente: decir «parado» antes de tiempo es mentir.
   */
  async cancel(runId: string, user: UserIdentity, requestId: string): Promise<Run> {
    const run = this.require(runId);
    if (isTerminalStatus(run.status)) return run;

    if (run.steeringIntoRunId) {
      // Sólo se puede parar un mensaje que se está entregando si todavía nadie lo recogió.
      const target = this.require(run.steeringIntoRunId);
      const spoolRoot = this.#spoolRootOf(target);
      const revoked = await this.#deps.runner.revoke({
        host: target.executionHost, runId: target.id, messageId: runId, ...(spoolRoot ? { spoolRoot } : {}),
      });
      if (!revoked) {
        throw new JarvisError('CONFLICT', 'el agente ya está recibiendo este mensaje', { scope: { runId } });
      }
      this.#deps.repository.clearSteer(runId);
    }

    const at = this.#deps.clock.nowIso();
    if (run.status !== 'cancelling') {
      this.#deps.repository.appendBatch(runId, [
        { type: 'run.cancel_requested', at, payload: { by: user.username } },
      ], { cancelRequestedAt: at });
      this.transition(runId, 'cancelling', { reason: 'operator interrupt' });
    }

    this.#deps.audit.record({
      actorUser: user.username, eventType: 'run.cancel_requested', requestId,
      runId, workspaceId: run.workspaceId, host: run.executionHost,
    });

    try {
      await this.#deps.runner.cancel({
        host: run.executionHost, runId, ...(this.#spoolRootOf(run) ? { spoolRoot: this.#spoolRootOf(run) as string } : {}),
      });
    } catch (error) {
      // No se pudo hablar con el host: el run se queda en `cancelling` y Health lo enseña. No se
      // finge una cancelación que no se ha podido confirmar.
      this.#deps.repository.appendBatch(runId, [{
        type: 'agent.error', at: this.#deps.clock.nowIso(),
        payload: { message: `could not signal the runner: ${(error as Error).message}`, code: 'HOST_UNREACHABLE' },
      }]);
      this.#deps.bus.notify(runId);
    }
    return this.require(runId);
  }

  /**
   * La señal amable pedida por el propio sistema, no por una persona: es lo que manda el
   * supervisor cuando se agota el plazo.
   *
   * Existe para que la raíz del spool salga **del run**, como en los otros dos caminos de
   * cancelación. Llamando al runner directamente, esa raíz venía de la configuración de hoy —que
   * puede ser `~/.local/state/…` sin expandir—, `spoolLayout` lanzaba «must be an absolute path» y
   * un `.catch` se lo tragaba: la señal amable no salía nunca y el trabajo sólo moría cinco
   * segundos después, a lo bruto, en la escalada.
   */
  async signalStop(runId: string): Promise<void> {
    const run = this.require(runId);
    const spoolRoot = this.#spoolRootOf(run);
    await this.#deps.runner.cancel({
      host: run.executionHost, runId, ...(spoolRoot ? { spoolRoot } : {}),
    });
  }

  /** Segundo intento, más duro, cuando el agente ignoró la señal amable. */
  async escalateCancel(runId: string): Promise<void> {
    const run = this.require(runId);
    if (isTerminalStatus(run.status)) return;
    await this.#deps.runner.cancel({
      host: run.executionHost, runId, escalate: true,
      ...(this.#spoolRootOf(run) ? { spoolRoot: this.#spoolRootOf(run) as string } : {}),
    });
  }

  /** Reintentar es un run nuevo enlazado al anterior: nunca se rebobina el original. */
  async retry(runId: string, user: UserIdentity, requestId: string): Promise<{ run: Run; target: TargetPlan; replayed: boolean }> {
    const previous = this.require(runId);
    if (!isTerminalStatus(previous.status)) {
      throw new JarvisError('CONFLICT', 'the run has not finished yet', { scope: { runId } });
    }
    if (previous.delegatedBy) throw new JarvisError('CONFLICT', 'lo encargó otro agente: repite el trabajo que lo pidió', { scope: { runId } });
    const row = this.#deps.repository.row(runId);
    const use = storedAskedTools(row?.asked_tools);
    const created = await this.create({
      workspaceId: previous.workspaceId,
      prompt: row?.prompt ?? '',
      permissionProfile: previous.permissionProfile,
      model: previous.model,
      effort: previous.effort ?? null,
      ...(row?.media ? { media: true } : {}),
      ...(use ? { use } : {}),
    }, user, requestId);
    this.#deps.repository.db.prepare('UPDATE runs SET parent_run_id = ?, attempt = ? WHERE id = ?')
      .run(previous.id, previous.attempt + 1, created.run.id);
    return { ...created, run: this.require(created.run.id) };
  }
}
