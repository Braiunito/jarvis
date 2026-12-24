/** WhatsApp desde el navegador: leer, bajar y preguntar. No hay nada para enviar, por ley (ADR-0011). */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { WhatsappAccount, WhatsappChatPage, WhatsappFile, WhatsappLinkCode, WhatsappMessagePage, WhatsappState } from '@jarvis/contracts';
import { api, ApiError, get, post } from './client.js';

const KEY = ['whatsapp'] as const;
const of = (id: string): string => `/api/whatsapp/accounts/${encodeURIComponent(id)}`;
const chatPath = (id: string, jid: string): string => `${of(id)}/chats/${encodeURIComponent(jid)}`;
export const timeZone = (): string => Intl.DateTimeFormat().resolvedOptions().timeZone;

/** Hay que entrar con la cuenta, aunque esta red deje pasar sin contraseña. */
export const needsLogin = (error: unknown): boolean => error instanceof ApiError && error.code === 'LOGIN_REQUIRED';
const retry = (count: number, error: unknown): boolean => !(error instanceof ApiError && !error.retryable) && count < 1;

/** `fast` mientras se vincula: en cuanto el teléfono dice que sí, se nota. */
export const useWhatsapp = (fast = false) => useQuery({ queryKey: KEY, queryFn: () => get<WhatsappState>('/api/whatsapp'), refetchInterval: fast ? 2000 : 30_000, retry });

/** Sólo si hay WhatsApp que ofrecer: en una conversación no hace falta estar preguntándolo. */
export const useWhatsappOffer = () => useQuery({ queryKey: KEY, queryFn: () => get<WhatsappState>('/api/whatsapp'), staleTime: 5 * 60_000, refetchOnWindowFocus: false, retry });

export const useWhatsappChats = (id: string | null, { q = '', archived = false }: { q?: string; archived?: boolean } = {}) => useInfiniteQuery({
  queryKey: [...KEY, 'chats', id, q, archived], enabled: id !== null, initialPageParam: 0, retry, refetchInterval: 20_000,
  queryFn: ({ pageParam }) => get<WhatsappChatPage>(`${of(id!)}/chats?${new URLSearchParams({ offset: String(pageParam), ...(q ? { q } : {}), ...(archived ? { archived: '1' } : {}) })}`),
  getNextPageParam: (page) => page.nextOffset,
});

export const useWhatsappMessages = (id: string, jid: string, files: boolean) => useInfiniteQuery({
  queryKey: [...KEY, 'messages', id, jid, files], initialPageParam: 0, retry, refetchInterval: 15_000,
  queryFn: ({ pageParam }) => get<WhatsappMessagePage>(`${chatPath(id, jid)}/messages?${new URLSearchParams({ offset: String(pageParam), ...(files ? { files: '1' } : {}) })}`),
  getNextPageParam: (page) => page.nextOffset,
});

export function useWhatsappAccounts() {
  const client = useQueryClient();
  const settled = { retry: 0, onSettled: () => client.invalidateQueries({ queryKey: KEY }) };
  return {
    create: useMutation({ ...settled, mutationFn: (name: string) => post<{ account: WhatsappAccount }>('/api/whatsapp/accounts', { name }) }),
    rename: useMutation({ ...settled, mutationFn: ({ id, name }: { id: string; name: string }) => api<void>(of(id), { method: 'PATCH', body: JSON.stringify({ name }) }) }),
    remove: useMutation({ ...settled, mutationFn: (id: string) => api<void>(of(id), { method: 'DELETE' }) }),
    reconnect: useMutation({ ...settled, mutationFn: (id: string) => post<void>(`${of(id)}/reconnect`) }),
  };
}

export const linkWhatsapp = (id: string, phone?: string): Promise<WhatsappLinkCode> => post(`${of(id)}/link`, phone === undefined ? {} : { phone });
export const conversationTextUrl = (id: string, jid: string): string => `${chatPath(id, jid)}/text?${new URLSearchParams({ timeZone: timeZone() })}`;
export const extractPath = (id: string): `/api/whatsapp/${string}` => `/api/whatsapp/accounts/${encodeURIComponent(id)}/extract`;

/** Trae un fichero y dice dónde abrirlo. Uno grande, o que ya sólo está en el teléfono, tarda. */
export async function fetchWhatsappFile(id: string, chat: string, message: string, name: string): Promise<string> {
  for (let tries = 0; tries < 8; tries += 1) {
    const { ready, url } = await post<WhatsappFile>(`${of(id)}/file`, { chat, message, name });
    if (ready && url) return url;
  }
  throw new Error('Está tardando demasiado. Prueba otra vez dentro de un rato.');
}
