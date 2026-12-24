/**
 * El dictado: se habla y el texto cae en la caja de escribir.
 *
 * El navegador manda cada frase como PCM de 16 bits, mono, a 16 kHz, en el orden en que se dijeron.
 */
export const DICTATION_RATE = 16_000;
/** Lo más largo que se manda de una vez: quien no hace pausas se corta aquí. */
export const DICTATION_MAX_SECONDS = 30;

export interface DictationState { available: boolean }
export interface DictationText { text: string }
