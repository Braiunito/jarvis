/**
 * Persistencia de runs y de su event log.
 *
 * Dos invariantes viven aquí y en ningún otro sitio:
 *   · insertar un evento y avanzar `last_event_seq` ocurre en la misma transacción;
 *   · `remote_cursor_bytes` (cómo lee el core) y `seq` (identidad pública) son cosas distintas.
 */
import type { Database as Db } from 'better-sqlite3';
import { humanLine, type Run, type RunEvent, type RunEventType, type RunStatus } from '@jarvis/contracts';

export interface RunRow {
  id: string;
  workspace_id: string;
  created_by: string;
  provider: string;
  session_id: string | null;
  prompt: string;
  work_host: string;
  execution_host: string;
  strategy: string;
  strategy_reason: string | null;
  cwd: string | null;
  permission_profile: string;
  model: string | null;
  status: string;
  attempt: number;
  parent_run_id: string | null;
  remote_name: string | null;
  remote_spool_dir: string | null;
  remote_cursor_bytes: number;
  last_event_seq: number;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
  cancel_requested_at: string | null;
  deadline_at: string | null;
  exit_code: number | null;
  error_code: string | null;
  error_message: string | null;
  result_ok: number | null;
  result_summary: string | null;
  acknowledged_at: string | null;
  title: string | null;
  acknowledged_by: string | null;
  starts_session: number | null;
  media: number;
  asked_tools: string | null;
  delegated_by: string | null;
  delegated_call: string | null;
  effort: string | null;
  reported_model: string | null;
  reported_effort: string | null;
  injectable: number;
  steer_target_run_id: string | null;
  steer_claimed: number;
  steered_into_run_id: string | null;
}

/**
 * El prompt, listo para una lista: la frase que escribió la persona, en una línea y recortada, sin
 * nada de lo que Jarvis o la CLI le ponen alrededor.
 */
export const promptPreview = (prompt: string | null | undefined): string | null => humanLine(prompt, 500);

export const toRun = (row: RunRow): Run => ({
  id: row.id,
  workspaceId: row.workspace_id,
  createdBy: row.created_by,
  provider: row.provider as Run['provider'],
  sessionId: row.session_id,
  workHost: row.work_host,
  executionHost: row.execution_host,
  strategy: row.strategy as Run['strategy'],
  strategyReason: row.strategy_reason,
  cwd: row.cwd,
  permissionProfile: row.permission_profile as Run['permissionProfile'],
  model: row.model,
  effort: row.effort,
  reportedModel: row.reported_model,
  reportedEffort: row.reported_effort,
  injectable: row.injectable === 1,
  steeringIntoRunId: row.steer_target_run_id,
  steeredIntoRunId: row.steered_into_run_id,
  status: row.status as RunStatus,
  attempt: row.attempt,
  parentRunId: row.parent_run_id,
  remoteName: row.remote_name,
  lastEventSeq: row.last_event_seq,
  createdAt: row.created_at,
  startedAt: row.started_at,
  finishedAt: row.finished_at,
  cancelRequestedAt: row.cancel_requested_at,
  exitCode: row.exit_code,
  errorCode: row.error_code,
  errorMessage: row.error_message,
  resultOk: row.result_ok === null ? null : row.result_ok === 1,
  resultSummary: row.result_summary,
  acknowledgedAt: row.acknowledged_at ?? null,
  startsSession: row.starts_session === 1,
  delegatedBy: row.delegated_by ?? null,
  promptPreview: promptPreview(row.prompt),
  title: row.title ?? null,
});

export interface NewRunRecord {
  id: string;
  workspaceId: string;
  createdBy: string;
  provider: string;
  sessionId: string | null;
  prompt: string;
  workHost: string;
  executionHost: string;
  strategy: string;
  strategyReason: string | null;
  cwd: string | null;
  permissionProfile: string;
  model: string | null;
  effort?: string | null;
  attempt: number;
  parentRunId: string | null;
  remoteName: string;
  remoteSpoolDir: string;
  createdAt: string;
  deadlineAt: string | null;
  /** Estrena la conversación en vez de continuarla. */
  startsSession?: boolean;
  media?: boolean;
  askedTools?: string | null;
  delegated?: { by: string; call: string; title: string } | null;
}

export interface EventInput {
  type: RunEventType;
  payload: unknown;
  at: string;
}

export class RunRepository {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  get db(): Db { return this.#db; }

  insert(record: NewRunRecord): void {
    this.#db.prepare(`INSERT INTO runs
      (id, workspace_id, created_by, provider, session_id, prompt, work_host, execution_host,
       strategy, strategy_reason, cwd, permission_profile, model, status, attempt, parent_run_id,
       remote_name, remote_spool_dir, remote_cursor_bytes, last_event_seq, created_at, deadline_at,
       starts_session, effort, media, asked_tools, delegated_by, delegated_call, title)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'queued', ?, ?, ?, ?, 0, -1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      record.id, record.workspaceId, record.createdBy, record.provider, record.sessionId,
      record.prompt, record.workHost, record.executionHost, record.strategy, record.strategyReason,
      record.cwd, record.permissionProfile, record.model, record.attempt, record.parentRunId,
      record.remoteName, record.remoteSpoolDir, record.createdAt, record.deadlineAt,
      record.startsSession ? 1 : 0, record.effort ?? null, record.media ? 1 : 0,
      record.askedTools ?? null, record.delegated?.by ?? null, record.delegated?.call ?? null, record.delegated?.title ?? null,
    );
  }

  setInjectable(runId: string, injectable: boolean): void {
    this.#db.prepare('UPDATE runs SET injectable = ? WHERE id = ?').run(injectable ? 1 : 0, runId);
  }

  /** Lo que el agente cuenta de sí mismo. Un dato ausente no borra el que ya había. */
  setReported(runId: string, { model, effort }: { model?: string | null; effort?: string | null }): void {
    this.#db.prepare('UPDATE runs SET reported_model = COALESCE(?, reported_model), reported_effort = COALESCE(?, reported_effort) WHERE id = ?')
      .run(model ?? null, effort ?? null, runId);
  }

  /**
   * Reserva un trabajo en cola para entregarlo dentro de otro. Sólo gana una vez, y sólo mientras
   * siga en cola: es lo que impide que un doble toque mande el mensaje dos veces.
   */
  claimSteer(runId: string, targetRunId: string): boolean {
    return this.#db.prepare(
      "UPDATE runs SET steer_target_run_id = ?, steer_claimed = 0 WHERE id = ? AND status = 'queued' AND steer_target_run_id IS NULL",
    ).run(targetRunId, runId).changes === 1;
  }

  markSteerClaimed(runId: string): void {
    this.#db.prepare('UPDATE runs SET steer_claimed = 1 WHERE id = ?').run(runId);
  }

  clearSteer(runId: string): void {
    this.#db.prepare('UPDATE runs SET steer_target_run_id = NULL, steer_claimed = 0 WHERE id = ?').run(runId);
  }

  completeSteer(runId: string, targetRunId: string): void {
    this.#db.prepare('UPDATE runs SET steered_into_run_id = ?, steer_target_run_id = NULL WHERE id = ?')
      .run(targetRunId, runId);
  }

  /** Los trabajos en cola que se estaban entregando dentro de éste. */
  steeringInto(targetRunId: string): RunRow[] {
    return this.#db.prepare("SELECT * FROM runs WHERE steer_target_run_id = ? AND status = 'queued'")
      .all(targetRunId) as RunRow[];
  }

  steeredInto(targetRunId: string): string[] {
    return (this.#db.prepare('SELECT id FROM runs WHERE steered_into_run_id = ?').all(targetRunId) as Array<{ id: string }>)
      .map((row) => row.id);
  }

  row(runId: string): RunRow | null {
    return (this.#db.prepare('SELECT * FROM runs WHERE id = ?').get(runId) as RunRow | undefined) ?? null;
  }

  find(runId: string): Run | null {
    const row = this.row(runId);
    return row ? toRun(row) : null;
  }

  listByWorkspace(workspaceId: string, limit = 50): Run[] {
    return (this.#db.prepare('SELECT * FROM runs WHERE workspace_id = ? AND delegated_by IS NULL ORDER BY created_at DESC LIMIT ?')
      .all(workspaceId, limit) as RunRow[]).map(toRun);
  }

  listRecent(limit = 50): Run[] {
    return (this.#db.prepare('SELECT * FROM runs WHERE delegated_by IS NULL ORDER BY created_at DESC LIMIT ?')
      .all(limit) as RunRow[]).map(toRun);
  }

  /**
   * Dar por visto lo que pedía atención.
   *
   * Sin `runId` se dan por vistos todos los que reclaman ahora mismo, que es lo que hace falta
   * cuando la lista lleva días arrastrando fallos ya resueltos.
   */
  acknowledge(user: string, at: string, runId?: string): number {
    const statuses = ['failed', 'timed_out', 'waiting'];
    const placeholders = statuses.map(() => '?').join(', ');
    const result = runId
      ? this.#db.prepare('UPDATE runs SET acknowledged_at = ?, acknowledged_by = ? WHERE id = ? AND acknowledged_at IS NULL')
        .run(at, user, runId)
      : this.#db.prepare(
        `UPDATE runs SET acknowledged_at = ?, acknowledged_by = ? WHERE acknowledged_at IS NULL AND status IN (${placeholders})`,
      ).run(at, user, ...statuses);
    return result.changes;
  }

  listByStatus(statuses: readonly RunStatus[]): Run[] {
    const placeholders = statuses.map(() => '?').join(', ');
    return (this.#db.prepare(`SELECT * FROM runs WHERE status IN (${placeholders}) ORDER BY created_at`)
      .all(...statuses) as RunRow[]).map(toRun);
  }

  /** Los que encargó el agente de este trabajo, con la llamada que pidió cada uno. */
  delegatedTo(runId: string): Array<{ call: string; run: Run }> {
    return (this.#db.prepare('SELECT * FROM runs WHERE delegated_by = ? ORDER BY created_at').all(runId) as RunRow[])
      .map((row) => ({ call: row.delegated_call ?? '', run: toRun(row) }));
  }

  setTitle(runId: string, title: string | null): void {
    this.#db.prepare('UPDATE runs SET title = ? WHERE id = ?').run(title, runId);
  }

  /** Los modelos que se han pedido al mandar trabajo, con la última vez que se pidió cada uno. */
  modelsUsed(): Array<{ provider: string; model: string; at: string }> {
    return this.#db.prepare(
      "SELECT provider, model, MAX(created_at) AS at FROM runs WHERE model IS NOT NULL AND model <> '' AND delegated_by IS NULL GROUP BY provider, model",
    ).all() as Array<{ provider: string; model: string; at: string }>;
  }

  /** Los que lanzó la persona. Los encargados tienen su propio tope, por trabajo. */
  countActive(): number {
    return (this.#db.prepare(
      "SELECT COUNT(*) AS n FROM runs WHERE delegated_by IS NULL AND status IN ('queued','preparing','running','waiting','cancelling')",
    ).get() as { n: number }).n;
  }

  /**
   * El trabajo que tiene ahora mismo el turno en esta conversación, si hay alguno.
   *
   * Dos agentes reanudando la misma sesión a la vez no es lentitud: es historial remoto corrupto,
   * contexto divergente y ficheros editados en conflicto, con una respuesta que ni siquiera
   * corresponde al orden que se ve en Jarvis. El turno es por conversación, no global.
   *
   * Un agente encargado tampoco cuenta: no toca la sesión, y trabaja mientras lo espera quien sí.
   *
   * `queued` no cuenta: un trabajo en cola todavía no ha tocado nada. Se ordena por creación para
   * que la cola sea la que se ve, primero el que llegó primero.
   */
  activeInWorkspace(workspaceId: string, exceptRunId?: string): { id: string; status: string } | null {
    const row = this.#db.prepare(
      "SELECT id, status FROM runs WHERE workspace_id = ? AND id <> ? AND delegated_by IS NULL"
      + " AND status IN ('preparing','running','waiting','cancelling')"
      + ' ORDER BY created_at LIMIT 1',
    ).get(workspaceId, exceptRunId ?? '') as { id: string; status: string } | undefined;
    return row ?? null;
  }

  events(runId: string, { afterSeq = -1, limit = 5000 }: { afterSeq?: number; limit?: number } = {}): RunEvent[] {
    const rows = this.#db.prepare(
      'SELECT run_id, seq, at, type, payload_json, compacted FROM run_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?',
    ).all(runId, afterSeq, limit) as Array<{ run_id: string; seq: number; at: string; type: string; payload_json: string; compacted: number }>;
    return rows.map((row) => ({
      runId: row.run_id,
      seq: row.seq,
      at: row.at,
      type: row.type as RunEventType,
      payload: JSON.parse(row.payload_json) as unknown,
      ...(row.compacted ? { compacted: true } : {}),
    }));
  }

  /** Lo último de lo que se quejó el agente: más útil que el código con el que salió su proceso. */
  lastAgentError(runId: string): string | null {
    const row = this.#db.prepare("SELECT payload_json FROM run_events WHERE run_id = ? AND type = 'agent.error' ORDER BY seq DESC LIMIT 1").get(runId) as { payload_json: string } | undefined;
    const message = row ? (JSON.parse(row.payload_json) as { message?: unknown }).message : null;
    return typeof message === 'string' && message.trim() ? message : null;
  }

  /**
   * Lo último que dijo el agente en este run, mirando **todo** el trabajo y no una lectura suelta.
   *
   * Sirve de resumen cuando el evento final no repite la respuesta —Codex cierra el turno con
   * métricas y sin texto—. Buscarlo en memoria no valía: el texto y el cierre llegan casi siempre
   * en sondeos distintos, con lo que el resultado se guardaba vacío justo en el caso frecuente.
   *
   * Se salta los eventos compactados: de esos ya no queda texto, sólo su huella (ADR-007).
   */
  lastAgentText(runId: string): string | null {
    const row = this.#db.prepare(
      "SELECT payload_json FROM run_events WHERE run_id = ? AND type = 'agent.text' AND compacted = 0"
      + ' ORDER BY seq DESC LIMIT 1',
    ).get(runId) as { payload_json: string } | undefined;
    if (!row) return null;
    try {
      const payload = JSON.parse(row.payload_json) as { text?: unknown };
      return typeof payload.text === 'string' && payload.text.trim() ? payload.text : null;
    } catch {
      return null;
    }
  }

  /**
   * Confirma un lote: eventos, cursor y estado en una sola transacción.
   *
   * Si el proceso muere antes del commit se releen bytes; si muere después, el cursor persistido
   * evita duplicarlos. Esa es toda la defensa contra eventos repetidos, y por eso vive junta.
   */
  appendBatch(runId: string, events: EventInput[], patch: {
    cursorBytes?: number;
    status?: RunStatus;
    startedAt?: string | null;
    finishedAt?: string | null;
    exitCode?: number | null;
    errorCode?: string | null;
    errorMessage?: string | null;
    resultOk?: boolean | null;
    resultSummary?: string | null;
    sessionId?: string | null;
    cancelRequestedAt?: string | null;
  } = {}): { firstSeq: number; lastSeq: number } {
    return this.#db.transaction(() => {
      const row = this.row(runId);
      if (!row) throw new Error(`unknown run ${runId}`);
      let seq = row.last_event_seq;
      const insert = this.#db.prepare(
        'INSERT INTO run_events (run_id, seq, at, type, payload_json, payload_bytes) VALUES (?, ?, ?, ?, ?, ?)',
      );
      const firstSeq = seq + 1;
      for (const event of events) {
        seq += 1;
        const json = JSON.stringify(event.payload ?? null);
        insert.run(runId, seq, event.at, event.type, json, Buffer.byteLength(json, 'utf8'));
      }

      const sets: string[] = ['last_event_seq = ?'];
      const values: unknown[] = [seq];
      const set = (column: string, value: unknown): void => { sets.push(`${column} = ?`); values.push(value); };

      if (patch.cursorBytes !== undefined) set('remote_cursor_bytes', patch.cursorBytes);
      if (patch.status !== undefined) set('status', patch.status);
      if (patch.startedAt !== undefined) set('started_at', patch.startedAt);
      if (patch.finishedAt !== undefined) set('finished_at', patch.finishedAt);
      if (patch.exitCode !== undefined) set('exit_code', patch.exitCode);
      if (patch.errorCode !== undefined) set('error_code', patch.errorCode);
      if (patch.errorMessage !== undefined) set('error_message', patch.errorMessage);
      if (patch.resultOk !== undefined) set('result_ok', patch.resultOk === null ? null : patch.resultOk ? 1 : 0);
      if (patch.resultSummary !== undefined) set('result_summary', patch.resultSummary);
      if (patch.sessionId !== undefined) set('session_id', patch.sessionId);
      if (patch.cancelRequestedAt !== undefined) set('cancel_requested_at', patch.cancelRequestedAt);

      values.push(runId);
      this.#db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE id = ?`).run(...values);
      return { firstSeq, lastSeq: seq };
    })();
  }

  updateCursor(runId: string, cursorBytes: number): void {
    this.#db.prepare('UPDATE runs SET remote_cursor_bytes = ? WHERE id = ?').run(cursorBytes, runId);
  }

  // ---- idempotencia -------------------------------------------------------

  findIdempotent(scope: string, key: string): { requestHash: string; resourceId: string | null; responseJson: string | null } | null {
    const row = this.#db.prepare(
      'SELECT request_hash, resource_id, response_json FROM idempotency_keys WHERE scope = ? AND key = ?',
    ).get(scope, key) as { request_hash: string; resource_id: string | null; response_json: string | null } | undefined;
    if (!row) return null;
    return { requestHash: row.request_hash, resourceId: row.resource_id, responseJson: row.response_json };
  }

  /**
   * Reserva la clave, y sólo la gana uno.
   *
   * `DO NOTHING` en vez de `DO UPDATE` porque una clave ya resuelta apunta a un recurso que existe:
   * pisar su `response_json` con el de otra ejecución dejaba la fila diciendo «este run» y
   * devolviendo el destino de otro, que es la peor combinación posible — una respuesta coherente
   * sobre un trabajo equivocado.
   *
   * Quien pierde recibe la fila que ganó y devuelve ese recurso, que es exactamente lo que la
   * idempotencia promete: la misma petición, el mismo resultado, una sola vez.
   */
  claimIdempotent(
    scope: string,
    key: string,
    requestHash: string,
    resource: { type: string; id: string },
    responseJson: string,
    createdAt: string,
    expiresAt: string,
  ): { won: boolean; existing: { requestHash: string; resourceId: string | null; responseJson: string | null } | null } {
    const result = this.#db.prepare(`INSERT INTO idempotency_keys
      (scope, key, request_hash, resource_type, resource_id, response_json, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (scope, key) DO NOTHING`)
      .run(scope, key, requestHash, resource.type, resource.id, responseJson, createdAt, expiresAt);
    if (result.changes > 0) return { won: true, existing: null };
    return { won: false, existing: this.findIdempotent(scope, key) };
  }
}
