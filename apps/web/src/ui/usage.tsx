/**
 * La cuenta del agente y lo que le queda de cuota.
 *
 * Se enseña lo que **queda**, no lo gastado: es lo que se mira antes de mandar trabajo. Cada medidor
 * va con su ventana y con cuándo se reinicia. Es auxiliar: si la cuenta no se puede leer se dice en
 * pequeño, y nunca bloquea nada.
 */
import type { JSX } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import type { UsageLimit, UsageSnapshot } from '@jarvis/contracts';
import { relativeTime } from './bits.jsx';
import { Glyph, STATUS_ICON } from './icons.jsx';
import { USAGE_LOW_PERCENT, usageWindowName } from './labels.js';

const resets = (limit: UsageLimit): string | null => {
  if (!limit.resetsAt) return limit.resetDescription;
  const at = new Date(limit.resetsAt);
  const today = at.toDateString() === new Date().toDateString();
  return `Se reinicia ${today ? 'a las' : `el ${at.toLocaleDateString('es-ES', { weekday: 'long' })} a las`} ${at.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}`;
};

export function UsageMeters({ query }: { query: UseQueryResult<UsageSnapshot> }): JSX.Element | null {
  const usage = query.data;
  // Sin agente que publique cuota la consulta ni se lanza: no hay nada que decir.
  if (!usage && !query.error && query.fetchStatus === 'idle') return null;
  if (!usage) return <p className="small faint">{query.error ? 'No se pudo leer la cuota de la cuenta.' : 'Leyendo la cuota…'}</p>;
  return (
    <section className="usage" aria-label="Cuota de la cuenta">
      <p className="usage-account"><Glyph icon={STATUS_ICON.gauge} size={15} /><span className="truncate">{usage.account?.email ?? 'Cuenta del agente'}</span>{usage.account?.plan ? <span className="faint">{usage.account.plan}</span> : null}</p>
      {usage.limits.map((limit) => {
        const low = limit.remainingPercent <= USAGE_LOW_PERCENT;
        return (
          <div key={limit.label} className={`usage-row ${low ? 'low' : ''}`}>
            <span className="usage-name">{usageWindowName(limit.label)}</span>
            <strong className="num">queda {Math.round(limit.remainingPercent)}%</strong>
            <span className="usage-bar" aria-hidden="true"><i style={{ width: `${limit.remainingPercent}%` }} /></span>
            {resets(limit) ? <small>{resets(limit)}</small> : null}
          </div>
        );
      })}
      {usage.limits.length === 0 ? <p className="small faint">La cuenta no ha dicho su cuota todavía.</p> : null}
      {usage.stale ? <p className="tiny faint">Último dato conocido, {relativeTime(usage.fetchedAt)}.</p> : null}
    </section>
  );
}
