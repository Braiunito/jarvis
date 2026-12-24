/**
 * Piezas pequeñas que se repiten en varias pantallas. Cada una lleva su comportamiento accesible
 * —roles, teclado, foco— porque es justo lo que se hace mal cuando se copia y pega.
 */
import type { JSX, ReactNode } from 'react';
import { Glyph, type LucideIcon } from './icons.jsx';

export interface SegmentOption<T extends string> {
  value: T;
  label: string;
  icon?: LucideIcon;
  hint?: string;
}

/** Elección entre pocas opciones excluyentes, todas a la vista. */
export function Segmented<T extends string>({ options, value, onChange, label }: {
  options: Array<SegmentOption<T>>;
  value: T;
  onChange: (value: T) => void;
  label: string;
}): JSX.Element {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((option) => (
        <button key={option.value} type="button" aria-pressed={option.value === value} title={option.hint} onClick={() => onChange(option.value)}>
          {option.icon ? <Glyph icon={option.icon} /> : null}{option.label}
        </button>
      ))}
    </div>
  );
}

/** Un filtro de la fila de filtros: se enciende y se apaga, y dice cuántos hay detrás. */
export function FilterChip({ active, onClick, children, count, icon, title }: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
  icon?: LucideIcon;
  title?: string;
}): JSX.Element {
  return (
    <button type="button" className="chip-btn" aria-pressed={active} title={title} onClick={onClick}>
      {icon ? <Glyph icon={icon} size={15} /> : null}{children}{count === undefined ? null : <span className="num">{count}</span>}
    </button>
  );
}
