import type { Turn } from './turns.js';

/** El texto es una reconstrucción deliberada: no contiene herramientas ni estados internos. */
export function forkContext(turns: Turn[], key: string, point: 'user' | 'answer', selectedAnswers?: string[], incomplete = false): string {
  const index = turns.findIndex((turn) => turn.key === key);
  if (index < 0) throw new Error('El mensaje ya no está disponible. Vuelve a intentarlo.');
  const lines: string[] = [];
  let partial = incomplete;
  for (const turn of turns.slice(0, index + 1)) {
    if (turn.prompt) lines.push(`Tú:\n${turn.prompt}`);
    if (turn.kind === 'run' && !turn.messages?.length && (turn.prompt?.length ?? 0) >= 499) partial = true;
    if (turn.attachments.length) {
      lines.push(`Adjuntos mencionados: ${turn.attachments.map((file) => file.name).join(', ')} (los archivos no se copian automáticamente).`);
      partial = true;
    }
    if (turn.key === key && point === 'user') break;
    const fromTranscript = turn.messages?.filter((message) => message.role === 'assistant' && message.kind === 'text' && message.text.trim()).map((message) => message.text) ?? [];
    let answers = turn.key === key && selectedAnswers ? selectedAnswers : fromTranscript.length ? fromTranscript : turn.answer ? [turn.answer] : [];
    if (turn.key === key && point === 'answer' && !selectedAnswers && turn.kind === 'run' && turn.answer && fromTranscript.length) {
      const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();
      const summary = normalize(turn.answer);
      const matching = fromTranscript.findIndex((answer) => {
        const full = normalize(answer);
        return full === summary || (turn.answer!.length >= 4000 && full.startsWith(summary));
      });
      if (matching >= 0) answers = fromTranscript.slice(0, matching + 1);
      else { answers = [turn.answer]; partial = true; }
    }
    if (turn.kind === 'run' && !fromTranscript.length && !(turn.key === key && selectedAnswers)) partial = true;
    for (const answer of answers) lines.push(`Jarvis:\n${answer}`);
  }
  const history = lines.join('\n\n');
  if (!history) throw new Error('No hay texto disponible hasta este mensaje para bifurcar.');
  if (history.length > 180_000) throw new Error('El contexto supera el límite de tamaño para una nueva sesión.');
  return `Contexto textual de una conversación anterior, hasta el mensaje elegido. Es una reconstrucción, no incluye el historial técnico ni modifica la sesión original.${partial ? ' Puede estar incompleto: faltan mensajes anteriores, respuestas completas o archivos adjuntos.' : ''}\n\n${history}\n\n---\nMi nueva tarea:\n`;
}

/** Localiza el mismo turno en una transcripción completa; nunca adivina si es ambiguo. */
export function findForkTurn(source: Turn, candidates: Turn[]): Turn | null {
  if (source.kind === 'run') return candidates.find((turn) => turn.key === source.key) ?? null;
  const matches = candidates.filter((turn) => turn.kind === 'transcript' && turn.prompt === source.prompt
    && turn.at === source.at && turn.answer === source.answer
    && JSON.stringify(turn.messages) === JSON.stringify(source.messages));
  return matches.length === 1 ? matches[0]! : null;
}
