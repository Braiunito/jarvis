/**
 * Dictar: se toca el micrófono, se habla, y cada frase cae en la caja al hacer una pausa.
 *
 * Las frases se pasan a texto de una en una y en orden. Si una falla se guarda, y se repite al pedirlo o
 * con la frase siguiente: lo que se dijo no se pierde por un corte de red.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { hearPhrase, warmDictation } from '../../api/dictation.js';
import { announce } from '../announce.jsx';
import { openMicrophone, toPcm, type Microphone } from './microphone.js';
import { Phrases } from './phrases.js';

/** Sin oír a nadie tanto rato, el micrófono se cierra solo. */
const FORGOTTEN = 45;

export interface Dictation {
  /** El micrófono está abierto, o abriéndose. */
  listening: boolean;
  /** Queda voz por pasar a texto. */
  writing: boolean;
  error: Error | null;
  start: () => void;
  stop: () => void;
  /** Vuelve a mandar lo que se quedó sin pasar a texto. */
  retry: (() => void) | null;
  /** Quien pinta el nivel de voz se apunta aquí: son cincuenta por segundo, y React no se entera. */
  onLevel: (listener: ((level: number) => void) | null) => void;
}

export function useDictation(onText: (text: string) => void): Dictation {
  const [listening, setListening] = useState(false);
  const [pending, setPending] = useState(0);
  const [error, setError] = useState<Error | null>(null);
  const write = useRef(onText);
  write.current = onText;
  const level = useRef<((level: number) => void) | null>(null);
  const queue = useRef<Array<{ samples: Float32Array; rate: number }>>([]);
  const busy = useRef(false);
  const session = useRef<{ microphone: Microphone | null; phrases: Phrases | null } | null>(null);
  const alive = useRef(true);

  const drain = useCallback(async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setError(null);
    try {
      while (alive.current && queue.current[0]) {
        const { samples, rate } = queue.current[0];
        const text = await hearPhrase(await toPcm(samples, rate));
        if (!alive.current) return;
        queue.current.shift();
        if (text) write.current(text);
        setPending(queue.current.length);
      }
    } catch (failure) {
      if (!alive.current) return;
      // Lo que no va a salir nunca no puede dejar atascado lo que venga detrás.
      if ((failure as { retryable?: boolean }).retryable === false) { queue.current.shift(); setPending(queue.current.length); }
      setError(failure instanceof Error ? failure : new Error('No se pudo pasar la voz a texto.'));
    } finally { busy.current = false; }
  }, []);

  const stop = useCallback((): void => {
    const current = session.current;
    if (!current) return;
    session.current = null;
    current.microphone?.close();
    current.phrases?.end();
    setListening(false);
    announce('Dictado parado');
  }, []);

  const start = useCallback(async (): Promise<void> => {
    if (session.current) return;
    const mine: { microphone: Microphone | null; phrases: Phrases | null } = { microphone: null, phrases: null };
    session.current = mine;
    setListening(true);
    setError(null);
    warmDictation();
    try {
      const microphone = await openMicrophone({
        onBlock: (samples) => {
          if (session.current !== mine || !mine.phrases) return;
          level.current?.(mine.phrases.add(samples));
          if (mine.phrases.silence > FORGOTTEN) stop();
        },
        onLost: () => { if (session.current === mine) stop(); },
      });
      // Se paró, o se fue de la pantalla, mientras el navegador pedía permiso.
      if (session.current !== mine) { microphone.close(); return; }
      mine.microphone = microphone;
      mine.phrases = new Phrases(microphone.rate, (samples) => {
        queue.current.push({ samples, rate: microphone.rate });
        setPending(queue.current.length);
        void drain();
      });
      announce('Te escucho');
    } catch (failure) {
      if (session.current !== mine) return;
      session.current = null;
      setListening(false);
      setError(failure as Error);
    }
  }, [drain, stop]);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      session.current?.microphone?.close();
      session.current = null;
      queue.current = [];
    };
  }, []);

  return {
    listening,
    writing: pending > 0 && !error,
    error,
    start: useCallback(() => { void start(); }, [start]),
    stop,
    retry: error && pending ? () => { void drain(); } : null,
    onLevel: useCallback((listener) => { level.current = listener; }, []),
  };
}
