/** El borrador guarda la bifurcación junto al texto sin mezclarla con el campo editable. */
import { FORK_PROMPT_PREFIX, stripForkContext, stripForkPreview } from '@jarvis/contracts/human-text';

// Quitar el contexto es la misma regla que usa el core: vive en contracts y aquí sólo se reexporta.
export { stripForkContext, stripForkPreview };

const DRAFT_PREFIX = '[jarvis-fork-draft-v1]\n';
const LEGACY_PREFIX = 'Contexto de una conversación anterior hasta el mensaje elegido.';
const LEGACY_END = '\n\n---\nMi nueva tarea:\n';

export interface ForkDraft { context: string; body: string }

export function encodeForkDraft(context: string, body: string): string {
  return DRAFT_PREFIX + JSON.stringify({ context, body });
}

export function decodeForkDraft(value: string): ForkDraft | null {
  if (value.startsWith(DRAFT_PREFIX)) {
    try {
      const parsed: unknown = JSON.parse(value.slice(DRAFT_PREFIX.length));
      if (parsed && typeof parsed === 'object' && 'context' in parsed && 'body' in parsed
        && typeof parsed.context === 'string' && typeof parsed.body === 'string' && parsed.context) {
        return { context: parsed.context, body: parsed.body };
      }
    } catch { return null; }
    return null;
  }
  // También conserva las ramas creadas antes de guardar el contexto por separado.
  if (value.startsWith(LEGACY_PREFIX)) {
    const end = value.lastIndexOf(LEGACY_END);
    if (end >= 0) return { context: value.slice(0, end), body: value.slice(end + LEGACY_END.length) };
  }
  return null;
}

export function attachForkContext(body: string, context: string): string {
  return `${body}\n\n${FORK_PROMPT_PREFIX}${context.length}]\n${context}`;
}
