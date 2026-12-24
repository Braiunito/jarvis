/**
 * Las herramientas de Jarvis para sus agentes (contrato TOOLS-01, docs/tools.md).
 *
 * El agente llama a una del servidor MCP `jarvis`, que apunta la petición en el spool del trabajo y
 * espera (`tool-relay.ts`). El supervisor la trae con el sondeo de siempre; aquí se mira que no se haya
 * hecho ya, se ejecuta y se deja la respuesta en el spool.
 *
 * Una herramienta es un `AgentTool`: lo que ve el agente y la función que la hace. Lo demás —no
 * repetirla tras un reinicio, el tope por trabajo, pararla con él— es igual para todas y está aquí.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { Database as Db } from 'better-sqlite3';
import type { Run } from '@jarvis/contracts';
import { shellQuote, type SshConfig, type ToolCatalog, type ToolDefinition } from '@jarvis/agent-adapters';
import type { Clock } from '../platform/clock.js';
import { INSTRUCTIONS } from './instructions.js';
import { remoteSh } from './remote.js';

export interface AskedFile { ruta: string; bytes: number | null }

export interface ToolCall {
  id: string;
  run: Run;
  /** El spool del trabajo, en `run.executionHost`. */
  dir: string;
  args: Record<string, unknown>;
  /** Los argumentos que son ficheros, resueltos en la máquina del agente. Sin `bytes`, allí no está. */
  files: Record<string, AskedFile>;
  /** Se corta al parar el trabajo; con `STOPPING`, porque se apaga el core, y al volver se retoma. */
  signal: AbortSignal;
}

export interface AgentTool extends ToolDefinition {
  /** Un agente en bucle no se lleva la cuota del día. */
  perRun: number;
  /** Si repetirla entera tras un reinicio no hace nada dos veces. */
  repeatable: boolean;
  /** Lo que lee el agente. Un error lanzado le llega como error, con su mensaje. */
  run(call: ToolCall): Promise<string>;
  /** El trabajo terminó: lo que tuviera abierto se cierra. */
  release?(runId: string): void;
}

export const STOPPING = 'stopping';
const CALL_ID = /^[a-f0-9]{16}$/;
const HALFWAY = 'Jarvis se reinició mientras lo hacía. Comprueba si llegó a hacerse antes de repetirlo.';

export interface ToolServiceDeps {
  db: Db;
  clock: Clock;
  sshConfig: SshConfig;
  tools: AgentTool[];
  onWarn?: (message: string) => void;
}

export class ToolService {
  readonly #deps: ToolServiceDeps;
  readonly #active = new Map<string, { runId: string; abort: AbortController }>();
  /** Hasta dónde se leyó cada `asks.ndjson`. Tras un reinicio se relee: lo hecho está en la base. */
  readonly #read = new Map<string, number>();
  #stopped = false;
  /** Siempre el mismo: lo que cambia de un trabajo a otro rompería la caché del modelo. */
  readonly catalog: ToolCatalog;

  constructor(deps: ToolServiceDeps) {
    this.#deps = deps;
    this.catalog = {
      instructions: INSTRUCTIONS,
      tools: deps.tools.map(({ name, title, description, inputSchema, annotations, ficheros }) => ({ name, title, description, inputSchema, annotations, ...(ficheros ? { ficheros } : {}) })),
    };
  }

  offset(runId: string): number { return this.#read.get(runId) ?? 0; }

  /** Lo que el agente ha pedido desde la última vez, tal como está en su spool. */
  note(run: Run, dir: string, asks: string): void {
    if (this.#stopped) return;
    // La última línea puede venir a medias: se queda para la próxima.
    const whole = asks.slice(0, asks.lastIndexOf('\n') + 1);
    this.#read.set(run.id, this.offset(run.id) + Buffer.byteLength(whole));
    for (const line of whole.split('\n')) {
      const asked = readAsk(line);
      if (asked) this.#take({ ...asked, run, dir });
    }
  }

  /** El trabajo terminó o lo pararon: ya no hay quien espere la respuesta. */
  release(runId: string): void {
    for (const job of this.#active.values()) if (job.runId === runId) job.abort.abort();
    this.#deps.db.prepare("UPDATE tool_calls SET status = 'cancelled', finished_at = ? WHERE run_id = ? AND status = 'running'")
      .run(this.#deps.clock.nowIso(), runId);
    for (const tool of this.#deps.tools) tool.release?.(runId);
    this.#read.delete(runId);
  }

  /** Se corta lo que esté en marcha sin darlo por acabado: al volver se retoma. */
  stop(): void {
    this.#stopped = true;
    for (const job of this.#active.values()) job.abort.abort(STOPPING);
  }

  #take(asked: Omit<ToolCall, 'signal'> & { tool: string }): void {
    if (this.#active.has(asked.id)) return;
    const { db, clock, tools } = this.#deps;
    const tool = tools.find((one) => one.name === asked.tool);
    const fresh = db.prepare("INSERT OR IGNORE INTO tool_calls (id, run_id, tool, status, created_at) VALUES (?, ?, ?, 'running', ?)")
      .run(asked.id, asked.run.id, asked.tool.slice(0, 64), clock.nowIso()).changes > 0;
    const row = db.prepare('SELECT run_id, status FROM tool_calls WHERE id = ?').get(asked.id) as { run_id: string; status: string };
    if (row.run_id !== asked.run.id || row.status !== 'running') return;
    const abort = new AbortController();
    this.#active.set(asked.id, { runId: asked.run.id, abort });
    const call: ToolCall = { ...asked, signal: abort.signal };
    void this.#serve(call, async () => {
      if (!tool) throw new Error('Este Jarvis no tiene esa herramienta.');
      if (!fresh && !tool.repeatable) throw new Error(HALFWAY);
      const { count } = db.prepare('SELECT COUNT(*) AS count FROM tool_calls WHERE run_id = ? AND tool = ?').get(asked.run.id, tool.name) as { count: number };
      if (count > tool.perRun) throw new Error(`Este trabajo ya ha usado ${tool.name} ${tool.perRun} veces, que es el tope.`);
      return tool.run(call);
    });
  }

  async #serve(call: ToolCall, work: () => Promise<string>): Promise<void> {
    const { db, clock, onWarn } = this.#deps;
    let ok = true;
    let text: string;
    try {
      text = await work();
    } catch (error) {
      ok = false;
      text = error instanceof Error && error.message ? error.message : 'No se pudo hacer.';
    }
    try {
      if (call.signal.aborted) return;
      await this.#answer(call, ok, text);
      db.prepare("UPDATE tool_calls SET status = ?, finished_at = ? WHERE id = ? AND status = 'running'").run(ok ? 'completed' : 'failed', clock.nowIso(), call.id);
    } catch (error) {
      if (!call.signal.aborted) onWarn?.(`${call.run.id}: no se pudo contestar al agente: ${(error as Error).message}`);
    } finally {
      this.#active.delete(call.id);
    }
  }

  /**
   * La respuesta aparece entera o no aparece: quien la espera mira si el fichero existe.
   *
   * Se insiste mientras el trabajo siga: si se perdiera por un corte de red, el agente se quedaría
   * esperándola hasta una hora.
   */
  async #answer(call: ToolCall, ok: boolean, text: string): Promise<void> {
    const path = `${call.dir}/answers/${call.id}.json`;
    for (let wait = 500; ; wait = Math.min(wait * 2, 30_000)) {
      try {
        await remoteSh(this.#deps.sshConfig, call.run.executionHost,
          `umask 077; cat > ${shellQuote(`${path}.tmp`)} && mv -- ${shellQuote(`${path}.tmp`)} ${shellQuote(path)}`, call.signal, JSON.stringify({ ok, texto: text }));
        return;
      } catch (error) {
        if (call.signal.aborted) throw error;
        this.#deps.onWarn?.(`${call.run.id}: la respuesta de ${call.id} no llegó, se reintenta: ${(error as Error).message}`);
        await sleep(wait, undefined, { signal: call.signal });
      }
    }
  }
}

const isBag = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Una petición viene de la máquina del agente: se cree lo que tiene forma de petición, y nada más. */
export function readAsk(line: string): Pick<ToolCall, 'id' | 'args' | 'files'> & { tool: string } | null {
  let raw: unknown;
  try { raw = JSON.parse(line); } catch { return null; }
  if (!isBag(raw) || typeof raw['id'] !== 'string' || !CALL_ID.test(raw['id']) || typeof raw['herramienta'] !== 'string') return null;
  const files = Object.entries(isBag(raw['ficheros']) ? raw['ficheros'] : {}).flatMap(([key, file]): Array<[string, AskedFile]> =>
    (isBag(file) && typeof file['ruta'] === 'string' && file['ruta'].startsWith('/') && !file['ruta'].includes('\0')
      ? [[key, { ruta: file['ruta'], bytes: typeof file['bytes'] === 'number' ? file['bytes'] : null }]] : []));
  return { id: raw['id'], tool: raw['herramienta'], args: isBag(raw['args']) ? raw['args'] : {}, files: Object.fromEntries(files) };
}

// ---- leer argumentos ----

/** Un texto del agente, o `''`. Los nulos no caben en una línea de comandos ni en la base. */
export const words = (value: unknown, max: number): string => (typeof value === 'string' ? value.replaceAll('\0', '').trim().slice(0, max) : '');
export const whole = (value: unknown, fallback: number, max: number): number => {
  const number = Number(value);
  return value === undefined || value === null || !Number.isFinite(number) ? fallback : Math.min(Math.max(Math.trunc(number), 0), max);
};
