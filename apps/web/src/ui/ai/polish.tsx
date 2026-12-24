/**
 * Ordenar un mensaje antes de mandarlo: lo que se dicta o se escribe con prisa, claro y sin perder nada.
 *
 * No manda: deja el texto en la caja para leerlo, y se deshace con un toque. Si se sigue escribiendo
 * mientras contesta, gana lo que se escribe.
 */
import type { JSX } from 'react';
import { useEffect, useRef, useState } from 'react';
import type { AiEngineId } from '@jarvis/contracts';
import { runAi } from '../../api/ai.js';
import { announce } from '../announce.jsx';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { AI_NAME } from '../labels.js';
import { catchFocus } from '../sheet.jsx';

/** Por debajo de esto no hay nada que ordenar, y el botón sólo estorbaría. */
const WORTH = 100;

export interface Polish {
  offered: boolean;
  busy: boolean;
  run: () => void;
  note: JSX.Element | null;
}

export function usePolish(value: string, write: (value: string) => void): Polish {
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ before: string; after: string; engine: AiEngineId | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef({ value, write, alive: true });
  latest.current.value = value;
  latest.current.write = write;
  useEffect(() => { const box = latest.current; box.alive = true; return () => { box.alive = false; }; }, []);

  const run = (): void => {
    const before = value;
    setBusy(true); setError(null); setDone(null);
    runAi('polish', { text: before }).then((job) => {
      if (job.status === 'failed' || !job.text) throw new Error(job.error ?? 'No se pudo ordenar el mensaje.');
      const box = latest.current;
      if (!box.alive || box.value !== before) return;
      box.write(job.text);
      setDone({ before, after: job.text, engine: job.engine });
      announce('Mensaje ordenado');
    }).catch((failure: unknown) => { if (latest.current.value === before) setError(failure instanceof Error ? failure.message : 'No se pudo ordenar el mensaje.'); })
      .finally(() => setBusy(false));
  };
  const undo = done && value === done.after ? done : null;
  return {
    offered: value.trim().length >= WORTH && !undo,
    busy,
    run,
    note: undo ? (
      <p className="dock-note"><Glyph icon={ACTION_ICON.aiWrite} size={14} />Ordenado{undo.engine ? ` con ${AI_NAME[undo.engine]}` : ''}. Léelo antes de mandarlo.
        <button ref={catchFocus} type="button" className="linklike" onClick={() => { write(undo.before); setDone(null); }}>Deshacer</button></p>
    ) : error && value ? <p className="dock-note danger" role="alert"><Glyph icon={ACTION_ICON.error} size={14} />{error}</p> : null,
  };
}
