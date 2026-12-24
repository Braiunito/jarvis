/** El dictado visto desde la página: si lo hay, y una frase de audio a cambio de su texto. */
import { useQuery } from '@tanstack/react-query';
import type { DictationState, DictationText } from '@jarvis/contracts';
import { api, get, post } from './client.js';

/** Si este Jarvis sabe pasar la voz a texto. Se pregunta una vez: no cambia sin un despliegue. */
export function useDictationOffered(): boolean {
  return useQuery({ queryKey: ['dictation'], queryFn: () => get<DictationState>('/api/dictation'), staleTime: Infinity }).data?.available === true;
}

/** Para que el modelo se cargue mientras se dice la primera frase. Si falla, ya lo dirá la frase. */
export const warmDictation = (): void => { void post('/api/dictation/warm').catch(() => undefined); };

export const hearPhrase = async (pcm: Int16Array<ArrayBuffer>): Promise<string> =>
  (await api<DictationText>('/api/dictation', { method: 'POST', body: new Blob([pcm]), headers: { 'content-type': 'application/octet-stream' } })).text;
