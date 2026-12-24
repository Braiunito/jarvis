/**
 * El recorrido de un trabajo: lo que dijo el agente y, entre frase y frase, lo que hizo.
 *
 * Va en el orden en que pasó. Lo dicho se lee como texto; los pasos se cuentan juntos en una línea
 * —«4 lecturas, 1 edición»— que se abre para ver cada uno. Lo último de un trabajo en marcha está
 * siempre abierto: es lo que se ha venido a mirar. Los agentes que encargó van aparte, uno por fila.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { clock, countSteps, failures, stepLabel, type Activity, type FlowItem, type Step } from '../activity.js';
import { CopyButton } from '../bits.jsx';
import { ACTION_ICON, Glyph } from '../icons.jsx';
import { Markdown } from '../markdown.jsx';
import { AgentGroup, StepList } from '../steps.jsx';

/** Hasta aquí los pasos se ven sin abrir nada: resumir dos líneas en una no ahorra nada. */
const INLINE_STEPS = 2;

/** Una frase de paso —«ahora miro las pruebas»— no necesita su fila de botones. */
const BRIEF = 260;

export function Flow({ activity, live, onFork, forking = false, skipLast = false }: {
  activity: Activity;
  live: boolean;
  /** Seguir en otra conversación desde una respuesta: recibe todo lo dicho hasta ella. */
  onFork?: (answers: string[]) => void;
  forking?: boolean;
  /** La última respuesta se pinta aparte, fuera del recorrido. */
  skipLast?: boolean;
}): JSX.Element {
  const last = activity.items.at(-1);
  const lastSay = [...activity.items].reverse().find((item) => item.kind === 'say');
  const says: string[] = [];
  return (
    <div className="flow">
      {activity.items.map((item) => {
        if (item.kind === 'say') says.push(item.text);
        if (skipLast && item === lastSay) return null;
        const answers = [...says];
        return <FlowPiece key={item.key} item={item} live={live && item === last} forking={forking}
          {...(onFork ? { onFork: () => onFork(answers) } : {})} />;
      })}
    </div>
  );
}

function FlowPiece({ item, live, onFork, forking }: { item: FlowItem; live: boolean; onFork?: () => void; forking: boolean }): JSX.Element {
  switch (item.kind) {
    case 'say': return (
      <div className={`answer ${item.text.length < BRIEF ? 'brief' : ''}`}>
        <Markdown source={item.text} />
        <div className="answer-actions">
          <CopyButton text={item.text} />
          {onFork ? <ForkButton disabled={forking} onClick={onFork} /> : null}
        </div>
      </div>
    );
    case 'steer': return <div className="mine"><div className="mine-bubble"><p>{item.text}</p></div><p className="mine-note">Enviado mientras trabajaba</p></div>;
    case 'notice': return (
      <div className={`flow-notice ${item.tone}`}>
        <Glyph icon={item.tone === 'info' ? ACTION_ICON.info : ACTION_ICON.error} size={15} />
        <div><p>{item.text}</p>{item.detail ? <pre className="flow-detail">{item.detail}</pre> : null}</div>
      </div>
    );
    case 'steps': return <StepGroup steps={item.steps} live={live} />;
    case 'agents': return <AgentGroup steps={item.steps} live={live} />;
  }
}

function StepGroup({ steps, live }: { steps: Step[]; live: boolean }): JSX.Element {
  const [manual, setManual] = useState<boolean | null>(null);
  const failed = failures(steps);
  const real = steps.filter((step) => step.cls !== 'think');
  if (steps.length <= INLINE_STEPS || (live && manual === null)) return <StepList steps={steps} live={live} />;
  const open = manual ?? false;
  const took = Math.max(...steps.map((step) => step.to ?? step.from)) - steps[0]!.from;
  const words = countSteps(real).map((entry) => entry.text).join(', ') || `${steps.length} pasos`;
  return (
    <div className={`step-group ${open ? 'open' : ''}`}>
      <button type="button" className="step-summary" aria-expanded={open} onClick={() => setManual(!open)}>
        <span className="step-dots" aria-hidden="true">{real.slice(0, 14).map((step) => <i key={step.key} className={`${step.cls} ${step.status}`} title={stepLabel(step)} />)}</span>
        <span className="step-words">{words}{failed ? <span className="step-failed">, {failed} con fallo</span> : null}</span>
        {took >= 1000 ? <span className="step-time">{clock(took)}</span> : null}
        <Glyph icon={ACTION_ICON.scrollDown} size={15} className="chevron" />
      </button>
      {open ? <StepList steps={steps} /> : null}
    </div>
  );
}

export function ForkButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }): JSX.Element {
  return (
    <button type="button" className="copy-btn" title="Seguir en otra conversación desde aquí" aria-label="Bifurcar desde aquí" disabled={disabled} onClick={onClick}>
      <Glyph icon={ACTION_ICON.fork} size={15} />
    </button>
  );
}
