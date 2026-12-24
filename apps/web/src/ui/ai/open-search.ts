/** Abrir la búsqueda con IA desde cualquier parte, con lo que ya se hubiera escrito. */
export interface AiSearchRequested { scope: 'sessions' | 'runs'; query: string }
export const AI_SEARCH_EVENT = 'jarvis:ai-search';
export const openAiSearch = (scope: AiSearchRequested['scope'], query = ''): void => {
  window.dispatchEvent(new CustomEvent<AiSearchRequested>(AI_SEARCH_EVENT, { detail: { scope, query } }));
};
