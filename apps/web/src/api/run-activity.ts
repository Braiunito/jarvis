/**
 * La actividad de un trabajo, venga de donde venga.
 *
 * Uno en marcha se lee del stream, con todo; de uno terminado basta su esqueleto —los pasos y sus
 * horas—, que se pide una vez, sólo cuando su turno se acerca a la pantalla, y ya no cambia.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { Run, RunEvent } from '@jarvis/contracts';
import { isRunLive } from '../ui/labels.js';
import { readActivity, settle, type Activity } from '../ui/activity.js';
import { get } from './client.js';
import { useRunStream } from './run-stream.js';

export interface RunActivity {
  activity: Activity;
  live: boolean;
  /** Todavía no se sabe nada: ni un evento, ni que no los haya. */
  loading: boolean;
  reconnecting: boolean;
}

const NOTHING: RunEvent[] = [];

export function useRunActivity(run: Run, { full = false, enabled = true }: { full?: boolean; enabled?: boolean } = {}): RunActivity {
  const live = isRunLive(run.status);
  const streaming = enabled && (live || full);
  const stream = useRunStream(streaming ? run.id : null);
  const outline = useQuery({
    queryKey: ['run-outline', run.id],
    queryFn: () => get<{ events: RunEvent[] }>(`/api/runs/${encodeURIComponent(run.id)}/events?view=outline`),
    enabled: enabled && !live && !full,
    staleTime: Infinity,
    gcTime: 30 * 60_000,
    retry: 1,
  });
  // Al abrir el detalle se sigue viendo la cinta del esqueleto hasta que el registro completo llega.
  const events = streaming && (stream.events.length > 0 || live) ? stream.events : outline.data?.events ?? NOTHING;
  const activity = useMemo(() => settle(readActivity(events), live), [events, live]);
  return {
    activity,
    live,
    loading: events.length === 0 && (streaming ? !stream.ended : outline.isLoading),
    reconnecting: live && !stream.connected && !stream.ended && stream.events.length > 0,
  };
}
