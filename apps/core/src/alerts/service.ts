/**
 * La bandeja de alertas y quien las hace sonar.
 *
 * Guardar y avisar son dos pasos y el primero no depende del segundo: una alerta existe en cuanto
 * está en la base, llegue o no a algún teléfono. El envío push es lo accesorio — un servicio de
 * push caído, un dispositivo que ya no existe o una red que no sale no pueden hacer que se pierda
 * lo que alguien quería contar.
 */
import { createHash } from 'node:crypto';
import type { Database as Db } from 'better-sqlite3';
import { Value } from '@sinclair/typebox/value';
import {
  ALERT_DETAIL_MAX, ALERT_IMPORTANCES, ALERT_ORIGIN_KINDS, CreateAlertRequest, JarvisError, PushSubscriptionRequest,
  UpdateAlertRequest, alertImportanceRank,
  type Alert, type AlertAction, type AlertImportance, type AlertList, type AlertOrigin, type AlertOriginKind,
  type AlertPushPayload, type PushDevice, type PushStatus,
} from '@jarvis/contracts';
import type { Clock } from '../platform/clock.js';
import { opaqueId } from '../platform/ids.js';
import {
  assertVapidKeys, generateVapidKeys, sendPush as defaultSendPush, type PushUrgency, type VapidKeys,
} from './webpush.js';

interface AlertRow {
  id: string;
  created_at: string;
  importance: string;
  title: string;
  body: string | null;
  link: string | null;
  origin_kind: string;
  origin_host: string;
  origin_app: string | null;
  remote_ip: string | null;
  read_at: string | null;
  pushed_to: number;
  detail: string | null;
  actions: string | null;
  alert_key: string | null;
  updated_at: string | null;
  revision: number;
  repeat_count: number;
}

interface SubscriptionRow {
  endpoint: string;
  id: string;
  p256dh: string;
  auth: string;
  user_id: string;
  label: string | null;
  min_importance: string;
  created_at: string;
  last_ok_at: string | null;
  last_error: string | null;
  failures: number;
}

const toAlert = (row: AlertRow): Alert => ({
  id: row.id,
  createdAt: row.created_at,
  importance: row.importance as AlertImportance,
  title: row.title,
  body: row.body,
  link: row.link,
  origin: { kind: row.origin_kind as AlertOriginKind, host: row.origin_host, app: row.origin_app },
  readAt: row.read_at,
  pushedTo: row.pushed_to,
  detail: row.detail,
  actions: parseActions(row.actions),
  key: row.alert_key,
  updatedAt: row.updated_at ?? row.created_at,
  revision: row.revision ?? 1,
  count: row.repeat_count ?? 1,
});

function parseActions(raw: string | null): AlertAction[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is AlertAction => Boolean(item && typeof item === 'object' && 'label' in item && 'href' in item)) : [];
  } catch {
    return [];
  }
}

/** El id de un dispositivo: resume el endpoint sin enseñarlo, que con él se le podría escribir. */
export const deviceId = (endpoint: string): string =>
  createHash('sha256').update(endpoint).digest('hex').slice(0, 16);

const serviceOf = (endpoint: string): string => {
  try {
    return new URL(endpoint).host;
  } catch {
    return 'desconocido';
  }
};

const toDevice = (row: SubscriptionRow): PushDevice => ({
  id: row.id,
  label: row.label,
  service: serviceOf(row.endpoint),
  minImportance: row.min_importance as AlertImportance,
  createdAt: row.created_at,
  lastOkAt: row.last_ok_at,
  lastError: row.last_error,
});

/**
 * Un enlace sólo puede llevar a la consola o a una web: nada de `javascript:` ni `data:`, que en el
 * `href` de la lista o en el `openWindow` del service worker ejecutarían lo que mande la API.
 */
function safeLink(link: string | undefined | null): string | null {
  if (!link) return null;
  if (link.startsWith('/') && !link.startsWith('//')) return link;
  try {
    const url = new URL(link);
    if (url.protocol === 'https:' || url.protocol === 'http:') return url.toString();
  } catch {
    // cae abajo
  }
  throw new JarvisError('VALIDATION_FAILED', 'link must be a console path (/runs/…) or an http(s) URL');
}

/**
 * El destino de una alerta: `link`, `href` y `redirect` son la misma cosa con tres nombres, porque
 * cada cliente la llama distinto. Si llegan varios y no coinciden, mejor un error que elegir mal.
 */
export function resolveLink(input: { link?: string | null; href?: string | null; redirect?: string | null }): string | null | undefined {
  const given = [input.link, input.href, input.redirect].filter((value) => value !== undefined);
  if (given.length === 0) return undefined;
  const values = [...new Set(given.map((value) => value ?? null))];
  if (values.length > 1) throw new JarvisError('VALIDATION_FAILED', 'link, href and redirect point to different places; send only one');
  return safeLink(values[0]);
}

function safeActions(actions: AlertAction[] | undefined): AlertAction[] | undefined {
  if (actions === undefined) return undefined;
  return actions.slice(0, 3).map((action) => {
    const label = action.label.trim().slice(0, 40);
    const href = safeLink(action.href);
    if (!label || !href) throw new JarvisError('VALIDATION_FAILED', 'each action needs a label and a console path or http(s) URL');
    return { label, href };
  });
}

/** El detalle conserva el final si se pasa del tope: al ir añadiendo progreso, lo último es lo que importa. */
const clampDetail = (text: string | null | undefined): string | null => {
  const value = text?.trim();
  if (!value) return null;
  return value.length > ALERT_DETAIL_MAX ? `…${value.slice(value.length - ALERT_DETAIL_MAX + 1)}` : value;
};

const maxImportance = (a: AlertImportance, b: AlertImportance): AlertImportance =>
  (alertImportanceRank(a) >= alertImportanceRank(b) ? a : b);

/** Lo mismo que vuelve a llegar sin leer en este plazo se agrupa en vez de sumar otra alerta. */
const COALESCE_MS = 10 * 60_000;

/** Cómo de urgente se lo pide el core al servicio de push: lo grave despierta al teléfono. */
const URGENCY: Record<AlertImportance, PushUrgency> = {
  low: 'low', normal: 'normal', high: 'high', critical: 'high',
};

export interface AlertServiceOptions {
  db: Db;
  clock: Clock;
  /** Contacto que va en el JWT de VAPID (`mailto:` o `https:`). */
  pushSubject: string;
  /** Un par VAPID fijado desde fuera; si no, se genera y se guarda en la base la primera vez. */
  vapidKeys?: VapidKeys | null;
  /** Cuántas alertas por minuto acepta la API antes de devolver 429. */
  apiPerMinute: number;
  retentionDays: number;
  maxStored: number;
  /** Para las pruebas: no salir a internet. */
  sendPush?: typeof defaultSendPush;
  onWarn?: (message: string) => void;
}

export interface CreateAlertInput {
  title: string;
  body?: string | null;
  importance?: AlertImportance;
  link?: string | null;
  origin: AlertOrigin;
  remoteIp?: string | null;
  /** Contexto largo en markdown. */
  detail?: string | null;
  actions?: AlertAction[];
  /** La misma clave actualiza la misma alerta (dentro del mismo tipo de origen). */
  key?: string | null;
  /** `false`: guardar sin hacer sonar. */
  notify?: boolean;
  /** `false`: no agrupar con una alerta igual reciente. */
  coalesce?: boolean;
  /** Al actualizar la de su clave, reemplazar la notificación sin volver a sonar (un asunto que se resolvió). */
  quiet?: boolean;
}

export type SaveMode = 'created' | 'updated' | 'coalesced';

/** Fallos seguidos a partir de los cuales un dispositivo se da por perdido y se olvida. */
const MAX_FAILURES = 20;

export class AlertService {
  readonly #db: Db;
  readonly #clock: Clock;
  readonly #options: AlertServiceOptions;
  readonly #send: typeof defaultSendPush;
  #keys: VapidKeys | null = null;
  #apiWindow: number[] = [];
  /** Envíos en vuelo, para que una prueba (o un apagado) pueda esperarlos. */
  readonly #inflight = new Set<Promise<unknown>>();

  constructor(options: AlertServiceOptions) {
    this.#db = options.db;
    this.#clock = options.clock;
    this.#options = options;
    this.#send = options.sendPush ?? defaultSendPush;
  }

  // ---- claves ---------------------------------------------------------------

  vapidKeys(): VapidKeys {
    if (this.#keys) return this.#keys;
    if (this.#options.vapidKeys) {
      assertVapidKeys(this.#options.vapidKeys);
      this.#keys = this.#options.vapidKeys;
      return this.#keys;
    }
    const row = this.#db.prepare('SELECT public_key, private_key FROM push_vapid WHERE id = 1')
      .get() as { public_key: string; private_key: string } | undefined;
    if (row) {
      this.#keys = { publicKey: row.public_key, privateKey: row.private_key };
      return this.#keys;
    }
    const keys = generateVapidKeys();
    this.#db.prepare('INSERT OR IGNORE INTO push_vapid (id, public_key, private_key, created_at) VALUES (1, ?, ?, ?)')
      .run(keys.publicKey, keys.privateKey, this.#clock.nowIso());
    // Si otro proceso ganó la carrera, manda lo que quedó escrito.
    return this.vapidKeys();
  }

  // ---- la bandeja -----------------------------------------------------------

  /** Valida lo que llega por la API. El tipo de origen no se acepta: por la API, todo es `api`. */
  parseApiRequest(body: unknown): CreateAlertRequest {
    if (!Value.Check(CreateAlertRequest, body)) {
      const first = [...Value.Errors(CreateAlertRequest, body)][0];
      throw new JarvisError('VALIDATION_FAILED',
        first ? `${first.path || 'body'}: ${first.message}` : 'invalid alert');
    }
    return body;
  }

  /**
   * Un tope por minuto para lo que entra por la API: un script en bucle no puede convertir el
   * teléfono en un timbre. Jarvis no pasa por aquí.
   */
  takeApiSlot(): void {
    const now = this.#clock.nowMs();
    this.#apiWindow = this.#apiWindow.filter((at) => now - at < 60_000);
    if (this.#apiWindow.length >= this.#options.apiPerMinute) {
      throw new JarvisError('RATE_LIMITED',
        `more than ${this.#options.apiPerMinute} alerts in the last minute; try again later`);
    }
    this.#apiWindow.push(now);
  }

  /** Guarda la alerta. El envío push sale aparte con `dispatch`. */
  record(input: CreateAlertInput): Alert {
    return this.save(input).alert;
  }

  /**
   * Guarda una alerta nueva, actualiza la de su clave o la agrupa con una igual reciente.
   *
   * La clave es de quien manda: un hilo de progreso, un incidente que se resuelve, una sesión que
   * pasa de «te necesita» a «terminó». Sin clave, lo mismo que vuelve a llegar (mismo origen y
   * título, sin leer, en diez minutos) se agrupa: sube el recuento en vez de llenar la bandeja.
   */
  save(input: CreateAlertInput): { alert: Alert; mode: SaveMode; before: Alert | null } {
    const importance = input.importance ?? 'normal';
    if (!ALERT_IMPORTANCES.includes(importance)) {
      throw new JarvisError('VALIDATION_FAILED', `unknown importance ${String(importance)}`);
    }
    if (!ALERT_ORIGIN_KINDS.includes(input.origin.kind)) {
      throw new JarvisError('VALIDATION_FAILED', `unknown origin ${String(input.origin.kind)}`);
    }
    const title = input.title.trim().slice(0, 200);
    if (!title) throw new JarvisError('VALIDATION_FAILED', 'title is required');
    const now = this.#clock.nowIso();
    const body = input.body?.trim() ? input.body.trim().slice(0, 4000) : null;
    const detail = clampDetail(input.detail);
    const link = safeLink(input.link);
    const actions = safeActions(input.actions) ?? [];
    const host = input.origin.host.trim().slice(0, 64) || 'desconocido';
    const app = input.origin.app?.trim().slice(0, 64) || null;
    const key = input.key?.trim() || null;

    const update = (existing: AlertRow, mode: SaveMode): { alert: Alert; mode: SaveMode; before: Alert | null } => {
      const next = mode === 'coalesced' ? maxImportance(existing.importance as AlertImportance, importance) : importance;
      this.#db.prepare(`UPDATE alerts SET title = ?, body = ?, detail = ?, link = ?, actions = ?, importance = ?, origin_host = ?, origin_app = ?,
        updated_at = ?, revision = revision + 1, repeat_count = repeat_count + 1, read_at = NULL WHERE id = ?`)
        // Lo que no se vuelve a mandar se conserva: actualizar el título no borra el detalle ni el destino.
        .run(title, body, detail ?? existing.detail, link ?? existing.link,
          actions.length ? JSON.stringify(actions) : existing.actions, next, host, app, now, existing.id);
      return { alert: this.get(existing.id)!, mode, before: toAlert(existing) };
    };

    if (key) {
      const existing = this.#db.prepare('SELECT * FROM alerts WHERE alert_key = ? AND origin_kind = ? ORDER BY created_at DESC LIMIT 1')
        .get(key, input.origin.kind) as AlertRow | undefined;
      if (existing) return update(existing, 'updated');
    } else if (input.coalesce !== false) {
      const since = new Date(this.#clock.nowMs() - COALESCE_MS).toISOString();
      const twin = this.#db.prepare(`SELECT * FROM alerts WHERE origin_kind = ? AND origin_host = ? AND COALESCE(origin_app, '') = ?
        AND title = ? AND read_at IS NULL AND alert_key IS NULL AND COALESCE(updated_at, created_at) >= ? ORDER BY created_at DESC LIMIT 1`)
        .get(input.origin.kind, host, app ?? '', title, since) as AlertRow | undefined;
      if (twin) return update(twin, 'coalesced');
    }

    const row: AlertRow = {
      id: opaqueId('al'),
      created_at: now,
      importance,
      title,
      body,
      link,
      origin_kind: input.origin.kind,
      origin_host: host,
      origin_app: app,
      remote_ip: input.remoteIp ?? null,
      read_at: null,
      pushed_to: 0,
      detail,
      actions: actions.length ? JSON.stringify(actions) : null,
      alert_key: key,
      updated_at: now,
      revision: 1,
      repeat_count: 1,
    };
    this.#db.prepare(`INSERT INTO alerts
      (id, created_at, importance, title, body, link, origin_kind, origin_host, origin_app, remote_ip, read_at, pushed_to,
       detail, actions, alert_key, updated_at, revision, repeat_count)
      VALUES (@id, @created_at, @importance, @title, @body, @link, @origin_kind, @origin_host, @origin_app, @remote_ip, @read_at, @pushed_to,
       @detail, @actions, @alert_key, @updated_at, @revision, @repeat_count)`)
      .run(row);
    this.prune();
    return { alert: toAlert(row), mode: 'created', before: null };
  }

  /**
   * Avisar de lo que acaba de guardarse. Una alerta nueva suena; una actualizada reemplaza su
   * notificación (misma etiqueta), y sólo vuelve a sonar si es un hecho nuevo de su hilo o si subió
   * de importancia. Una repetición agrupada no vuelve a sonar.
   */
  #announce(saved: { alert: Alert; mode: SaveMode; before: Alert | null }, notify: boolean, quiet = false): Promise<number> {
    if (!notify) return Promise.resolve(saved.alert.pushedTo);
    if (saved.mode === 'created') return this.dispatch(saved.alert);
    const rose = saved.before ? alertImportanceRank(saved.alert.importance) > alertImportanceRank(saved.before.importance) : false;
    return this.dispatch(saved.alert, {
      replace: true,
      renotify: !quiet && (saved.mode === 'updated' || rose),
      ...(saved.before ? { reach: saved.before.importance } : {}),
    });
  }

  /** Guardar y avisar, esperando al envío: lo que usa la API, que quiere saber a cuántos llegó. */
  async create(input: CreateAlertInput): Promise<Alert & { mode: SaveMode }> {
    const saved = this.save(input);
    const pushedTo = await this.#announce(saved, input.notify !== false, input.quiet);
    return { ...saved.alert, pushedTo, mode: saved.mode };
  }

  /** Guardar y avisar sin esperar: lo que usa Jarvis desde dentro, que no puede quedarse colgado. */
  notify(input: CreateAlertInput): Alert | null {
    try {
      const saved = this.save(input);
      const pending = this.#announce(saved, input.notify !== false, input.quiet).catch(() => 0);
      this.#inflight.add(pending);
      void pending.finally(() => this.#inflight.delete(pending));
      return saved.alert;
    } catch (error) {
      this.#options.onWarn?.(`alert not recorded: ${(error as Error).message}`);
      return null;
    }
  }

  get(id: string): Alert | null {
    const row = this.#db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as AlertRow | undefined;
    return row ? toAlert(row) : null;
  }

  parseUpdate(body: unknown): UpdateAlertRequest {
    if (!Value.Check(UpdateAlertRequest, body)) {
      const first = [...Value.Errors(UpdateAlertRequest, body)][0];
      throw new JarvisError('VALIDATION_FAILED', first ? `${first.path || 'body'}: ${first.message}` : 'invalid alert update');
    }
    return body;
  }

  /**
   * Editar una alerta: completar su detalle, cambiar su destino o su importancia, ir contando el
   * progreso. Por la API sólo se editan las que entraron por la API: las de Jarvis no son suyas.
   */
  async update(id: string, patch: UpdateAlertRequest, actor: { api: boolean }): Promise<Alert> {
    const row = this.#db.prepare('SELECT * FROM alerts WHERE id = ?').get(id) as AlertRow | undefined;
    if (!row) throw new JarvisError('NOT_FOUND', `unknown alert ${id}`);
    if (actor.api && row.origin_kind !== 'api') throw new JarvisError('FORBIDDEN', 'the alerts key can only edit alerts created through the API');
    const before = toAlert(row);
    const link = resolveLink(patch);
    let detail = patch.detail === undefined ? row.detail : clampDetail(patch.detail);
    if (patch.appendDetail) detail = clampDetail(`${detail ? `${detail}\n\n` : ''}${patch.appendDetail}`);
    const actions = safeActions(patch.actions);
    const next = {
      title: patch.title?.trim().slice(0, 200) || row.title,
      body: patch.body === undefined ? row.body : (patch.body?.trim() ? patch.body.trim().slice(0, 4000) : null),
      detail,
      link: link === undefined ? row.link : link,
      actions: actions === undefined ? row.actions : (actions.length ? JSON.stringify(actions) : null),
      importance: patch.importance ?? row.importance,
    };
    this.#db.prepare(`UPDATE alerts SET title = @title, body = @body, detail = @detail, link = @link, actions = @actions, importance = @importance,
      updated_at = @at, revision = revision + 1${patch.notify ? ', read_at = NULL' : ''} WHERE id = @id`)
      .run({ ...next, at: this.#clock.nowIso(), id });
    const alert = this.get(id)!;
    if (patch.notify) {
      const pushedTo = await this.dispatch(alert, { replace: true, renotify: true, reach: before.importance });
      return { ...alert, pushedTo };
    }
    return alert;
  }

  /** Borrar de una vez todo lo ya leído. */
  clearRead(): number {
    return this.#db.prepare('DELETE FROM alerts WHERE read_at IS NOT NULL').run().changes;
  }

  /** Espera a los envíos que estén en vuelo. Para las pruebas y para apagar con orden. */
  async settle(): Promise<void> {
    await Promise.allSettled([...this.#inflight]);
  }

  list(query: {
    limit?: number;
    before?: string;
    importance?: AlertImportance[];
    kind?: AlertOriginKind;
    host?: string;
    unreadOnly?: boolean;
    q?: string;
  } = {}): AlertList {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.before) { where.push('COALESCE(updated_at, created_at) < ?'); params.push(query.before); }
    if (query.q?.trim()) {
      const like = `%${query.q.trim().slice(0, 100).replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      where.push("(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR detail LIKE ? ESCAPE '\\' OR origin_app LIKE ? ESCAPE '\\' OR origin_host LIKE ? ESCAPE '\\')");
      params.push(like, like, like, like, like);
    }
    if (query.importance?.length) {
      where.push(`importance IN (${query.importance.map(() => '?').join(',')})`);
      params.push(...query.importance);
    }
    if (query.kind) { where.push('origin_kind = ?'); params.push(query.kind); }
    if (query.host) { where.push('origin_host = ?'); params.push(query.host); }
    if (query.unreadOnly) where.push('read_at IS NULL');
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const rows = this.#db.prepare(`SELECT * FROM alerts ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY COALESCE(updated_at, created_at) DESC, rowid DESC LIMIT ?`).all(...params, limit) as AlertRow[];

    const unreadRows = this.#db.prepare(
      'SELECT importance, COUNT(*) AS n FROM alerts WHERE read_at IS NULL GROUP BY importance',
    ).all() as Array<{ importance: AlertImportance; n: number }>;
    const unread = unreadRows.reduce((sum, row) => sum + row.n, 0);
    const unreadTop = unreadRows.reduce<AlertImportance | null>((top, row) =>
      top === null || alertImportanceRank(row.importance) > alertImportanceRank(top) ? row.importance : top, null);
    const hosts = (this.#db.prepare('SELECT DISTINCT origin_host AS host FROM alerts ORDER BY origin_host')
      .all() as Array<{ host: string }>).map((row) => row.host);

    return { alerts: rows.map(toAlert), unread, unreadTop, hosts };
  }

  markRead({ ids, all }: { ids?: string[]; all?: boolean }): number {
    const at = this.#clock.nowIso();
    if (all) {
      return this.#db.prepare('UPDATE alerts SET read_at = ? WHERE read_at IS NULL').run(at).changes;
    }
    if (!ids?.length) return 0;
    const placeholders = ids.map(() => '?').join(',');
    return this.#db.prepare(`UPDATE alerts SET read_at = ? WHERE read_at IS NULL AND id IN (${placeholders})`)
      .run(at, ...ids).changes;
  }

  remove(id: string): boolean {
    return this.#db.prepare('DELETE FROM alerts WHERE id = ?').run(id).changes > 0;
  }

  /** Lo viejo se va solo: 30 días y, como mucho, unas cuantas miles. */
  prune(): void {
    const cutoff = new Date(this.#clock.nowMs() - this.#options.retentionDays * 86_400_000).toISOString();
    this.#db.prepare('DELETE FROM alerts WHERE COALESCE(updated_at, created_at) < ?').run(cutoff);
    this.#db.prepare(`DELETE FROM alerts WHERE id IN (
      SELECT id FROM alerts ORDER BY COALESCE(updated_at, created_at) DESC, rowid DESC LIMIT -1 OFFSET ?)`).run(this.#options.maxStored);
  }

  // ---- dispositivos ---------------------------------------------------------

  pushStatus(): PushStatus {
    const rows = this.#db.prepare('SELECT * FROM push_subscriptions ORDER BY created_at').all() as SubscriptionRow[];
    return { publicKey: this.vapidKeys().publicKey, devices: rows.map(toDevice) };
  }

  subscribe(userId: string, body: unknown): PushDevice {
    if (!Value.Check(PushSubscriptionRequest, body)) {
      const first = [...Value.Errors(PushSubscriptionRequest, body)][0];
      throw new JarvisError('VALIDATION_FAILED',
        first ? `${first.path || 'body'}: ${first.message}` : 'invalid push subscription');
    }
    const id = deviceId(body.endpoint);
    this.#db.prepare(`INSERT INTO push_subscriptions
      (endpoint, id, p256dh, auth, user_id, label, min_importance, created_at, failures)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT(endpoint) DO UPDATE SET
        p256dh = excluded.p256dh, auth = excluded.auth, user_id = excluded.user_id,
        label = COALESCE(excluded.label, push_subscriptions.label),
        min_importance = excluded.min_importance, failures = 0, last_error = NULL`)
      .run(body.endpoint, id, body.keys.p256dh, body.keys.auth, userId,
        body.label?.trim() || null, body.minImportance ?? 'normal', this.#clock.nowIso());
    return toDevice(this.#db.prepare('SELECT * FROM push_subscriptions WHERE id = ?').get(id) as SubscriptionRow);
  }

  unsubscribe({ endpoint, id }: { endpoint?: string; id?: string }): boolean {
    if (endpoint) return this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint).changes > 0;
    if (id) return this.#db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(id).changes > 0;
    return false;
  }

  /**
   * Manda la alerta a cada dispositivo que la quiera. Devuelve a cuántos llegó.
   *
   * `low` no suena nunca: es «que conste», no «mírame».
   */
  async dispatch(alert: Alert, options: { replace?: boolean; renotify?: boolean; reach?: AlertImportance } = {}): Promise<number> {
    // Una actualización llega también a quien recibió la versión anterior, para reemplazarla en su
    // pantalla aunque la nueva sea de menos importancia (una caída que se resolvió).
    const reach = options.replace && options.reach ? maxImportance(alert.importance, options.reach) : alert.importance;
    if (reach === 'low') return 0;
    const rank = alertImportanceRank(reach);
    const targets = (this.#db.prepare('SELECT * FROM push_subscriptions').all() as SubscriptionRow[])
      .filter((row) => alertImportanceRank(row.min_importance as AlertImportance) <= rank);
    if (targets.length === 0) return 0;

    let keys: VapidKeys;
    try {
      keys = this.vapidKeys();
    } catch (error) {
      this.#options.onWarn?.(`push disabled: ${(error as Error).message}`);
      return 0;
    }

    const payload: AlertPushPayload = {
      id: alert.id, title: alert.title, body: alert.body, importance: alert.importance,
      origin: alert.origin, link: alert.link, createdAt: alert.createdAt,
      actions: alert.actions.slice(0, 2), count: alert.count,
      ...(options.replace ? { replace: true, renotify: options.renotify === true } : {}),
    };
    // Un mensaje cifrado cabe en 4 KiB: el cuerpo se recorta para el aviso, no en la bandeja.
    const message = Buffer.from(JSON.stringify({ ...payload, body: payload.body?.slice(0, 1500) ?? null }));

    const results = await Promise.all(targets.map(async (target) => ({
      target,
      result: await this.#send(target, message, {
        keys, subject: this.#options.pushSubject, urgency: options.replace && !options.renotify ? 'low' : URGENCY[alert.importance],
      }),
    })));

    let delivered = 0;
    const at = this.#clock.nowIso();
    for (const { target, result } of results) {
      if (result.ok) {
        delivered += 1;
        this.#db.prepare('UPDATE push_subscriptions SET last_ok_at = ?, last_error = NULL, failures = 0 WHERE endpoint = ?')
          .run(at, target.endpoint);
      } else if (result.gone || target.failures + 1 >= MAX_FAILURES) {
        // El navegador la dio de baja (o lleva semanas sin contestar): seguir mandando es ruido.
        this.#db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(target.endpoint);
      } else {
        this.#db.prepare('UPDATE push_subscriptions SET last_error = ?, failures = failures + 1 WHERE endpoint = ?')
          .run(result.error, target.endpoint);
        this.#options.onWarn?.(`push to ${serviceOf(target.endpoint)} failed: ${result.error}`);
      }
    }
    this.#db.prepare('UPDATE alerts SET pushed_to = ? WHERE id = ?').run(delivered, alert.id);
    return delivered;
  }
}
