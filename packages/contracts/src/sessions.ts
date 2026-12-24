import { Type, type Static } from '@sinclair/typebox';
import { HostName, Iso8601, Provider } from './common.js';

/**
 * La identidad de una sesión de agente. La posee el CLI remoto, no Jarvis: por eso viaja como
 * referencia y nunca como rowid del índice (ADR-005).
 */
export const SessionRef = Type.Object({
  host: HostName,
  provider: Provider,
  sessionId: Type.String({ minLength: 1, maxLength: 200 }),
});
export type SessionRef = Static<typeof SessionRef>;

export const SessionSummary = Type.Object({
  ref: SessionRef,
  title: Type.Union([Type.String(), Type.Null()]),
  cwd: Type.Union([Type.String(), Type.Null()]),
  sourceRoot: Type.Union([Type.String(), Type.Null()]),
  messageCount: Type.Union([Type.Integer(), Type.Null()]),
  startedAt: Type.Union([Iso8601, Type.Null()]),
  lastActivityAt: Type.Union([Iso8601, Type.Null()]),
  preview: Type.Union([Type.String(), Type.Null()]),
  /**
   * El último modelo con el que trabajó la sesión, según el índice.
   *
   * `null` cuando el índice no lo sabe, y también cuando lo que guarda no es un modelo: el
   * `<synthetic>` que Claude Code pone en sus propios mensajes o un proveedor a secas (`openai`).
   */
  model: Type.Union([Type.String(), Type.Null()]),
  /** Workspace ya abierto para esta sesión, si existe. */
  workspaceId: Type.Union([Type.String(), Type.Null()]),
  /**
   * El nombre que tiene ese workspace.
   *
   * El índice sólo sabe lo que puso la CLI, y eso es un hash en cuanto la sesión no tuvo un primer
   * mensaje aprovechable. Si aquí ya se le puso nombre —a mano o automáticamente— es el que hay
   * que enseñar: si no, renombrar un workspace no se nota al volver a la lista y parece que no se
   * guardó.
   */
  workspaceTitle: Type.Union([Type.String(), Type.Null()]),
  /** Quién le puso el nombre, si fue una persona o la IA a petición. */
  namedBy: Type.Optional(Type.Union([Type.Literal('user'), Type.Literal('ai')])),
  isFork: Type.Optional(Type.Boolean()),
  /**
   * Una sesión en la que nunca llegó a pasar nada.
   *
   * Lo decide el core con los contadores del índice, no con el nombre: que se llame
   * `Claude a758cca7` es una consecuencia —el índice cae a ese nombre cuando ningún mensaje de la
   * persona sirve para titular—, no la causa. Reanudar una de éstas da un agente sin contexto que
   * termina el turno sin decir nada, y eso se lee como un fallo de la aplicación.
   */
  empty: Type.Boolean(),
  /**
   * Si tiene sentido continuarla.
   *
   * `false` es una **afirmación del core**, no una sospecha: esta conversación no se puede
   * reanudar y tampoco se puede estrenar con su identificador. Es el caso de las sesiones que dejó
   * el puente del stack anterior —un archivo con una sola línea y ni un turno—, comprobado contra
   * las máquinas: `--resume` responde «no conversation found» y `--session-id` responde «already
   * in use» (HZ-27). Lo único que queda ahí es empezar una conversación nueva.
   *
   * No es lo mismo que `empty`, y confundirlos rompe algo que funciona: una sesión estrenada desde
   * Jarvis todavía sin turnos también está vacía, y **sí** es utilizable — su primer trabajo es
   * justo el que la crea.
   */
  resumable: Type.Boolean(),
});
export type SessionSummary = Static<typeof SessionSummary>;

export const TranscriptMessage = Type.Object({
  role: Type.Union([Type.Literal('user'), Type.Literal('assistant'), Type.Literal('system'), Type.Literal('tool')]),
  at: Type.Union([Iso8601, Type.Null()]),
  text: Type.String(),
  /**
   * Qué es esta línea en realidad.
   *
   * Los comandos que se teclean en la CLI (`/model`), su salida y las notas que inyecta la
   * herramienta llegan con `role: "user"` porque así los guarda el fichero de sesión. Sin esto se
   * leen como algo que escribió una persona —y el titulador se lo cree.
   */
  kind: Type.Union([
    Type.Literal('text'),
    Type.Literal('command'),
    Type.Literal('command-output'),
    Type.Literal('note'),
  ]),
  /** Forma corta y legible de lo que no es texto de la persona. */
  label: Type.Union([Type.String(), Type.Null()]),
  /** De dónde viene lo que se muestra: importado, escrito aquí, salida de tool, evidencia. */
  provenance: Type.Union([
    Type.Literal('remote-transcript'),
    Type.Literal('jarvis-run'),
    Type.Literal('litechat-import'),
    Type.Literal('system'),
  ]),
});
export type TranscriptMessage = Static<typeof TranscriptMessage>;

/** Frescura por host: un índice viejo sigue siendo usable si se dice cuándo se miró. */
export const HostFreshness = Type.Object({
  host: HostName,
  lastSyncAt: Type.Union([Iso8601, Type.Null()]),
  ageSeconds: Type.Union([Type.Integer(), Type.Null()]),
  sessionCount: Type.Integer(),
  status: Type.Union([Type.Literal('ok'), Type.Literal('stale'), Type.Literal('failed'), Type.Literal('unknown')]),
  error: Type.Union([Type.String(), Type.Null()]),
});
export type HostFreshness = Static<typeof HostFreshness>;

export const SessionSearchQuery = Type.Object({
  q: Type.Optional(Type.String({ maxLength: 200 })),
  host: Type.Optional(HostName),
  provider: Type.Optional(Provider),
  limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
  cursor: Type.Optional(Type.String({ maxLength: 512 })),
});
export type SessionSearchQuery = Static<typeof SessionSearchQuery>;

export const SessionSearchResult = Type.Object({
  sessions: Type.Array(SessionSummary),
  nextCursor: Type.Union([Type.String(), Type.Null()]),
  freshness: Type.Array(HostFreshness),
  stale: Type.Boolean(),
  /**
   * El índice devolvió tantas como se le pidieron, así que hay más y no se están viendo.
   *
   * Se dice en vez de callarlo: una lista recortada en silencio es la peor clase de dato, porque
   * quien la mira concluye que lo que falta no existe.
   */
  truncated: Type.Boolean(),
  fetchedAt: Iso8601,
  /**
   * Cuándo terminó el índice su último barrido de la flota; `null` si no ha hecho ninguno.
   *
   * Es lo que separa «la flota no tiene sesiones» de «el índice todavía no ha mirado». Sin este
   * dato las dos cosas se ven igual —una lista vacía— y la lectura que se hace es la equivocada.
   */
  indexScannedAt: Type.Optional(Type.Union([Iso8601, Type.Null()])),
});
export type SessionSearchResult = Static<typeof SessionSearchResult>;
