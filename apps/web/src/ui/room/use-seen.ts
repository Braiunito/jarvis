import { useEffect, useState } from 'react';
import type { Detail } from './types.js';

export type Section = 'rules' | 'context' | 'agreements' | 'tasks';

/** Lo que cambia cuando alguien —agente u operador— edita o agrega algo en cada sección. */
export function sectionSignatures(detail: Detail): Record<Section, string> {
  return {
    rules: String(detail.room.rules_doc_version ?? detail.room.rules_version),
    context: String(detail.room.context_version),
    agreements: (detail.proposals ?? []).map((p) => `${p.id}:${p.revision}:${p.status}`).sort().join('|'),
    tasks: (detail.tasks ?? []).map((t) => `${t.id}:${t.status}:${t.owner ?? ''}:${t.title}:${t.blocked_reason ?? ''}:${t.evidence ?? ''}`).sort().join('|'),
  };
}

type Seen = Partial<Record<Section, string>>;

const read = (roomId: string): Seen => {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(`jarvis.room.seen.${roomId}`) ?? '{}');
    return parsed && typeof parsed === 'object' ? parsed as Seen : {};
  } catch { return {}; }
};

/**
 * Qué secciones cambiaron desde que se miraron en este navegador. La primera visita a una sala no
 * avisa de nada, y lo que está abierto se da por visto.
 */
export function useSeenSections(detail: Detail | null, open: string | null): Record<Section, boolean> {
  const [state, setState] = useState<{ room: string; seen: Seen }>({ room: '', seen: {} });
  const roomId = detail?.room.id ?? '';
  const current = detail ? sectionSignatures(detail) : null;
  const key = current ? Object.values(current).join('~') : '';
  useEffect(() => {
    if (!current) return;
    const seen = state.room === roomId ? { ...state.seen } : read(roomId);
    for (const section of Object.keys(current) as Section[]) if (seen[section] === undefined || open === section) seen[section] = current[section];
    try { window.localStorage.setItem(`jarvis.room.seen.${roomId}`, JSON.stringify(seen)); } catch { /* Sin almacenamiento los avisos duran lo que la pestaña. */ }
    setState({ room: roomId, seen });
  }, [roomId, key, open]);
  const unseen = (section: Section): boolean => Boolean(current) && state.room === roomId && open !== section && state.seen[section] !== undefined && state.seen[section] !== current![section];
  return { rules: unseen('rules'), context: unseen('context'), agreements: unseen('agreements'), tasks: unseen('tasks') };
}
