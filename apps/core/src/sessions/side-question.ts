import { randomUUID } from 'node:crypto';
import { isModelId, JarvisError, readMessage, type RunEvent, type TranscriptMessage, type Workspace } from '@jarvis/contracts';
import { remoteScript, sshExec, sshFailureReason } from '@jarvis/agent-adapters';
import type { CoreServices } from '../services.js';

const MAX_CONTEXT = 48_000;
const TTL = 15 * 60_000;
type Job = { owner: string; workspaceId: string; created: number; status: 'running' | 'completed' | 'failed'; answer?: string; error?: string; limited: boolean };

/** Instantánea acotada: el índice puede ir detrás del trabajo que se está ejecutando. */
export function sideContext(messages: TranscriptMessage[], events: RunEvent[], activePrompt?: string | null): string {
  const lines = messages.filter((m) => (m.role === 'user' || m.role === 'assistant') && m.kind === 'text')
    .slice(-30).map((m) => `${m.role === 'user' ? 'Usuario' : 'Agente'}: ${(m.role === 'user' ? readMessage(m.text).parts.map((part) => part.text).join('\n\n') : m.text).slice(-6000)}`);
  const recent = events.filter((e) => e.type === 'agent.text' || e.type === 'agent.tool').slice(-12).map((event) => {
    const payload = event.payload as { text?: string; tool?: { name?: string; input?: unknown; output?: unknown } } | null;
    return event.type === 'agent.text' ? `Agente (actividad reciente): ${String(payload?.text ?? '').slice(-4000)}`
      : `Herramienta reciente: ${JSON.stringify(payload?.tool ?? {}).slice(-2000)}`;
  });
  return [...lines, ...(activePrompt ? [`Petición del trabajo en curso (vista previa): ${activePrompt}`] : []), ...recent].join('\n\n').slice(-MAX_CONTEXT);
}

export function sideInvocation(provider: string, model?: string): string[] {
  if (provider === 'codex') return ['codex', 'exec', '--ephemeral', '--ignore-user-config', '--disable', 'shell_tool', '--disable', 'unified_exec', '--disable', 'apps', '--sandbox', 'read-only', '--skip-git-repo-check', '--json', ...(model ? ['--model', model] : []), '-'];
  if (provider === 'claude') return ['claude', '--print', '--no-session-persistence', '--tools', '', '--strict-mcp-config', '--output-format', 'json', ...(model ? ['--model', model] : [])];
  throw new JarvisError('BAD_REQUEST', 'La pregunta lateral está disponible para Codex y Claude.');
}

export function sideAnswer(provider: string, output: string): string {
  if (provider === 'claude') {
    const result = JSON.parse(output) as { result?: unknown; is_error?: boolean };
    if (result.is_error || typeof result.result !== 'string' || !result.result.trim()) throw new Error(typeof result.result === 'string' ? result.result : 'El agente no devolvió una respuesta.');
    return result.result;
  }
  let text = '';
  for (const line of output.split('\n')) {
    try {
      const event = JSON.parse(line) as { type?: string; item?: { type?: string; text?: string }; error?: { message?: string } };
      if (event.type === 'item.completed' && event.item?.type === 'agent_message' && event.item.text) text = event.item.text;
      if (event.type === 'turn.failed') throw new Error(event.error?.message ?? 'El agente no pudo responder.');
    } catch (error) { if (error instanceof SyntaxError) continue; throw error; }
  }
  if (!text.trim()) throw new Error('El agente no devolvió una respuesta.');
  return text;
}

export class SideQuestions {
  private readonly jobs = new Map<string, Job>();
  constructor(private readonly services: CoreServices) {}

  start(workspace: Workspace, owner: string, question: unknown, model: unknown): string {
    if (typeof question !== 'string' || !question.trim() || question.length > 4000) throw new JarvisError('BAD_REQUEST', 'Escribe una pregunta de hasta 4000 caracteres.');
    if (model !== undefined && (typeof model !== 'string' || !isModelId(model))) throw new JarvisError('BAD_REQUEST', 'El modelo no es válido.');
    sideInvocation(workspace.ref.provider, model as string | undefined);
    for (const [id, job] of this.jobs) if (Date.now() - job.created > TTL) this.jobs.delete(id);
    if ([...this.jobs.values()].filter((job) => job.owner === owner && job.status === 'running').length >= 2) throw new JarvisError('BAD_REQUEST', 'Ya hay dos preguntas laterales en curso.');
    const id = randomUUID();
    const job: Job = { owner, workspaceId: workspace.id, created: Date.now(), status: 'running', limited: false };
    this.jobs.set(id, job);
    void this.run(job, workspace, question.trim(), model as string | undefined);
    return id;
  }

  get(id: string, workspaceId: string, owner: string): Omit<Job, 'owner' | 'workspaceId' | 'created'> {
    const job = this.jobs.get(id);
    if (!job || job.owner !== owner || job.workspaceId !== workspaceId || Date.now() - job.created > TTL) throw new JarvisError('NOT_FOUND', 'La pregunta lateral ya no está disponible.');
    return { status: job.status, limited: job.limited, ...(job.answer ? { answer: job.answer } : {}), ...(job.error ? { error: job.error } : {}) };
  }

  private async run(job: Job, workspace: Workspace, question: string, model?: string): Promise<void> {
    try {
      const transcript = await this.services.sessions.transcript(workspace.ref, { last: 30 }).catch(() => null);
      const running = this.services.runs.listByWorkspace(workspace.id, 20).find((run) => ['preparing', 'running', 'waiting'].includes(run.status));
      const events = running ? this.services.runs.events(running.id, -1) : [];
      const context = sideContext(transcript?.messages ?? [], events, running?.promptPreview);
      job.limited = !transcript || transcript.truncated || context.length >= MAX_CONTEXT || (!transcript.messages.length && (running?.promptPreview?.length ?? 0) >= 499);
      const target = await this.services.runs.planTarget(workspace, { permissionProfile: 'safe' });
      const prompt = `Responde brevemente a la pregunta lateral usando la instantánea disponible. No ejecutes herramientas ni modifiques archivos; no interrumpas ni continúes el trabajo principal. Si faltan datos, dilo.\n\n<contexto_conversacion>\n${context || '(Sin mensajes disponibles)'}\n</contexto_conversacion>\n\nPregunta lateral: ${question}`;
      const env: Record<string, string> = {};
      if (workspace.sourceRoot && target.executionHost === workspace.ref.host) env[workspace.ref.provider === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'] = workspace.sourceRoot;
      const command = remoteScript({ argv: sideInvocation(workspace.ref.provider, model), env, pathExtra: this.services.sshConfig.remotePath, execFinal: true });
      const result = await sshExec({ host: target.executionHost, command, config: this.services.sshConfig }, { input: prompt, timeoutMs: 120_000 });
      if (result.code !== 0) throw new Error(sshFailureReason(result));
      job.answer = sideAnswer(workspace.ref.provider, result.stdout).slice(0, 40_000);
      job.status = 'completed';
    } catch (error) {
      job.error = error instanceof Error ? error.message.slice(0, 500) : 'No se pudo responder la pregunta lateral.';
      job.status = 'failed';
    }
  }
}
