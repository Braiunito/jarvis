/**
 * Elegir una entre varias, en una hoja: una fila por opción, con lo que significa cada una.
 *
 * Por debajo son botones de radio de verdad: las flechas pasan de una a otra y un lector de
 * pantalla dice cuántas hay y cuál está puesta. Se toca en cualquier parte de la fila.
 */
import type { JSX, ReactNode } from 'react';
import { useId, useRef } from 'react';
import { ACTION_ICON, Glyph, type LucideIcon } from './icons.jsx';

export interface Choice<T extends string> {
  value: T;
  label: string;
  help?: string | undefined;
  icon?: LucideIcon;
  tone?: 'ok' | 'warn' | 'danger';
  disabled?: boolean;
}

export function Choices<T extends string>({ legend, hideLegend = false, value, onChange, onPick, options, children }: {
  legend: string;
  /** Cuando la hoja ya se llama así, repetirlo sobra a la vista pero no al oído. */
  hideLegend?: boolean;
  value: T;
  onChange: (value: T) => void;
  /** Elegido con el dedo o con Enter, aunque fuera la que ya estaba: se puede cerrar. Con las flechas se está mirando. */
  onPick?: () => void;
  options: Array<Choice<T>>;
  children?: ReactNode;
}): JSX.Element {
  const name = useId();
  const pointed = useRef(false);
  return (
    <fieldset className="options"
      onPointerDown={() => { pointed.current = true; }}
      onKeyDown={(event) => { pointed.current = false; if (event.key === 'Enter') onPick?.(); }}
      onClick={(event) => { if (pointed.current && event.target instanceof HTMLInputElement && event.target.type === 'radio') onPick?.(); }}>
      <legend className={hideLegend ? 'visually-hidden' : undefined}>{legend}</legend>
      {options.map((option) => (
        <label key={option.value} className={`option ${option.tone ?? ''}`} aria-disabled={option.disabled || undefined}>
          <input type="radio" name={name} value={option.value} checked={option.value === value} disabled={option.disabled}
            onChange={() => onChange(option.value)} />
          {option.icon ? <Glyph icon={option.icon} size={18} /> : null}
          <span className="option-text"><strong>{option.label}</strong>{option.help ? <small>{option.help}</small> : null}</span>
          <Glyph icon={ACTION_ICON.approve} size={18} className="tick" />
        </label>
      ))}
      {children}
    </fieldset>
  );
}

/** Lo mismo en una fila de píldoras, para cuando las opciones se explican solas. */
export function ChipChoices<T extends string>({ legend, value, onChange, options }: {
  legend: string;
  value: T;
  onChange: (value: T) => void;
  options: Array<Choice<T>>;
}): JSX.Element {
  const name = useId();
  return (
    <fieldset className="chip-choices">
      <legend className="field-label">{legend}</legend>
      <div className="chip-wrap">
        {options.map((option) => (
          <label key={option.value} className="chip-btn" aria-disabled={option.disabled || undefined} title={option.help}>
            <input type="radio" name={name} value={option.value} checked={option.value === value} disabled={option.disabled} onChange={() => onChange(option.value)} />
            {option.icon ? <Glyph icon={option.icon} size={15} /> : null}{option.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
