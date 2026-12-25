/** Configuración del core. Todo lo que el core puede tocar se declara aquí. */
import { dirname, join } from 'node:path';

const bool = (value: string | undefined, fallback: boolean): boolean =>
  value === undefined ? fallback : /^(1|true|yes|on)$/i.test(value);
const list = (value: string | undefined): string[] =>
  value ? value.split(',').map((s) => s.trim()).filter(Boolean) : [];

/**
 * La configuración a partir de un entorno, en vez de leer el global al importar.
 *
 * Se lee así por una razón que costó una tarde de rojos intermitentes: probarla obligaba a
 * **reemplazar `process.env` entero** y reimportar el módulo, y `process.env` es global al proceso.
 * Con los ficheros de prueba corriendo en paralelo, un caso que sustituye el entorno mientras otro
 * lo lee produce una roja que desaparece al repetir — y esas se atribuyen al ruido y no se
 * investigan. Yo mismo di por buenas varias culpando al árbol compartido.
 *
 * Con el entorno como argumento, probar la configuración no toca nada de nadie. Y de paso deja de
 * ser algo que sólo se puede observar arrancando el proceso entero.
 */
export function buildConfig(env: NodeJS.ProcessEnv = process.env) {
  const bastionHost = env['JARVIS_BASTION_HOST'] || 'bastion';
  return {
    bind: env['JARVIS_CORE_BIND'] || '0.0.0.0',
    port: Number(env['JARVIS_CORE_PORT'] || 8770),

    /** Base operativa. Un fichero local del nodo: nunca en NFS ni compartido (ADR-002). */
    database: env['JARVIS_CORE_DB'] || '/var/lib/jarvis-core/core.db',

    /** Lo que los agentes entregan para bajar. Al lado de la base si no se dice otra cosa. */
    filesRoot: env['JARVIS_FILES_ROOT'] || join(dirname(env['JARVIS_CORE_DB'] || '/var/lib/jarvis-core/core.db'), 'files'),

    /**
     * Los hosts que este core puede alcanzar. Nunca vacío: sin JARVIS_HOSTS es el bastión y nada
     * más, porque una allowlist es la diferencia entre una herramienta acotada y ejecución remota
     * arbitraria.
     */
    hosts: list(env['JARVIS_HOSTS']).length ? list(env['JARVIS_HOSTS']) : [bastionHost],
    bastionHost,
    sshCommand: env['JARVIS_SSH_COMMAND'] || 'ssh',
    sshOptions: list(env['JARVIS_SSH_OPTIONS']),
    knownHostsFile: env['JARVIS_KNOWN_HOSTS_FILE'] || '/tmp/jarvis-known-hosts',
    remotePath: env['JARVIS_REMOTE_PATH']
      || '$HOME/.local/bin:$HOME/.opencode/bin:$HOME/.bun/bin:$HOME/bin:/usr/local/bin',

    /** Secreto con el que el gateway firma la identidad del usuario (ADR-001). */
    internalSecret: env['JARVIS_INTERNAL_SECRET'] || '',
    internalSecretFile: env['JARVIS_INTERNAL_SECRET_FILE'] || '/var/lib/jarvis/internal.key',

    /** Índice de sesiones. Solo lectura y reconstruible: nunca fuente de verdad de runs. */
    indexUrl: env['JARVIS_INDEX_URL'] || 'http://aisessions:8765',
    indexToken: env['JARVIS_INDEX_TOKEN'] || '',
    indexTimeoutMs: Number(env['JARVIS_INDEX_TIMEOUT_MS'] || 10_000),

    /** Raíz absoluta de los spools de run en el host de ejecución. */
    spoolRoot: env['JARVIS_SPOOL_ROOT'] || '$HOME/.local/state/jarvis/runs',
    attachmentRoot: env['JARVIS_ATTACHMENT_ROOT'] || '/tmp/jarvis-attachments',

    defaultPermissionProfile: (env['JARVIS_DEFAULT_PROFILE'] || 'safe') as 'safe' | 'auto' | 'yolo',
    /** Negarse a correr en este perfil salvo que el operador lo permita explícitamente. */
    allowYolo: bool(env['JARVIS_ALLOW_YOLO'], false),

    maxConcurrentRuns: Number(env['JARVIS_MAX_CONCURRENT_RUNS'] || 4),
    runTimeoutMs: Number(env['JARVIS_RUN_TIMEOUT_MS'] || 4 * 60 * 60 * 1000),
    /** Cuánto se le da a un run interrumpido para parar por las buenas antes de matarlo. */
    interruptGraceMs: Number(env['JARVIS_INTERRUPT_GRACE_MS'] || 5000),
    /**
     * Cuánto se espera antes de dar por perdido un trabajo cuya tmux ya no está.
     *
     * Es un margen para el arranque a medias y para un sondeo que llega entre dos escrituras, no una
     * política: pasado eso, seguir diciendo «en marcha» es afirmar algo que ya no es verdad.
     */
    lostGraceMs: Number(env['JARVIS_LOST_GRACE_MS'] || 15_000),
    /** Cada cuánto el core mira el spool de un run vivo. */
    pollIntervalMs: Number(env['JARVIS_POLL_INTERVAL_MS'] || 700),
    pollChunkBytes: Number(env['JARVIS_POLL_CHUNK_BYTES'] || 512 * 1024),

    /**
     * Limpieza de spools en las máquinas de la flota.
     *
     * Lo que queda en un host tras un trabajo son ficheros de trabajo, no el registro —ese vive en
     * la base del core—, así que se pueden borrar pasado un tiempo. Sin esto, el disco de cada
     * servidor crece para siempre.
     */
    sweepIntervalMs: Number(env['JARVIS_SWEEP_INTERVAL_MS'] || 6 * 60 * 60 * 1000),
    spoolRetentionDays: Number(env['JARVIS_SPOOL_RETENTION_DAYS'] || 7),

    /**
     * Retención de eventos en la base del core (ADR-007).
     *
     * Lo que pesa del event log no es la historia —quién ejecutó qué y cómo acabó— sino las
     * salidas de herramienta y los volcados crudos, que dejan de mirarse a los pocos días. A los
     * 7 se sustituyen por su huella y un resumen; a los 30 queda sólo el esqueleto del trabajo.
     */
    eventCompactAfterDays: Number(env['JARVIS_EVENT_COMPACT_AFTER_DAYS'] || 7),
    eventDropAfterDays: Number(env['JARVIS_EVENT_DROP_AFTER_DAYS'] || 30),
    eventSummaryChars: Number(env['JARVIS_EVENT_SUMMARY_CHARS'] || 200),
    retentionIntervalMs: Number(env['JARVIS_RETENTION_INTERVAL_MS'] || 6 * 60 * 60 * 1000),

    capabilityTtlMs: Number(env['JARVIS_CAPABILITY_TTL_MS'] || 10 * 60 * 1000),
    usageTtlMs: Number(env['JARVIS_USAGE_TTL_MS'] || 5 * 60 * 1000),
    usageProbeTimeoutMs: Number(env['JARVIS_USAGE_PROBE_TIMEOUT_MS'] || 20_000),

    attachmentMaxBytes: Number(env['JARVIS_ATTACHMENT_MAX_BYTES'] || 20 * 1024 * 1024),
    /** Un vídeo de teléfono no cabe en veinte megas: los vídeos y audios tienen su propio tope. */
    attachmentMediaMaxBytes: Number(env['JARVIS_ATTACHMENT_MEDIA_MAX_BYTES'] || 500 * 1024 * 1024),
    attachmentMediaQuotaBytes: Number(env['JARVIS_ATTACHMENT_MEDIA_QUOTA_BYTES'] || 1024 * 1024 * 1024),
    attachmentQuotaBytes: Number(env['JARVIS_ATTACHMENT_QUOTA_BYTES'] || 50 * 1024 * 1024),
    attachmentTtlMs: Number(env['JARVIS_ATTACHMENT_TTL_MS'] || 6 * 3600 * 1000),

    /** Presupuestos de payload por evento (ADR-007). Nada se recorta en silencio. */
    maxToolOutputBytes: Number(env['JARVIS_MAX_TOOL_OUTPUT_BYTES'] || 32 * 1024),
    maxEventTextBytes: Number(env['JARVIS_MAX_EVENT_TEXT_BYTES'] || 256 * 1024),

    /**
     * El modelo que pone nombre a los workspaces.
     *
     * Es el único modelo que le queda al core desde que se quitó el asistente (2026-11-07):
     * nombrar es un goteo constante de llamadas diminutas, y por eso va a uno barato.
     */
    titleApiKey: env['JARVIS_TITLE_API_KEY'] || '',
    titleBaseUrl: env['JARVIS_TITLE_BASE_URL'] || 'https://api.groq.com/openai',
    titleModel: env['JARVIS_TITLE_MODEL'] || 'llama-3.1-8b-instant',
    /*
     * Llamadas de título por minuto en todo el proceso.
     *
     * Grok y Qwen en su capa gratuita tienen límites por minuto que se agotan enseguida si cada
     * visita a un workspace dispara una llamada. Pasado el tope se nombra con el heurístico local,
     * que da un nombre peor pero nunca un 429 ni una espera.
     */
    titlePerMinute: Number(env['JARVIS_TITLE_PER_MINUTE'] ?? '8') || 8,

    /**
     * La IA de la casa: con qué máquina —la que tiene las suscripciones abiertas— y con qué modelo se
     * hacen las cosas pequeñas. Vacío es el que tenga puesto la CLI.
     */
    aiHost: env['JARVIS_AI_HOST'] || env['JARVIS_BASTION_HOST'] || 'bastion',
    aiGatherMs: 15_000,
    aiModels: {
      claude: env['JARVIS_AI_CLAUDE_MODEL'] || 'haiku',
      codex: env['JARVIS_AI_CODEX_MODEL'] || '',
      opencode: env['JARVIS_AI_OPENCODE_MODEL'] || '',
    },

    /** Con qué modelo se ven los vídeos y se escuchan los audios (MEDIA-01). Vacío, el de `jarvis-media`. */
    mediaModel: env['JARVIS_MEDIA_MODEL'] || '',

    /** La puerta de sólo lectura del motor de WhatsApp (ADR-0011). Vacía, este Jarvis no tiene WhatsApp. */
    whatsappUrl: env['JARVIS_WHATSAPP_URL'] || '',
    whatsappWatchMs: Number(env['JARVIS_WHATSAPP_WATCH_MS'] ?? 5 * 60 * 1000),

    /** Quien pasa la voz a texto (`apps/dictation`). Vacío, no hay micrófono en la caja de escribir. */
    dictationUrl: env['JARVIS_DICTATION_URL'] || '',

    /**
     * Alertas y notificaciones push.
     *
     * El par VAPID puede fijarse aquí; si no, el core lo genera la primera vez y lo guarda en su
     * base, que es lo normal. Fijarlo sólo sirve para conservar las suscripciones al cambiar de
     * base: con otra clave, cada dispositivo tiene que volver a activarse.
     */
    pushVapidPublicKey: env['JARVIS_PUSH_VAPID_PUBLIC_KEY'] || '',
    pushVapidPrivateKey: env['JARVIS_PUSH_VAPID_PRIVATE_KEY'] || '',
    /** El contacto del JWT de VAPID. Apple rechaza el envío si no es un `mailto:` o `https:` real. */
    pushSubject: env['JARVIS_PUSH_SUBJECT'] || 'mailto:jarvis@localhost.localdomain',
    alertsApiPerMinute: Number(env['JARVIS_ALERTS_API_PER_MINUTE'] || 30),
    alertsRetentionDays: Number(env['JARVIS_ALERTS_RETENTION_DAYS'] || 30),
    alertsMaxStored: Number(env['JARVIS_ALERTS_MAX_STORED'] || 2000),
    /** Cada cuánto mira la salud para avisar de cambios. 0 lo apaga. */
    alertsHealthWatchMs: Number(env['JARVIS_ALERTS_HEALTH_WATCH_MS'] ?? 5 * 60 * 1000),
    /** Avisar de los trabajos que terminan. */
    alertsRuns: bool(env['JARVIS_ALERTS_RUNS'], true),
    /**
     * Cómo se llama en las alertas la máquina donde vive el core.
     *
     * En la flota el bastión es un alias SSH (`bastion`), pero quien lee una notificación piensa en
     * la máquina (`zeus`), y los scripts de esa máquina mandan con su `hostname`. Con un nombre
     * para cada cosa, el filtro por máquina partiría la misma en dos.
     */
    alertsSelfHost: env['JARVIS_ALERTS_SELF_HOST'] || bastionHost,

  } as const;
}

/** La del proceso. Lo que usa el core al arrancar. */
export const config = buildConfig();

export type CoreConfig = ReturnType<typeof buildConfig>;
