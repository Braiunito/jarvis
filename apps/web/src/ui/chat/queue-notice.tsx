/**
 * Un mensaje esperando turno.
 *
 * «Enviar ahora» lo mete en el turno en marcha cuando ese trabajo lo admite. Si no, lo único que
 * adelanta el mensaje es parar lo que corre, y eso se llama por su nombre y se confirma.
 */
import type { JSX } from 'react';
import type { Run } from '@jarvis/contracts';
import { useSendNow } from '../../api/queries.js';
import { ErrorNote } from '../bits.jsx';
import { ACTION_ICON, Glyph, RUN_STATUS_ICON } from '../icons.jsx';
import { canInject } from '../send-now.js';
import { askConfirm } from '../sheet.jsx';

export const goToRun = (runId: string): void => {
  document.getElementById(`turn-r${runId}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
};

export function QueueNotice({ run, blocking, older = false }: { run: Run; blocking?: Run; older?: boolean }): JSX.Element {
  const sendNow = useSendNow();
  const delivering = Boolean(run.steeringIntoRunId);
  const inject = Boolean(blocking) && canInject(run, blocking!);
  const interrupt = Boolean(blocking) && !inject && !older && ['running', 'waiting'].includes(blocking!.status);
  const stopAndSend = async (): Promise<void> => {
    if (await askConfirm({
      title: '¿Parar lo que está haciendo?',
      body: 'El turno en marcha no admite mensajes a mitad de camino. Se parará donde esté y empezará con éste.',
      confirm: 'Parar y enviar',
      cancel: 'Seguir esperando',
      danger: true,
    })) sendNow.mutate({ runId: run.id, mode: 'interrupt' });
  };
  return (
    <div className="queue-notice" role="status">
      <p><Glyph icon={RUN_STATUS_ICON.queued} size={15} />{delivering
        ? 'Entregando este mensaje al turno en marcha. El agente lo lee en cuanto acabe el paso que está haciendo.'
        : blocking ? 'En cola: empezará cuando termine el trabajo anterior.' : 'En cola: empezará cuando haya disponibilidad.'}</p>
      {!delivering || blocking ? (
        <div className="row">
          {!delivering && inject ? (
            <button type="button" className="btn small primary" disabled={sendNow.isPending} title="Entra en el turno en marcha, sin pararlo"
              onClick={() => sendNow.mutate({ runId: run.id, mode: 'inject' })}>Enviar ahora</button>
          ) : null}
          {!delivering && interrupt ? (
            <button type="button" className="btn small" disabled={sendNow.isPending} onClick={() => void stopAndSend()}>Interrumpir y enviar</button>
          ) : null}
          {blocking ? <button type="button" className="btn small ghost" onClick={() => goToRun(blocking.id)}>
            <Glyph icon={ACTION_ICON.scrollUp} size={14} />Ir al trabajo en curso</button> : null}
        </div>
      ) : null}
      <ErrorNote error={sendNow.error} />
    </div>
  );
}
