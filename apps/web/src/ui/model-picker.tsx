/**
 * Con qué modelo trabaja el agente.
 *
 * Sin elegir, la CLI usa el que tenga configurado esa máquina, que es lo que casi siempre se quiere.
 * Qué se ofrece lo dice el core (`/api/models`): los alias de la CLI, que no caducan, y lo que la
 * flota ya ha usado, que si se usó existe. Lo que no esté se escribe en «Otro…».
 */
import type { JSX } from 'react';
import { useState } from 'react';
import type { Provider } from '@jarvis/contracts';
import { useModels } from '../api/queries.js';
import { ChipChoices, Choices } from './choices.jsx';
import { EFFORT_CHOICES, effortLabel, MODEL_ID, modelLabel } from './labels.js';

const OTHER = '\u0000otro';

const EXAMPLE: Record<Provider, string> = {
  claude: 'claude-opus-5-5',
  codex: 'gpt-5.6-sol',
  opencode: 'proveedor/modelo',
};

/** Vacío es «el de la máquina»; cualquier otra cosa tiene que parecer un nombre de modelo. */
export const isUsableModel = (value: string): boolean => value === '' || MODEL_ID.test(value);

export function ModelPicker({ provider, value, onChange, current = null }: {
  provider: Provider;
  /** `''` es el modelo por defecto de la máquina. */
  value: string;
  onChange: (value: string) => void;
  /** El que está usando la sesión: es lo que significa «por defecto» aquí. */
  current?: string | null;
}): JSX.Element {
  const models = useModels();
  const [typing, setTyping] = useState(false);

  const options = (models.data?.models ?? []).filter((option) => option.provider === provider);
  // Lo elegido que el catálogo no trae —escrito a mano antes, o el catálogo aún no ha llegado— se
  // sigue viendo como una opción más, en vez de saltar a «Otro…».
  const unlisted = !typing && value !== '' && !options.some((option) => option.id === value) ? [value] : [];
  const ids = [
    ...unlisted,
    ...options.filter((option) => option.kind === 'alias').map((option) => option.id),
    ...options.filter((option) => option.kind === 'seen').map((option) => option.id),
  ];
  const invalid = !isUsableModel(value);

  return (
    <Choices legend="Modelo" value={typing ? OTHER : value}
      onChange={(next) => { setTyping(next === OTHER); onChange(next === OTHER ? '' : next); }}
      options={[
        { value: '', label: 'El de la máquina', help: current ? `Ahora usa ${modelLabel(current)}` : undefined },
        ...ids.map((id) => ({ value: id, label: modelLabel(id) })),
        { value: OTHER, label: 'Otro…' },
      ]}>
      {typing ? (
        <div className="field other-model">
          <input className="input mono" aria-label="Nombre del modelo" aria-invalid={invalid || undefined} placeholder={EXAMPLE[provider]}
            value={value} autoFocus spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => onChange(event.target.value.trim())} />
          {invalid ? <span className="field-help" role="status">Eso no parece un modelo: letras, cifras y . _ : / @ -, sin espacios.</span> : null}
        </div>
      ) : null}
    </Choices>
  );
}

/** Cuánto razona el agente. Vacío es lo que tenga configurado la máquina. OpenCode no lo tiene. */
export function EffortPicker({ provider, value, onChange, current = null }: {
  provider: Provider;
  value: string;
  onChange: (value: string) => void;
  current?: string | null;
}): JSX.Element | null {
  const choices = EFFORT_CHOICES[provider] ?? [];
  if (!choices.length) return null;
  return <ChipChoices legend="Cuánto razona" value={value} onChange={onChange}
    options={[{ value: '', label: current ? `Normal (${effortLabel(current)})` : 'Normal' }, ...choices.map((choice) => ({ value: choice, label: effortLabel(choice) }))]} />;
}
