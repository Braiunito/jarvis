/** Qué IA lo hace. Se recuerda en el servidor y vale para todo: renombrar, buscar y ordenar un mensaje. */
import type { JSX } from 'react';
import type { AiEngineChoice } from '@jarvis/contracts';
import { useAi, useSaveAiSettings } from '../../api/ai.js';
import { ErrorNote } from '../bits.jsx';
import { ChipChoices } from '../choices.jsx';
import { AI_NAME, USAGE_LOW_PERCENT } from '../labels.js';

export function EngineChoice(): JSX.Element {
  const ai = useAi();
  const save = useSaveAiSettings();
  const engines = ai.data?.engines ?? [];
  const chosen = ai.data?.settings.engine ?? 'auto';
  const left = engines.find((engine) => engine.id === chosen)?.remainingPercent ?? null;
  return (
    <div className="ai-engine">
      <ChipChoices<AiEngineChoice> legend="Con qué IA" value={chosen} onChange={(engine) => save.mutate({ engine })}
        options={[{ value: 'auto', label: 'La que tenga más cuota' }, ...engines.map(({ id, available }) => ({ value: id, label: id === 'codex' ? 'Codex (OpenAI)' : AI_NAME[id], disabled: !available, ...(available ? {} : { help: `No está instalada en ${ai.data!.host}` }) }))]} />
      {left === null ? null : <p className={`field-help ${left < USAGE_LOW_PERCENT ? 'warn' : ''}`}>Le queda un {left} % de cuota.</p>}
      <ErrorNote error={ai.error ?? save.error} />
    </div>
  );
}
