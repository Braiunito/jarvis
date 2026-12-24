/**
 * Bifurcar: seguir en otra conversación desde un punto de ésta.
 *
 * Se abre en una pestaña nueva con el contexto guardado aparte del texto, para que quien escribe no
 * vea un muro que no ha escrito. La pestaña se pide antes que nada: los navegadores sólo la dejan
 * abrir mientras dura el gesto de la persona.
 */
import { useCallback, useState } from 'react';
import type { Run, TranscriptMessage, Workspace } from '@jarvis/contracts';
import { get, post, put } from '../../api/client.js';
import { findForkTurn, forkContext } from '../fork-context.js';
import { encodeForkDraft } from '../fork-metadata.js';
import { buildTurns, type Turn } from '../turns.js';

export interface ForkState {
  forking: boolean;
  error: string | null;
  /** La conversación ya creada, si la pestaña no llegó a enseñarla. */
  link: string | null;
  fork: (turn: Turn, point: 'user' | 'answer', answers?: string[]) => void;
}

export function useFork(workspace: Workspace, turns: Turn[], runs: Run[], truncated: boolean): ForkState {
  const [forking, setForking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<string | null>(null);

  const fork = useCallback(async (turn: Turn, point: 'user' | 'answer', answers?: string[]): Promise<void> => {
    if (forking) return;
    setError(null);
    setLink(null);
    const tab = window.open('about:blank', '_blank');
    if (!tab) { setError('El navegador bloqueó la pestaña nueva. Permite las ventanas emergentes de Jarvis y vuelve a intentarlo.'); return; }
    tab.opener = null;
    setForking(true);
    let created: string | null = null;
    try {
      let source = turns;
      let key = turn.key;
      let partial = truncated;
      const ref = workspace.ref;
      try {
        const full = await get<{ messages: TranscriptMessage[]; truncated: boolean }>(
          `/api/sessions/transcript?host=${encodeURIComponent(ref.host)}&provider=${encodeURIComponent(ref.provider)}&sessionId=${encodeURIComponent(ref.sessionId)}`,
        );
        const all = buildTurns(full.messages, runs);
        const match = findForkTurn(turn, all);
        if (match) { source = all; key = match.key; partial = full.truncated; } else partial = true;
      } catch {
        // Si el índice no permite exportar, se conserva lo visible y el contexto avisa de que falta algo.
        partial = true;
      }
      const context = forkContext(source, key, point, { ...ref, workspaceId: workspace.id }, answers, partial);
      const next = await post<{ workspace: Workspace }>('/api/sessions/new', {
        host: ref.host, provider: ref.provider, cwd: workspace.cwd, mode: 'task', isFork: true,
      });
      await put(`/api/workspaces/${next.workspace.id}/draft`, { body: encodeForkDraft(context, ''), expectedVersion: 0 });
      created = `/w/${encodeURIComponent(next.workspace.id)}`;
      if (tab.closed) { setLink(created); setError('La pestaña nueva se cerró antes de tiempo.'); }
      else tab.location.replace(created);
    } catch (problem) {
      if (!tab.closed) tab.close();
      if (created) setLink(created);
      setError(problem instanceof Error ? problem.message : 'No se pudo bifurcar la conversación.');
    } finally { setForking(false); }
  }, [forking, runs, truncated, turns, workspace]);

  return { forking, error, link, fork: (turn, point, answers) => { void fork(turn, point, answers); } };
}
