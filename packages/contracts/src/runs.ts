import { Type, type Static } from '@sinclair/typebox';
import { HostName, Iso8601, PermissionProfile, Provider, Strategy } from './common.js';
import { TargetPlan } from './target.js';
import { Effort, ModelId } from './models.js';

/**
 * Estados de un run. `interrupted` del stack viejo se normaliza a `cancelled`; el motivo viaja
 * en el evento, no en el nombre del estado.
 */
export const RUN_STATUSES = [
  'queued',
  'preparing',
  'running',
  'waiting',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'timed_out',
] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const RunStatusSchema = Type.Union(RUN_STATUSES.map((s) => Type.Literal(s)));

export const TERMINAL_RUN_STATUSES = ['completed', 'failed', 'cancelled', 'timed_out'] as const;
export type TerminalRunStatus = (typeof TERMINAL_RUN_STATUSES)[number];
export const isTerminalStatus = (status: RunStatus): status is TerminalRunStatus =>
  (TERMINAL_RUN_STATUSES as readonly string[]).includes(status);

/**
 * Transiciones permitidas. Una transición fuera de esta tabla es un fallo de programación y se
 * trata como tal: se lanza `INVALID_TRANSITION`, no se «arregla» silenciosamente.
 */
export const RUN_TRANSITIONS: Readonly<Record<RunStatus, readonly RunStatus[]>> = Object.freeze({
  queued: ['preparing', 'cancelling', 'cancelled', 'failed'],
  preparing: ['running', 'cancelling', 'failed', 'completed', 'cancelled', 'timed_out'],
  running: ['waiting', 'cancelling', 'completed', 'failed', 'timed_out'],
  waiting: ['running', 'cancelling', 'completed', 'failed', 'timed_out'],
  cancelling: ['cancelled', 'completed', 'failed', 'timed_out'],
  completed: [],
  failed: [],
  cancelled: [],
  timed_out: [],
});

export const canTransition = (from: RunStatus, to: RunStatus): boolean =>
  (RUN_TRANSITIONS[from] as readonly string[]).includes(to);

export const ToolEvent = Type.Object({
  id: Type.Optional(Type.String()),
  name: Type.Optional(Type.String()),
  input: Type.Optional(Type.Unknown()),
  output: Type.Optional(Type.String()),
  status: Type.Optional(Type.Union([
    Type.Literal('started'), Type.Literal('completed'), Type.Literal('error'),
  ])),
  /** La herramienta que lanzó al agente que dio este paso. Sin él, lo dio el agente principal. */
  parent: Type.Optional(Type.String()),
  /** Marcado cuando el payload se recortó; nunca se trunca en silencio. */
  truncated: Type.Optional(Type.Boolean()),
  originalBytes: Type.Optional(Type.Integer()),
});
export type ToolEvent = Static<typeof ToolEvent>;

/** Lo que produce un adapter tras normalizar la salida cruda de un CLI. */
export const AgentEvent = Type.Union([
  Type.Object({
    type: Type.Literal('started'),
    sessionId: Type.Optional(Type.String()),
    model: Type.Optional(Type.String()),
    cwd: Type.Optional(Type.String()),
    permissionMode: Type.Optional(Type.String()),
    tools: Type.Optional(Type.Array(Type.String())),
  }),
  Type.Object({ type: Type.Literal('text'), text: Type.String(), sessionId: Type.Optional(Type.String()) }),
  Type.Object({ type: Type.Literal('reasoning'), text: Type.String(), sessionId: Type.Optional(Type.String()) }),
  Type.Object({ type: Type.Literal('tool'), tool: ToolEvent, sessionId: Type.Optional(Type.String()) }),
  Type.Object({
    type: Type.Literal('result'),
    ok: Type.Boolean(),
    text: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    sessionId: Type.Optional(Type.String()),
    usage: Type.Optional(Type.Unknown()),
    costUsd: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
    durationMs: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
    turns: Type.Optional(Type.Union([Type.Number(), Type.Null()])),
    stopReason: Type.Optional(Type.String()),
  }),
  Type.Object({ type: Type.Literal('error'), message: Type.String(), payload: Type.Optional(Type.Unknown()) }),
  Type.Object({ type: Type.Literal('raw'), payload: Type.Optional(Type.Unknown()), text: Type.Optional(Type.String()), note: Type.Optional(Type.String()) }),
]);
export type AgentEvent = Static<typeof AgentEvent>;

export const RUN_EVENT_TYPES = [
  'run.status',
  'run.target',
  'run.cancel_requested',
  /** Un mensaje que se intenta entregar, o se entregó, dentro de un turno en marcha. */
  'run.steer',
  'runner.stderr',
  'agent.started',
  'agent.text',
  'agent.reasoning',
  'agent.tool',
  'agent.result',
  'agent.error',
  'agent.raw',
] as const;
export type RunEventType = (typeof RUN_EVENT_TYPES)[number];

/**
 * Un evento confirmado. `seq` es identidad pública y durable: empieza en 0 por run, nunca se
 * reutiliza ni se renumera, ni siquiera al compactar.
 */
export const RunEvent = Type.Object({
  runId: Type.String(),
  seq: Type.Integer({ minimum: 0 }),
  at: Iso8601,
  type: Type.Union(RUN_EVENT_TYPES.map((t) => Type.Literal(t))),
  payload: Type.Unknown(),
  /** El payload pesado fue reemplazado por metadata; la fila y el `seq` siguen ahí. */
  compacted: Type.Optional(Type.Boolean()),
});
export type RunEvent = Static<typeof RunEvent>;

export const Run = Type.Object({
  id: Type.String(),
  workspaceId: Type.String(),
  createdBy: Type.String(),
  provider: Provider,
  sessionId: Type.Union([Type.String(), Type.Null()]),
  workHost: HostName,
  executionHost: HostName,
  strategy: Strategy,
  strategyReason: Type.Union([Type.String(), Type.Null()]),
  cwd: Type.Union([Type.String(), Type.Null()]),
  permissionProfile: PermissionProfile,
  model: Type.Union([Type.String(), Type.Null()]),
  /** El esfuerzo que se pidió; `null` es el configurado en la máquina. */
  effort: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  /** Con qué modelo y esfuerzo dice el agente que está trabajando de verdad. */
  reportedModel: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  reportedEffort: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  /** Este trabajo en marcha admite mensajes nuevos dentro de su turno. */
  injectable: Type.Optional(Type.Boolean()),
  /** En cola, y ahora mismo entregándose dentro de este otro trabajo. */
  steeringIntoRunId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  /** Entregado dentro de este otro trabajo: la respuesta está en aquel turno. */
  steeredIntoRunId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  status: RunStatusSchema,
  attempt: Type.Integer({ minimum: 1 }),
  parentRunId: Type.Union([Type.String(), Type.Null()]),
  remoteName: Type.Union([Type.String(), Type.Null()]),
  lastEventSeq: Type.Integer({ minimum: -1 }),
  createdAt: Iso8601,
  startedAt: Type.Union([Iso8601, Type.Null()]),
  finishedAt: Type.Union([Iso8601, Type.Null()]),
  cancelRequestedAt: Type.Union([Iso8601, Type.Null()]),
  exitCode: Type.Union([Type.Integer(), Type.Null()]),
  errorCode: Type.Union([Type.String(), Type.Null()]),
  errorMessage: Type.Union([Type.String(), Type.Null()]),
  resultOk: Type.Union([Type.Boolean(), Type.Null()]),
  resultSummary: Type.Union([Type.String(), Type.Null()]),
  /**
   * Cuándo alguien dio este trabajo por visto.
   *
   * Sólo afecta a si sigue reclamando atención en la navegación: el trabajo, su estado y sus
   * eventos no cambian. Un contador que no se puede vaciar deja de mirarse.
   */
  acknowledgedAt: Type.Optional(Type.Union([Iso8601, Type.Null()])),
  /** Lo encargó el agente de este otro trabajo: es de usar y tirar y no sale en las listas. */
  delegatedBy: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  /** Este trabajo estrena la conversación: arranca el agente sin reanudar nada. */
  startsSession: Type.Optional(Type.Boolean()),
  /**
   * Lo que pidió la persona, recortado.
   *
   * Un trabajo se reconoce por lo que se pidió, no por su identificador: `rt40nhvqeujq` no le dice
   * nada a nadie. Va recortado y en una línea porque alimenta listas, no lectura; el prompt entero
   * sigue sin salir del core, que es donde tiene que estar.
   */
  promptPreview: Type.Union([Type.String({ maxLength: 500 }), Type.Null()]),
  /** El nombre que le puso la IA, si alguien se lo pidió. */
  title: Type.Optional(Type.Union([Type.String(), Type.Null()])),
});
export type Run = Static<typeof Run>;

/**
 * Herramientas de Jarvis que hay que usar sí o sí en un mensaje. El agente las tiene siempre; esto es
 * para cuando no se da cuenta. Los vídeos y WhatsApp van aparte: piden algo más que decirlo.
 */
export const AskedTools = Type.Object({
  /** Repartir trabajo con otros agentes: con uno concreto, o con el que elija. */
  agents: Type.Optional(Type.Union([Type.Literal('any'), Type.Literal('claude'), Type.Literal('codex'), Type.Literal('opencode')])),
  room: Type.Optional(Type.Boolean()),
  alert: Type.Optional(Type.Boolean()),
}, { additionalProperties: false });
export type AskedTools = Static<typeof AskedTools>;

export const CreateRunRequest = Type.Object({
  workspaceId: Type.String(),
  prompt: Type.String({ maxLength: 200_000 }),
  permissionProfile: Type.Optional(PermissionProfile),
  preferredStrategy: Type.Optional(Type.Union([Type.Literal('auto'), Type.Literal('A'), Type.Literal('B')])),
  /** Sin modelo, la CLI usa el que tenga configurado esa máquina. */
  model: Type.Optional(Type.Union([ModelId, Type.Null()])),
  effort: Type.Optional(Type.Union([Effort, Type.Null()])),
  attachmentIds: Type.Optional(Type.Array(Type.String())),
  /** Pedirle al agente que vea o escuche los vídeos y audios de este mensaje (MEDIA-01). */
  media: Type.Optional(Type.Boolean()),
  use: Type.Optional(AskedTools),
  /**
   * Los chats de WhatsApp que el agente tiene que leer en este mensaje. Los demás de esa persona los puede
   * abrir igual si le hacen falta (ADR-0011). Sólo para quien entró con su cuenta.
   */
  whatsapp: Type.Optional(Type.Object({
    account: Type.String({ maxLength: 64 }),
    chats: Type.Array(Type.String({ maxLength: 100 }), { minItems: 1, maxItems: 10 }),
    /** La zona de quien lo da: las horas de los mensajes se dicen en la suya. */
    timeZone: Type.Optional(Type.String({ maxLength: 64 })),
  }, { additionalProperties: false })),
  /** La zona de quien lo manda, para decirle las horas en la suya. */
  timeZone: Type.Optional(Type.String({ maxLength: 64 })),
  /*
   * Aquí **no** hay `startsSession`, y su ausencia es la garantía.
   *
   * Si un trabajo estrena la conversación o la continúa lo decide el servidor mirando lo que tiene
   * guardado, y no quien llama. Publicarlo dejaba que un cliente forzara reanudar una sesión que
   * todavía no existe —o estrenar encima de una que sí— y convertía un invariante en una
   * convención: sólo se cumplía mientras todas las interfaces se portaran bien y estuvieran al
   * día. Un invariante que depende de la buena fe del cliente no es un invariante.
   */
  /** Para que un doble toque en el móvil no cree dos runs. */
  idempotencyKey: Type.Optional(Type.String({ maxLength: 128 })),
});
export type CreateRunRequest = Static<typeof CreateRunRequest>;

/** De menos a más: cuánto puede tocar un agente. */
const PERMISSION_RANK: Readonly<Record<string, number>> = { safe: 0, auto: 1, yolo: 2 };

/**
 * Si un mensaje en cola puede entrar en el turno en marcha.
 *
 * El turno conserva su permiso, así que un mensaje que pedía menos no puede entrar: acabaría
 * ejecutándose con más del que la persona eligió. Lo usan el core, que decide, y la consola, que
 * no debe ofrecer lo que se le va a rechazar.
 */
export function canInject(
  message: Pick<Run, 'provider' | 'executionHost' | 'permissionProfile'>,
  target: Pick<Run, 'provider' | 'executionHost' | 'permissionProfile' | 'status' | 'injectable'>,
): boolean {
  return Boolean(target.injectable)
    && (target.status === 'running' || target.status === 'waiting')
    && message.provider === target.provider
    && message.executionHost === target.executionHost
    && (PERMISSION_RANK[message.permissionProfile] ?? 0) >= (PERMISSION_RANK[target.permissionProfile] ?? 0);
}

export const CreateRunResponse = Type.Object({
  run: Run,
  target: TargetPlan,
  /** true cuando la idempotency key ya había creado este run. */
  replayed: Type.Boolean(),
});
export type CreateRunResponse = Static<typeof CreateRunResponse>;

/**
 * «Enviar ahora» sobre un mensaje en cola.
 *
 * `inject`: se está metiendo en el turno en marcha. `interrupt`: ese trabajo no admite mensajes
 * a mitad de turno, así que se paró para que éste arranque ya.
 */
export const SendNowResponse = Type.Object({
  run: Run,
  mode: Type.Union([Type.Literal('inject'), Type.Literal('interrupt')]),
});
export type SendNowResponse = Static<typeof SendNowResponse>;
