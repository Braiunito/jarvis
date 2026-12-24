/**
 * Los pasos de un tramo, uno por línea.
 *
 * Se lee de arriba abajo como una lista de lo que hizo: la forma y el color dicen la clase; el
 * texto, sobre qué; a la derecha, lo que tardó. Tocar un paso enseña lo que se le pidió a la
 * herramienta y lo que contestó, tal cual. Un agente encargado es una fila más grande: dice en qué anda
 * y, al abrirla, qué se le pidió, sus pasos y lo que contestó.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { agentState, clock, providerName, type Step } from './activity.js';
import { CopyButton, Link } from './bits.jsx';
import { ACTION_ICON, Glyph, PROVIDER_ICON, STEP_ICON } from './icons.jsx';
import { modelLabel } from './labels.js';
import { Markdown } from './markdown.jsx';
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
  const shown = fold ? steps.filter((step) => edge.includes(step) || step.status === 'error' || (step.agent && step.status === 'running')) : steps;
  const more = fold ? (
    <li><button type="button" className="steps-more" onClick={() => setAll(true)}>
      {steps.length - shown.length} pasos más
    </button></li>
  ) : null;
  return (
    <ol className="steps">
      {live ? more : null}
      {shown.map((step) => (step.agent ? <AgentRow key={step.key} step={step} /> : <StepRow key={step.key} step={step} />))}
      {live ? null : more}
    </ol>
  );
}

/** Los agentes que lanzó seguidos. Con más de uno, arriba se dice cuántos y cuántos siguen. */
export function AgentGroup({ steps, live = false }: { steps: Step[]; live?: boolean }): JSX.Element {
  const working = steps.filter((step) => step.status === 'running').length;
  return (
    <section className="agents" aria-label="Agentes encargados">
      {steps.length > 1 ? <p className="agents-head">{steps.length} agentes{working ? <span>{working === steps.length ? ' trabajando' : `, ${working} trabajando`}</span> : null}</p> : null}
      <StepList steps={steps} live={live} />
    </section>
  );
}

function AgentRow({ step }: { step: Step }): JSX.Element {
  const [open, setOpen] = useState(false);
  const work = step.agent!;
  const running = step.status === 'running';
  const now = useNow(running);
  const ms = running ? now - step.from : step.to === null ? null : step.to - step.from;
  const who = providerName(work.provider);
  const kind = [who && work.host ? `${who} en ${work.host}` : who ?? work.type, work.model ? modelLabel(work.model).split(',')[0] : null].filter(Boolean).join(', ');
  const icon = step.status === 'error' ? ACTION_ICON.reject : (work.provider && PROVIDER_ICON[work.provider]) || STEP_ICON.agent;
  return (
    <li className={`step agent-row ${step.status} ${open ? 'open' : ''}`}>
      <button type="button" className="step-line" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
        <span className="step-mark agent"><Glyph icon={icon} size={15} /></span>
        <span className="agent-text">
          <span className="agent-task">{step.target || work.type || 'Otro agente'}</span>
          {kind && kind !== step.target ? <span className="agent-kind">{kind}</span> : null}
          <span className={`agent-state ${step.status === 'error' ? 'step-failed' : ''}`}>{agentState(step)}</span>
        </span>
        {ms !== null && (running || ms >= 1000) ? <span className="step-time">{clock(ms)}</span> : null}
        <Glyph icon={ACTION_ICON.scrollDown} size={15} className="chevron" />
      </button>
      {open ? (
        <div className="agent-detail">
          {work.brief ? <Brief text={work.brief} /> : null}
          {work.steps.length ? <div><h4>Lo que hizo</h4><StepList steps={work.steps} live={running} /></div> : null}
          {work.report ? <div className="agent-report"><h4>{running ? 'Lo último que ha dicho' : 'Lo que contestó'}</h4><Markdown source={work.report} /><CopyButton text={work.report} /></div> : null}
          {!work.steps.length && !work.report ? <p className="tiny faint">{running ? 'Todavía no ha contado nada.' : work.lost ? 'Esta CLI no cuenta lo que hacen los agentes que lanza.' : 'No quedó registro de lo que hizo.'}</p> : null}
          {work.run ? <Link className="agent-open" to={`/runs/${work.run}`}>Abrir en Trabajo</Link> : null}
        </div>
      ) : null}
    </li>
  );
}

/** Lo que se le pidió. Un encargo largo se asoma, y se lee entero si se quiere. */
function Brief({ text }: { text: string }): JSX.Element {
  const long = text.length > 280 || text.split('\n').length > 4;
  const [all, setAll] = useState(!long);
  return (
    <div>
      <h4>Lo que se le pidió</h4>
      <p className={`agent-brief ${all ? '' : 'cut'}`}>{text}</p>
      {long ? <button type="button" className="linklike" aria-expanded={all} onClick={() => setAll((value) => !value)}>{all ? 'Ver menos' : 'Ver entero'}</button> : null}
    </div>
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
