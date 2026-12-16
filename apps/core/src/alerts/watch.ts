/**
 * Lo que Jarvis cuenta por su cuenta: el origen `jarvis` de las alertas.
 *
 * Dos fuentes, y las dos se enganchan desde `services.ts` sin que los servicios vigilados sepan
 * que existen las alertas:
 *
 *   · los trabajos que terminan — bien, mal o cancelados —, con la máquina donde corrieron;
 *   · la salud, mirada cada pocos minutos, que avisa cuando algo **cambia** de estado y no cada
 *     vez que se mira: un host apagado una semana es una alerta, no dos mil.
 */
import type { Health, HealthCheck, Run } from '@jarvis/contracts';
import type { AlertService } from './service.js';

const snippet = (text: string | null | undefined, max = 300): string | null => {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/** Lo que pidió la persona, sin lo que añade Jarvis o el arnés del agente alrededor. */
export function cleanPrompt(text: string | null | undefined): string {
  return (text ?? '')
    .replace(/<system-reminder>[^]*?<\/system-reminder>/gi, '')
    .replace(/<jarvis_(canvas|room)_instructions>[^]*?<\/jarvis_\1_instructions>/gi, '')
    .replace(/<environment_context>[^]*?<\/environment_context>/gi, '')
    .replace(/^\s*\[jarvis attachments\][^\n]*\n(?:[ \t]*-[^\n]*\n|[^\n]*Do not modify[^\n]*\n|[^\n]*They are copies[^\n]*\n)*/i, '')
    .trim();
}

/** «40 s», «12 min», «1 h 05 min». */
export function humanDuration(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  const seconds = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (!Number.isFinite(seconds)) return null;
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

type RunAlertKind = 'completed' | 'failed' | 'timed_out' | 'cancelled' | 'waiting';

/**
 * El aviso de un trabajo: qué se pidió en **este** turno —no sólo el título de la conversación, que
 * es igual para todos sus turnos—, dónde, con qué y cuánto tardó, y la respuesta entera en el
 * detalle. Lleva a la conversación, que es donde se lee en contexto, y tiene un atajo al trabajo.
 * Todos los avisos de un trabajo comparten clave: «espera tu OK» se convierte en «terminó».
 */
export function runAlert(run: Run, name: string | null, alerts: AlertService,
  hostName: (host: string) => string = (host) => host, prompt: string | null = null, kind: RunAlertKind | null = null): void {
  const status = kind ?? (run.status as RunAlertKind);
  if (!['completed', 'failed', 'timed_out', 'cancelled', 'waiting'].includes(status)) return;
  const ask = cleanPrompt(prompt ?? run.promptPreview);
  const what = snippet(ask, 90) ?? snippet(name, 90) ?? run.id;
  const host = hostName(run.executionHost);
  const origin = { kind: 'jarvis' as const, host, app: `runs/${run.provider}` };
  const took = humanDuration(run.startedAt ?? run.createdAt, run.finishedAt);
  const facts = [host, run.provider + (run.model ? ` (${run.model})` : ''), took].filter(Boolean).join(' · ');
  const answer = (run.resultSummary ?? '').trim();
  const failure = run.errorMessage ?? (run.errorCode ? `Código ${run.errorCode}` : null);
  const words: Record<RunAlertKind, { title: string; importance: 'low' | 'normal' | 'high'; lead: string | null }> = {
    completed: { title: `Terminó: ${what}`, importance: 'normal', lead: snippet(answer, 280) },
    failed: { title: `Falló: ${what}`, importance: 'high', lead: snippet(failure ?? answer, 280) },
    timed_out: { title: `Se pasó de tiempo: ${what}`, importance: 'high', lead: snippet(failure ?? answer, 280) },
    cancelled: { title: `Cancelado: ${what}`, importance: 'low', lead: null },
    waiting: { title: `Espera tu respuesta: ${what}`, importance: 'high', lead: 'El agente se detuvo hasta que contestes o des permiso. Ábrelo para seguir.' },
  };
  const said = words[status];
  const detail = [
    name ? `**Conversación:** ${name}` : null,
    ask ? `**Pedido:**\n\n> ${ask.slice(0, 1500).replace(/\n/g, '\n> ')}` : null,
    `**Dónde:** ${facts}`,
    failure && status !== 'completed' ? `**Error:** ${failure}` : null,
    answer ? `---\n\n${answer}` : null,
  ].filter(Boolean).join('\n\n');
  const conversation = `/w/${run.workspaceId}`;
  alerts.notify({
    title: said.title,
    body: [said.lead, facts].filter(Boolean).join('\n'),
    detail,
    importance: said.importance,
    link: conversation,
    actions: [{ label: 'Abrir conversación', href: conversation }, { label: 'Detalle del trabajo', href: `/runs/${run.id}` }],
    key: `run:${run.id}`,
    origin,
  });
}

type Tone = 'ok' | 'bad';
const toneOf = (check: HealthCheck): Tone | null =>
  check.status === 'ok' ? 'ok'
    : check.status === 'failed' || check.status === 'degraded' ? 'bad'
      : null; // `stale` y `unknown` no dicen nada nuevo: ni se avisa ni se olvida lo anterior.

/** Qué decir de cada comprobación, en las palabras de la pantalla de Salud. */
function describe(key: string, check: HealthCheck): { title: string; recovered: string; critical: boolean } {
  if (key.startsWith('ssh:')) {
    const host = key.slice(4);
    return { title: `${host} no responde`, recovered: `${host} vuelve a responder`, critical: false };
  }
  if (key === 'database') {
    return { title: 'La base del core falla', recovered: 'La base del core vuelve a estar bien', critical: true };
  }
  if (key === 'aisessions') {
    return { title: 'El índice de sesiones no responde', recovered: 'El índice de sesiones vuelve a responder', critical: false };
  }
  if (key === 'runs') {
    return { title: 'Hay trabajos que no confirman su cancelación', recovered: 'Las cancelaciones pendientes se confirmaron', critical: false };
  }
  return { title: `Salud: ${key} con problemas`, recovered: `Salud: ${key} vuelve a estar bien`, critical: check.status === 'failed' };
}

/**
 * Vigila la salud y avisa de los cambios.
 *
 * Un fallo tiene que verse **dos veces seguidas** antes de avisar: un sondeo SSH que se corta una
 * vez no es un host caído, y una notificación en falso enseña a ignorar las de verdad. La primera
 * vuelta sólo aprende cómo está todo: arrancar el core no puede disparar una alerta por cada host
 * que ya estaba apagado antes.
 */
export class HealthWatch {
  readonly #snapshot: () => Promise<Health>;
  readonly #alerts: AlertService;
  readonly #host: string;
  readonly #intervalMs: number;
  /** Lo último confirmado de cada comprobación, y cuántas veces seguidas se vio lo contrario. */
  readonly #state = new Map<string, { tone: Tone; pending: number }>();
  #timer: NodeJS.Timeout | null = null;
  /** Desde cuándo está mal cada comprobación, para decir cuánto duró al volver. */
  readonly #downSince = new Map<string, string>();
  #first = true;

  constructor({ snapshot, alerts, host, intervalMs }: {
    snapshot: () => Promise<Health>;
    alerts: AlertService;
    /** La máquina donde vive el core: es de donde salen estas alertas. */
    host: string;
    intervalMs: number;
  }) {
    this.#snapshot = snapshot;
    this.#alerts = alerts;
    this.#host = host;
    this.#intervalMs = intervalMs;
  }

  start(): void {
    if (this.#intervalMs <= 0 || this.#timer) return;
    this.#timer = setInterval(() => { void this.tick(); }, this.#intervalMs);
    this.#timer.unref();
    void this.tick();
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  async tick(): Promise<void> {
    let health: Health;
    try {
      health = await this.#snapshot();
    } catch {
      return; // Si no se puede ni mirar, lo dirá Salud; aquí no hay nada fiable que contar.
    }
    for (const [key, check] of Object.entries(health.checks)) {
      const tone = toneOf(check);
      if (!tone) continue;
      const known = this.#state.get(key);
      if (!known || this.#first) {
        this.#state.set(key, { tone, pending: 0 });
        continue;
      }
      if (tone === known.tone) {
        known.pending = 0;
        continue;
      }
      known.pending += 1;
      if (known.pending < 2) continue;
      this.#state.set(key, { tone, pending: 0 });
      const words = describe(key, check);
      const at = new Date().toISOString();
      // Misma clave para la caída y la vuelta: la alerta pasa de «no responde» a «volvió», con lo
      // que duró, en vez de dejar dos que hay que leer juntas para entenderlas.
      const since = this.#downSince.get(key);
      if (tone === 'bad') this.#downSince.set(key, at); else this.#downSince.delete(key);
      const lasted = since ? humanDuration(since, at) : null;
      this.#alerts.notify(tone === 'bad'
        ? {
          title: words.title,
          body: snippet(check.message ?? null),
          detail: [`**Comprobación:** ${key}`, `**Estado:** ${check.status}`, check.message ? `**Detalle:** ${check.message}` : null, `Detectado al confirmar el fallo dos veces seguidas (${at}).`].filter(Boolean).join('\n\n'),
          importance: words.critical ? 'critical' : 'high',
          link: '/health',
          actions: [{ label: 'Ver salud', href: '/health' }],
          key: `health:${key}`,
          origin: { kind: 'jarvis', host: this.#host, app: 'salud' },
        }
        : {
          title: lasted ? `${words.recovered} (estuvo mal ${lasted})` : words.recovered,
          body: lasted ? `Se recuperó tras ${lasted}.` : null,
          importance: 'low',
          link: '/health',
          key: `health:${key}`,
          origin: { kind: 'jarvis', host: this.#host, app: 'salud' },
        });
    }
    this.#first = false;
  }
}
