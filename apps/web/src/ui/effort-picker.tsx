/**
 * Cuánto razona el agente en el próximo envío. Vacío es lo que tenga configurado la máquina.
 */
import type { JSX } from 'react';
import type { Provider } from '@jarvis/contracts';
import { EFFORT_CHOICES, effortLabel } from './labels.js';

export function EffortPicker({ provider, value, onChange, current = null }: {
  provider: Provider;
  value: string;
  onChange: (value: string) => void;
  /** El que está usando la sesión. */
  current?: string | null;
}): JSX.Element | null {
  const choices = EFFORT_CHOICES[provider] ?? [];
  if (!choices.length) return null;
  const shown = value ? effortLabel(value) : current ? `auto · ${effortLabel(current)}` : 'auto';
  return (
    <span className="effort-picker">
      <span className="effort-name" aria-hidden="true">Effort</span>
      <span className="effort-current" aria-hidden="true">{shown}</span>
      <select className="select" aria-label="Effort" value={value} onChange={(event) => onChange(event.target.value)}
        title="Cuánto razona el modelo">
        <option value="">{current ? `Por defecto (ahora ${effortLabel(current)})` : 'Effort por defecto'}</option>
        {choices.map((choice) => <option key={choice} value={choice}>{effortLabel(choice)}</option>)}
      </select>
    </span>
  );
}
