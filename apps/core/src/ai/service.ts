/**
 * Las suscripciones como servicio: elegir a quién se le pregunta, preguntarle y recordar la tarea un rato.
 *
 * Se usan las cuentas abiertas en **una** máquina, el bastión, y no las de toda la flota: en las demás
 * puede haber cuentas de otras personas, y nadie ha dado permiso para gastarlas.
 */
import { randomUUID } from 'node:crypto';
import type { Database as Db } from 'better-sqlite3';
import { AI_ENGINES, JarvisError, type AiEngine, type AiEngineChoice, type AiEngineId, type AiJob, type AiSettings, type AiState, type HostCapabilities, type UsageSnapshot } from '@jarvis/contracts';
import { remoteScript, sshExec, sshFailureReason, type SshConfig } from '@jarvis/agent-adapters';
import type { Clock } from '../platform/clock.js';
import { NoAnswer, oneShot, readAnswer, withChat } from './engines.js';

const TTL = 60 * 60_000;
/** Cuánto se deja de probar primero con una que acaba de fallar. */
const REST = 10 * 60_000;
const AT_ONCE = 3;

export interface AiServiceDeps {
  db: Db;
  clock: Clock;
  sshConfig: SshConfig;
  host: string;
  models: Record<AiEngineId, string>;
  capabilities: (host: string) => Promise<HostCapabilities>;
  usage: (engine: AiEngineId, host: string) => UsageSnapshot | null;
}

interface Kept { owner: string; created: number; job: AiJob }

export class AiService {
  readonly #deps: AiServiceDeps;
  readonly #jobs = new Map<string, Kept>();
  readonly #resting = new Map<AiEngineId, number>();
  readonly #waiting: Array<() => void> = [];
  #busy = 0;

  constructor(deps: AiServiceDeps) { this.#deps = deps; }

  // ---- con quién ----

  settings(): AiSettings {
    const row = this.#deps.db.prepare('SELECT engine, auto_names FROM ai_settings WHERE id = 1').get() as { engine: string; auto_names: number } | undefined;
    return { engine: isChoice(row?.engine) ? row.engine : 'auto', autoNames: row?.auto_names === 1 };
  }

  saveSettings(patch: Partial<AiSettings>): AiSettings {
    if (patch.engine !== undefined && !isChoice(patch.engine)) throw new JarvisError('BAD_REQUEST', 'No hay ninguna IA con ese nombre.');
    const next = { ...this.settings(), ...(patch.engine === undefined ? {} : { engine: patch.engine }), ...(typeof patch.autoNames === 'boolean' ? { autoNames: patch.autoNames } : {}) };
    this.#deps.db.prepare(`INSERT INTO ai_settings (id, engine, auto_names) VALUES (1, ?, ?)
      ON CONFLICT (id) DO UPDATE SET engine = excluded.engine, auto_names = excluded.auto_names`).run(next.engine, next.autoNames ? 1 : 0);
    return next;
  }

  async state(): Promise<AiState> {
    const { host, capabilities, usage, clock } = this.#deps;
    const known = await capabilities(host);
    const engines = AI_ENGINES.map((id): AiEngine => {
      // Una ventana que ya se renovó no dice cuánto queda en la de ahora.
      const limits = (usage(id, host)?.limits ?? []).filter((limit) => !limit.resetsAt || Date.parse(limit.resetsAt) > clock.nowMs());
      return { id, available: Boolean(known.binaries[id]), remainingPercent: limits.length ? Math.round(Math.min(...limits.map((limit) => limit.remainingPercent))) : null };
    });
    return { host, engines, settings: this.settings() };
  }

  /** A quién se le pregunta, por orden. Elegida una, sólo a ésa. */
  async order(choice: AiEngineChoice): Promise<AiEngineId[]> {
    const { engines, host } = await this.state();
    if (choice !== 'auto') {
      if (!engines.some((engine) => engine.id === choice && engine.available)) throw new JarvisError('BAD_REQUEST', `${NAME[choice]} no está instalado en ${host}.`);
      return [choice];
    }
    const now = this.#deps.clock.nowMs();
    const score = (engine: AiEngine): number => ((this.#resting.get(engine.id) ?? 0) > now ? -1000 : 0) + (engine.remainingPercent ?? 50);
    const installed = engines.filter((engine) => engine.available);
    // OpenCode habla con el modelo que tenga puesto, que puede ser de pago o de un tercero cualquiera: a
    // ése no se le manda nada sin que alguien lo elija, salvo que no haya otra.
    const own = installed.filter((engine) => engine.id !== 'opencode');
    const ready = (own.length ? own : installed).sort((a, b) => score(b) - score(a)).map((engine) => engine.id);
    if (!ready.length) throw new JarvisError('BAD_REQUEST', `No hay ninguna IA instalada en ${host}.`);
    return ready;
  }

  // ---- preguntar ----

  async ask(prompt: string, choice: AiEngineChoice, { timeoutMs = 120_000, onEngine, chat }: { timeoutMs?: number; onEngine?: (engine: AiEngineId) => void; /** Instrucciones de una charla: puede buscar en internet y pasa delante de lo que espera. */ chat?: string } = {}): Promise<string> {
    if (this.#busy >= AT_ONCE) await new Promise<void>((resolve) => { if (chat) this.#waiting.unshift(resolve); else this.#waiting.push(resolve); });
    this.#busy += 1;
    try {
      let failure: unknown;
      for (const engine of await this.order(choice)) {
        onEngine?.(engine);
        try {
          const answer = await this.#run(engine, prompt, timeoutMs, chat);
          this.#resting.delete(engine);
          return answer;
        } catch (error) {
          this.#resting.set(engine, this.#deps.clock.nowMs() + REST);
          failure = new Error(`${NAME[engine]}: ${error instanceof Error ? error.message : 'no contestó'}`);
        }
      }
      throw failure;
    } finally {
      this.#busy -= 1;
      this.#waiting.shift()?.();
    }
  }

  async #run(engine: AiEngineId, prompt: string, timeoutMs: number, chat?: string): Promise<string> {
    const { host, sshConfig, models } = this.#deps;
    const { argv, env } = oneShot(engine, models[engine], chat);
    const command = remoteScript({ argv, env, pathExtra: sshConfig.remotePath, execFinal: true });
    const result = await sshExec({ host, command, config: sshConfig }, { input: withChat(engine, prompt, chat), timeoutMs });
    try { return readAnswer(engine, result.stdout); } catch (error) {
      // Sin motivo propio, el de la conexión; con él, manda el que dio la CLI.
      if (error instanceof NoAnswer && result.code !== 0) throw new Error(sshFailureReason(result));
      throw error;
    }
  }

  // ---- la tarea ----

  start(owner: string, kind: AiJob['kind'], work: (job: AiJob) => Promise<void>, ttl = TTL): string {
    const now = this.#deps.clock.nowMs();
    for (const [id, kept] of this.#jobs) if (now - kept.created > TTL) this.#jobs.delete(id);
    if ([...this.#jobs.values()].some((kept) => kept.owner === owner && kept.job.kind === 'names' && kind === 'names' && kept.job.status === 'running')) {
      throw new JarvisError('BAD_REQUEST', 'Ya se están poniendo nombres. Espera a que termine.');
    }
    const job: AiJob = { id: randomUUID(), kind, status: 'running', engine: null, done: 0, total: 0 };
    this.#jobs.set(job.id, { owner, created: now, job });
    // Lo que dura menos que las demás se borra a su hora, sin esperar a que alguien pida otra cosa.
    if (ttl < TTL) setTimeout(() => this.#jobs.delete(job.id), ttl).unref();
    void work(job).then(() => { job.status = 'completed'; }, (error: unknown) => {
      job.status = 'failed';
      job.error = (error instanceof Error ? error.message : 'No se pudo.').slice(0, 500);
    });
    return job.id;
  }

  job(id: string, owner: string): AiJob {
    const kept = this.#jobs.get(id);
    if (!kept || kept.owner !== owner) throw new JarvisError('NOT_FOUND', 'Eso ya no está disponible.');
    return kept.job;
  }

  /** Olvidar ya una charla efímera: se recogió, o no se quiere. Repetirlo no es un error. */
  forget(id: string, owner: string): void {
    const kept = this.#jobs.get(id);
    if (kept?.owner === owner && kept.job.kind === 'quick') this.#jobs.delete(id);
  }
}

export const NAME: Record<AiEngineId, string> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

export const isChoice = (value: unknown): value is AiEngineChoice => value === 'auto' || (AI_ENGINES as readonly unknown[]).includes(value);
