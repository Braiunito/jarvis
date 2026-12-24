/**
 * Los atajos: lo que se le pide a un agente una y otra vez, a un toque.
 *
 * En el teléfono teclear «haz commit y push» veinte veces al día es la mitad del trabajo. Tocar la
 * frase la pone en la caja, por si hay que añadirle algo; el botón de su derecha la manda tal cual.
 * Son de este navegador: se añaden con lo que haya escrito y se quitan aquí mismo.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { Sheet } from '../sheet.jsx';

const KEY = 'jarvis.phrases';
const DEFAULTS = [
  'Haz commit y push.',
  'Despliega los cambios y comprueba que todo funciona.',
  'Pasa todas las pruebas y corrige lo que falle.',
  'Continúa.',
  'Resume lo que hiciste y qué queda pendiente.',
];

export function readPhrases(): string[] {
  try {
    const saved: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? 'null');
    if (Array.isArray(saved)) return saved.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
  } catch { /* Guardado ilegible o sin permiso: valen las de siempre. */ }
  return DEFAULTS;
}
const save = (phrases: string[]): void => {
  try { window.localStorage.setItem(KEY, JSON.stringify(phrases)); } catch { /* Sirven hasta recargar. */ }
};

export function PhrasesSheet({ open, onClose, draft, onInsert, onSend, onAside }: {
  open: boolean;
  onClose: () => void;
  /** Lo que hay escrito: se ofrece guardarlo como atajo. */
  draft: string;
  onInsert: (phrase: string) => void;
  onSend: (phrase: string) => void;
  onAside?: (() => void) | undefined;
}): JSX.Element {
  const [phrases, setPhrases] = useState(readPhrases);
  const [editing, setEditing] = useState(false);
  const update = (next: string[]): void => { setPhrases(next); save(next); };
  const candidate = draft.trim();
  return (
    <Sheet open={open} onClose={() => { setEditing(false); onClose(); }} title="Atajos"
      actions={phrases.length ? <button type="button" className="btn small ghost" onClick={() => setEditing(!editing)}>{editing ? 'Listo' : 'Editar'}</button> : null}>
      {onAside && !editing ? (
        <button type="button" className="option" onClick={onAside}>
          <Glyph icon={ACTION_ICON.aside} size={19} />
          <span className="option-text"><strong>Preguntar aparte</strong><small>Una duda sin interrumpir al agente ni dejarla en el hilo.</small></span>
        </button>
      ) : null}
      <ul className="phrases">
        {phrases.map((phrase) => (
          <li key={phrase}>
            <button type="button" className="phrase" disabled={editing} onClick={() => onInsert(phrase)}>{phrase}</button>
            {editing
              ? <button type="button" className="icon-btn" aria-label={`Quitar «${phrase}»`} onClick={() => update(phrases.filter((other) => other !== phrase))}><Glyph icon={ACTION_ICON.remove} size={18} /></button>
              : <button type="button" className="icon-btn" aria-label={`Enviar «${phrase}»`} title="Enviar ya" onClick={() => onSend(phrase)}><Glyph icon={ACTION_ICON.send} size={18} /></button>}
          </li>
        ))}
      </ul>
      {candidate && candidate.length <= 600 && !phrases.includes(candidate) ? (
        <button type="button" className="btn" onClick={() => update([candidate, ...phrases])}><Glyph icon={ACTION_ICON.new} />Guardar lo que has escrito</button>
      ) : !phrases.length ? <p className="muted">Escribe algo en la caja y vuelve aquí para guardarlo como atajo.</p> : null}
    </Sheet>
  );
}
