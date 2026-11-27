/** El borrador guarda la bifurcación junto al texto sin mezclarla con el campo editable. */
const DRAFT_PREFIX = '[jarvis-fork-draft-v1]\n';
const PROMPT_PREFIX = '[jarvis-fork-context-v1 length=';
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
  return `${body}\n\n${PROMPT_PREFIX}${context.length}]\n${context}`;
}

/** El texto queda registrado en la sesión del agente, pero se oculta en la conversación de Jarvis. */
export function stripForkContext(value: string): string {
  const marker = `\n\n${PROMPT_PREFIX}`;
  let from = 0;
  while (true) {
    const index = value.indexOf(marker, from);
    if (index < 0) return value;
    const header = value.slice(index + 2).match(/^\[jarvis-fork-context-v1 length=(\d+)\]\n/);
    if (header) {
      const start = index + 2 + header[0].length;
      if (value.length - start === Number(header[1])) return value.slice(0, index);
    }
    from = index + marker.length;
  }
}

/** El core aplana y recorta la vista previa; puede quedar sin el contenido completo. */
export function stripForkPreview(value: string): string {
  const marker = value.indexOf(` ${PROMPT_PREFIX}`);
  return marker < 0 ? value : value.slice(0, marker).trimEnd();
}
