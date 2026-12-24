/**
 * Los pasos de un tramo, uno por línea.
 *
 * Se lee de arriba abajo como una lista de lo que hizo: la forma y el color dicen la clase; el
 * texto, sobre qué; a la derecha, lo que tardó. Tocar un paso enseña lo que se le pidió a la
 * herramienta y lo que contestó, tal cual.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { clock, type Step } from './activity.js';
import { CopyButton } from './bits.jsx';
import { ACTION_ICON, Glyph, STEP_ICON } from './icons.jsx';
import { MediaSheet } from './media-sheet.jsx';
import { useNow } from './use-now.js';

/** Más pasos que éstos seguidos se resumen: los primeros, y el resto a un toque. */
const FOLD_OVER = 9;
const SHOWN = 6;

export function StepList({ steps, live = false }: { steps: Step[]; live?: boolean }): JSX.Element {
  const [all, setAll] = useState(false);
  const fold = !all && steps.length > FOLD_OVER;
  // En marcha importa lo último; terminado, por dónde empezó. Lo que falló no se esconde nunca.
  const edge = live ? steps.slice(-SHOWN) : steps.slice(0, SHOWN);
  const shown = fold ? steps.filter((step) => edge.includes(step) || step.status === 'error') : steps;
  const more = fold ? (
    <li><button type="button" className="steps-more" onClick={() => setAll(true)}>
      {steps.length - shown.length} pasos más
    </button></li>
  ) : null;
  return (
    <ol className="steps">
      {live ? more : null}
      {shown.map((step) => <StepRow key={step.key} step={step} />)}
      {live ? null : more}
    </ol>
  );
}

function StepRow({ step }: { step: Step }): JSX.Element {
  const [open, setOpen] = useState(false);
  const [report, setReport] = useState(false);
  const running = step.status === 'running';
  const now = useNow(running);
  const ms = (step.to ?? now) - step.from;
  const detail = step.input !== null || step.output !== null;
  const line = <>
    <span className={`step-mark ${step.cls}`}><Glyph icon={step.status === 'error' ? ACTION_ICON.reject : STEP_ICON[step.cls]} size={13} /></span>
    <span className="step-text">
      <span className="step-verb">{running ? step.doing : step.done}</span>{step.target ? <> <span className="step-target">{step.target}</span></> : null}
      {step.status === 'error' ? <span className="step-failed"> Falló</span> : null}
      {step.progress ? <span className="step-progress">{step.progress}</span> : null}
    </span>
    {running || ms >= 1000 ? <span className="step-time">{clock(ms)}</span> : null}
  </>;
  return (
    <li className={`step ${step.status} ${open ? 'open' : ''}`}>
      {detail
        ? <button type="button" className="step-line" aria-expanded={open} onClick={() => setOpen((value) => !value)}>{line}</button>
        : <div className="step-line">{line}</div>}
      {step.media ? <>
        <button type="button" className="btn small step-report" onClick={() => setReport(true)}>Abrir el informe</button>
        <MediaSheet id={step.media} open={report} onClose={() => setReport(false)} />
      </> : null}
      {open ? (
        <div className="step-detail">
          {step.input ? <Raw label="Pidió" text={step.input} /> : null}
          {step.output ? <Raw label={step.truncated ? 'Contestó (recortado)' : 'Contestó'} text={step.output} /> : null}
          {!step.output && !running ? <p className="tiny faint">No devolvió nada.</p> : null}
        </div>
      ) : null}
    </li>
  );
}

function Raw({ label, text }: { label: string; text: string }): JSX.Element {
  return (
    <figure className="raw">
      <figcaption><span>{label}</span><CopyButton text={text} label={`Copiar: ${label.toLowerCase()}`} /></figcaption>
      <pre tabIndex={0}>{text}</pre>
    </figure>
  );
}
