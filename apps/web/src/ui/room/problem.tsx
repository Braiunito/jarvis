import type { JSX } from 'react';
import { ACTION_ICON, Glyph } from '../icons.jsx';

/** Algo no salió. Se queda a la vista hasta que se cierra o se arregla. */
export function Problem({ text, onClose, quiet = false }: { text: string; onClose?: () => void; quiet?: boolean }): JSX.Element | null {
  if (!text) return null;
  return <div className={`notice ${quiet ? 'warn' : 'danger'} room-problem`} role={quiet ? 'status' : 'alert'}><Glyph icon={ACTION_ICON.error} size={16} /><p>{text}</p>
    {onClose ? <button type="button" className="icon-btn" aria-label="Cerrar el aviso" onClick={onClose}><Glyph icon={ACTION_ICON.reject} size={16} /></button> : null}</div>;
}
