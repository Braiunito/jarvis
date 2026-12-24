/**
 * Ahora: qué está haciendo el agente en este momento.
 *
 * Pegada encima de donde se escribe, para que se vea sin bajar ni buscarla. La cinta crece con cada
 * paso; debajo, la acción en curso con su reloj; y Parar siempre en el mismo sitio.
 */
import type { JSX } from 'react';
import type { Run } from '@jarvis/contracts';
import { useCancelRun } from '../../api/queries.js';
import { useRunActivity } from '../../api/run-activity.js';
import { clock, currentStep } from '../activity.js';
import { ErrorNote } from '../bits.jsx';
import { ACTION_ICON, Glyph, RUN_STATUS_ICON, STEP_ICON } from '../icons.jsx';
import { RUN_STATUS } from '../labels.js';
import { Ribbon } from '../ribbon.jsx';
import { useNow } from '../use-now.js';
import { goToRun } from './queue-notice.jsx';

export function NowBar({ run, queued }: { run: Run; queued: number }): JSX.Element {
  const { activity, reconnecting } = useRunActivity(run);
  const cancel = useCancelRun();
  const now = useNow(true);
  const step = currentStep(activity);
  const working = run.status === 'running';
  const stopping = run.status === 'cancelling' || cancel.isPending;
  const label = stopping ? 'Parando' : working ? step.label : RUN_STATUS[run.status].name;
  const stepMs = working && step.since !== null ? now - step.since : 0;
  return (
    <section className="now" aria-label="Trabajo en marcha">
      <Ribbon activity={activity} live={working} size="thin" />
      <div className="now-row">
        <button type="button" className="now-main" onClick={() => goToRun(run.id)} title="Ir al trabajo en curso">
          <span className={`step-mark ${working ? step.cls : 'think'}`}><Glyph icon={working ? STEP_ICON[step.cls] : RUN_STATUS_ICON[run.status]} size={13} /></span>
          <span className="now-text truncate">{label}{stepMs > 4000 ? <span className="num">, {clock(stepMs)}</span> : null}</span>
          <span className="now-total num">{reconnecting ? 'Reconectando' : queued ? `+${queued} en cola` : clock(now - Date.parse(run.startedAt ?? run.createdAt))}</span>
        </button>
        <button type="button" className="btn small danger" disabled={stopping} onClick={() => cancel.mutate(run.id)}>
          <Glyph icon={ACTION_ICON.halt} size={12} />Parar
        </button>
      </div>
      <ErrorNote error={cancel.error} />
    </section>
  );
}
