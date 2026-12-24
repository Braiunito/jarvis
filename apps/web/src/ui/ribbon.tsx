/**
 * La cinta: el trabajo del agente de un vistazo.
 *
 * Cada tramo es un paso. Su ancho es lo que duró y su color, de qué clase es: leer, editar,
 * ejecutar, buscar en la web, encargar a otro agente. Lo fino entre tramos es el agente pensando.
 * Un paso que falló lleva además una muesca, porque el color solo no lo dice todo.
 *
 * Es la misma en la conversación, en Trabajo y en la lista de sesiones. Mientras el trabajo sigue,
 * crece; al terminar se queda como la huella de lo que pasó. Quien no ve la cinta tiene lo mismo en
 * palabras: «12 lecturas, 3 ediciones, 8 comandos».
 */
import type { JSX, PointerEvent as ReactPointerEvent } from 'react';
import { useMemo, useState } from 'react';
import { clock, countSteps, failures, segmentsOf, type Activity } from './activity.js';
import { useNow } from './use-now.js';

export function Ribbon({ activity, live, size = 'normal' }: {
  activity: Activity;
  live: boolean;
  size?: 'thin' | 'normal';
}): JSX.Element {
  const now = useNow(live);
  const segments = useMemo(() => segmentsOf(activity, now, live), [activity, now, live]);
  const [tip, setTip] = useState<{ x: number; text: string } | null>(null);

  // El nombre de cada tramo, al pasar el ratón: con el dedo se toca la cinta entera y se abre la lista.
  const onMove = (event: ReactPointerEvent<HTMLSpanElement>): void => {
    if (event.pointerType !== 'mouse') return;
    const index = (event.target as HTMLElement).dataset['i'];
    const segment = index === undefined ? undefined : segments[Number(index)];
    if (!segment) { setTip(null); return; }
    const box = event.currentTarget.getBoundingClientRect();
    setTip({ x: Math.min(box.width, Math.max(0, event.clientX - box.left)), text: `${segment.label}, ${clock(segment.to - segment.from)}` });
  };

  return (
    <span className={`ribbon ${size} ${live ? 'live' : ''}`} aria-hidden="true" onPointerMove={onMove} onPointerLeave={() => setTip(null)}>
      {segments.length === 0 ? <i className="think" style={{ flexGrow: 1 }} /> : segments.map((segment, index) => (
        <i key={index} data-i={index} className={`${segment.cls} ${segment.failed ? 'failed' : ''}`}
          style={{ flexGrow: Math.max(1, Math.round(segment.to - segment.from)) }} />
      ))}
      {tip ? <span className="ribbon-tip" style={{ left: tip.x, translate: `${-Math.round((tip.x / 360) * 100)}% 0` }}>{tip.text}</span> : null}
    </span>
  );
}

/** Los pasos en palabras, cada clase con su muestra de color: leyenda y resumen a la vez. */
export function RibbonLegend({ activity }: { activity: Activity }): JSX.Element | null {
  const counts = countSteps(activity.steps);
  const failed = failures(activity.steps);
  if (counts.length === 0) return null;
  return (
    <span className="ribbon-legend">
      {counts.map((entry) => <span key={entry.cls} className={`legend-item ${entry.cls}`}>{entry.text}</span>)}
      {failed ? <span className="legend-item failed">{failed === 1 ? '1 falló' : `${failed} fallaron`}</span> : null}
    </span>
  );
}

/** Lo mismo que dice la cinta, para quien no la ve. */
export function describeActivity(activity: Activity, ms: number | null): string {
  const counts = countSteps(activity.steps).map((entry) => entry.text);
  const failed = failures(activity.steps);
  return [
    counts.length ? counts.join(', ') : 'sin pasos',
    failed ? `${failed} con fallo` : '',
    ms === null ? '' : clock(ms),
  ].filter(Boolean).join(', ');
}
