import { describe, expect, it } from 'vitest';
import { attachForkContext, decodeForkDraft, encodeForkDraft, stripForkContext, stripForkPreview } from '../src/ui/fork-metadata.js';
import { buildTurns, parsePrompt } from '../src/ui/turns.js';
import type { Run, TranscriptMessage } from '@jarvis/contracts';

describe('contexto heredado oculto', () => {
  it('conserva contexto y texto en un borrador entre recargas', () => {
    const value = encodeForkDraft('Historia anterior 🧭', 'Mi nueva tarea');
    expect(decodeForkDraft(value)).toEqual({ context: 'Historia anterior 🧭', body: 'Mi nueva tarea' });
    expect(decodeForkDraft('texto ordinario')).toBeNull();
    expect(decodeForkDraft('[jarvis-fork-draft-v1]\n{mal')).toBeNull();
  });
  it('conserva las ramas anteriores y el texto que ya escribió la persona', () => {
    const old = 'Contexto de una conversación anterior hasta el mensaje elegido.\nHistoria\n\n---\nMi nueva tarea:\nYa escribí esto';
    expect(decodeForkDraft(old)).toEqual({ context: 'Contexto de una conversación anterior hasta el mensaje elegido.\nHistoria', body: 'Ya escribí esto' });
  });
  it('envía contexto al agente y enseña únicamente el nuevo mensaje', () => {
    const prompt = attachForkContext('Nueva tarea', 'Historia 🧭\nSegunda línea');
    expect(prompt).toContain('Historia 🧭');
    expect(stripForkContext(prompt)).toBe('Nueva tarea');
    expect(parsePrompt(prompt).text).toBe('Nueva tarea');
    expect(stripForkPreview(prompt.replace(/\s+/g, ' ').slice(0, 80))).toBe('Nueva tarea');
  });
  it('no borra texto que se parece al marcador pero no es metadata válida', () => {
    const text = 'Pregunta\n\n[jarvis-fork-context-v1 length=999]\nTexto escrito';
    expect(stripForkContext(text)).toBe(text);
  });
  it('fusiona el trabajo con su transcript sin mostrar el contexto oculto', () => {
    const prompt = attachForkContext('Haz el cambio', 'Contenido anterior');
    const message: TranscriptMessage = { role: 'user', text: prompt, at: '2026-11-01T10:00:02Z', kind: 'text', label: null, provenance: 'remote-transcript' };
    const run = { id: 'r1', createdAt: '2026-11-01T10:00:00Z', promptPreview: prompt.replace(/\s+/g, ' '), status: 'completed', resultSummary: 'listo' } as Run;
    const turns = buildTurns([message], [run]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.prompt).toBe('Haz el cambio');
  });
});
