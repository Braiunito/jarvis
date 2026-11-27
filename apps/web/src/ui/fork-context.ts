import type { Turn } from './turns.js';

export interface ForkOrigin {
  sessionId: string;
  host: string;
  provider: string;
  workspaceId: string;
}

/** Copia únicamente las preguntas y respuestas finales visibles hasta el punto elegido. */
export function forkContext(turns: Turn[], key: string, point: 'user' | 'answer', origin: ForkOrigin, selectedAnswers?: string[], incomplete = false): string {
  const index = turns.findIndex((turn) => turn.key === key);
  if (index < 0) throw new Error('El mensaje ya no está disponible. Vuelve a intentarlo.');
  const lines: string[] = [];
  let partial = incomplete;
  let attachments = false;
  for (const turn of turns.slice(0, index + 1)) {
    if (turn.prompt) lines.push(`Tú:\n${turn.prompt}`);
    if (turn.kind === 'run' && !turn.messages?.length && (turn.prompt?.length ?? 0) >= 499) partial = true;
    if (turn.attachments.length) attachments = true;
    if (turn.key === key && point === 'user') break;
    const fromTranscript = turn.messages?.filter((message) => message.role === 'assistant' && message.kind === 'text' && message.text.trim()).map((message) => message.text) ?? [];
    let answer = turn.key === key && selectedAnswers ? selectedAnswers.at(-1) : fromTranscript.at(-1) ?? turn.answer;
    if (turn.key === key && point === 'answer' && !selectedAnswers && turn.kind === 'run' && turn.answer && fromTranscript.length) {
      const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();
      const summary = normalize(turn.answer);
      const matching = [...fromTranscript].reverse().find((value) => {
        const full = normalize(value);
        return full === summary || (turn.answer!.length >= 4000 && full.startsWith(summary));
      });
      if (matching) answer = matching;
      else { answer = turn.answer; partial = true; }
    }
    if (turn.kind === 'run' && !fromTranscript.length && !(turn.key === key && selectedAnswers)) partial = true;
    if (answer) lines.push(`Jarvis:\n${answer}`);
  }
  const history = lines.join('\n\n');
  if (!history) throw new Error('No hay texto disponible hasta este mensaje para bifurcar.');
  if (history.length > 180_000) throw new Error('El contexto supera el límite de tamaño para una nueva sesión.');
  const reference = `Sesión original: ${origin.sessionId}\nAgente: ${origin.provider} · Máquina: ${origin.host}\nSesión en Jarvis: /w/${origin.workspaceId}`;
  const limitations = [
    partial ? 'Algunos mensajes anteriores o respuestas completas podrían no estar disponibles.' : null,
    attachments ? 'Los archivos adjuntos no se copian a esta sesión.' : null,
  ].filter(Boolean).join(' ');
  return `Contexto de una conversación anterior hasta el mensaje elegido. Incluye solo las preguntas y respuestas finales. Si necesitas detalles adicionales, usa la referencia a la sesión original.\n${reference}${limitations ? `\n${limitations}` : ''}\n\n${history}\n\n---\nMi nueva tarea:\n`;
}

/** Localiza el mismo turno en una transcripción completa; nunca adivina si es ambiguo. */
export function findForkTurn(source: Turn, candidates: Turn[]): Turn | null {
  if (source.kind === 'run') return candidates.find((turn) => turn.key === source.key) ?? null;
  const matches = candidates.filter((turn) => turn.kind === 'transcript' && turn.prompt === source.prompt
    && turn.at === source.at && turn.answer === source.answer
    && JSON.stringify(turn.messages) === JSON.stringify(source.messages));
  return matches.length === 1 ? matches[0]! : null;
}
