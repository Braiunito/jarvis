/**
 * El marco de lo que se ve sin haber entrado: varias cintas de trabajo a la vez, que es lo que hay
 * detrás de la puerta. No cuentan nada de verdad —aquí todavía no se sabe quién mira—, así que son
 * dibujo y nadie las lee en voz alta.
 */
import type { JSX, ReactNode } from 'react';

const KINDS = ['read', 'think', 'read', 'run', 'think', 'edit', 'run', 'web', 'read', 'think', 'agent', 'edit'];

/** Siempre el mismo dibujo: una puerta que cambia de cara cada vez no se reconoce. */
function lane(seed: number): Array<{ kind: string; width: number }> {
  let value = seed * 7919 + 17;
  const next = (): number => { value = (value * 48_271) % 2_147_483_647; return value / 2_147_483_647; };
  return Array.from({ length: 13 + Math.floor(next() * 9) }, () => {
    const kind = KINDS[Math.floor(next() * KINDS.length)]!;
    return { kind, width: kind === 'think' ? 6 + next() * 30 : 10 + next() ** 2 * 130 };
  });
}
const LANES = Array.from({ length: 16 }, (_, index) => ({ steps: lane(index + 3), reach: 46 + ((index * 37) % 53) }));

export function Entrance({ lead, children }: { lead: string; children: ReactNode }): JSX.Element {
  return <div className="entrance">
    <div className="lanes" aria-hidden="true">{LANES.map((one, index) => (
      <span key={index} className="ribbon" style={{ width: `${one.reach}%`, animationDelay: `${(index * 67) % 400}ms` }}>
        {one.steps.map((step, at) => <i key={at} className={step.kind} style={{ flexGrow: step.width }} />)}</span>
    ))}</div>
    <main className="entrance-main">
      <header><h1>Jarvis</h1><p>{lead}</p></header>
      {children}
    </main>
  </div>;
}
