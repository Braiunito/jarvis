/**
 * La charla efímera: vive en esta variable y en ningún otro sitio.
 *
 * Ni `localStorage`, ni la URL, ni la caché de consultas. Aguanta cambiar de pantalla, y se va al borrarla,
 * al recargar, al cerrar la pestaña o al salir de la cuenta. Lo único que se recuerda es con qué IA.
 */
import { useSyncExternalStore } from 'react';
import type { AiEngineChoice, AiEngineId, AiJob, AiQuickMessage } from '@jarvis/contracts';
import { api, get, post } from './client.js';

const POLL_MS = 400;
const ENGINE_KEY = 'jarvis.quick.engine';

export interface QuickMessage extends AiQuickMessage { engine?: AiEngineId | null }
export interface QuickChat { messages: QuickMessage[]; draft: string; asking: boolean; engine: AiEngineId | null; error: string | null }

const EMPTY: QuickChat = { messages: [], draft: '', asking: false, engine: null, error: null };
let chat = EMPTY;
/** Cambia al borrar: lo que llegue de una charla anterior ya no es de nadie. */
let round = 0;
let job: string | null = null;
const listeners = new Set<() => void>();
const set = (patch: Partial<QuickChat>): void => { chat = { ...chat, ...patch }; for (const listener of listeners) listener(); };
const subscribe = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

export const useQuick = (): QuickChat => useSyncExternalStore(subscribe, () => chat);
export const setQuickDraft = (draft: string): void => set({ draft });

export const rememberedEngine = (): AiEngineChoice => {
  try {
    const value = window.localStorage.getItem(ENGINE_KEY);
    return value === 'claude' || value === 'codex' || value === 'opencode' ? value : 'auto';
  } catch { return 'auto'; }
};
export const rememberEngine = (engine: AiEngineChoice): void => { try { window.localStorage.setItem(ENGINE_KEY, engine); } catch { /* Vale para esta visita. */ } };

/** El servidor la tiene en memoria hasta que se recoge. Si esto no llega, caduca sola. */
const forget = (id: string): void => { void api<void>(`/api/ai/jobs/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => undefined); };

/** Deja de esperar. El mensaje se queda, para corregirlo o repetirlo. */
export function stopQuick(): void {
  round += 1;
  if (job) forget(job);
  job = null;
  set({ asking: false, engine: null });
}
export function clearQuick(): void { stopQuick(); set(EMPTY); }

export function askQuick(text: string, engine: AiEngineChoice): void {
  const question = text.trim();
  if (!question || chat.asking) return;
  set({ messages: [...chat.messages, { role: 'user', text: question }], draft: '' });
  void answer(engine);
}
/** Repetir la última, que se quedó sin respuesta. */
export function retryQuick(engine: AiEngineChoice): void { if (!chat.asking && chat.messages.at(-1)?.role === 'user') void answer(engine); }

async function answer(engine: AiEngineChoice): Promise<void> {
  round += 1;
  const mine = round;
  set({ asking: true, engine: null, error: null });
  try {
    const { id } = await post<{ id: string }>('/api/ai/quick', {
      engine, messages: plain(chat.messages), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
    if (mine !== round) { forget(id); return; }
    job = id;
    const done = await follow(id, () => mine === round);
    if (!done || mine !== round) return;
    forget(id);
    job = null;
    if (done.status === 'failed' || !done.text) throw new Error(done.error ?? 'No llegó ninguna respuesta.');
    set({ asking: false, messages: [...chat.messages, { role: 'assistant', text: done.text, engine: done.engine }] });
  } catch (error) {
    if (mine !== round) return;
    job = null;
    set({ asking: false, error: error instanceof Error && error.message ? error.message : 'No se pudo preguntar.' });
  }
}

/** Una pregunta que se paró o falló sigue en pantalla: va con la siguiente, porque puede referirse a ella. */
const plain = (messages: QuickMessage[]): AiQuickMessage[] => messages.slice(-200).map(({ role, text }) => ({ role, text }));

/** Un corte de red no la da por perdida: se vuelve a preguntar. */
async function follow(id: string, wanted: () => boolean): Promise<AiJob | null> {
  for (let failures = 0; wanted();) {
    await new Promise((resolve) => { setTimeout(resolve, POLL_MS * (1 + failures * 3)); });
    if (!wanted()) return null;
    try {
      const { job: next } = await get<{ job: AiJob }>(`/api/ai/jobs/${encodeURIComponent(id)}`);
      failures = 0;
      if (next.status !== 'running') return next;
      if (wanted() && next.engine !== chat.engine) set({ engine: next.engine });
    } catch (error) {
      failures += 1;
      if (failures >= 6 || (error as { status?: number }).status === 404) throw error;
    }
  }
  return null;
}
