/**
 * Salud: dónde duele y desde cuándo.
 *
 * Una frase arriba —todo bien, o qué no— y debajo cada máquina y lo que falla. Lo que va bien se
 * cuenta y se puede abrir: diez filas verdes para encontrar la roja era justo lo que esta pantalla
 * no debe obligar a hacer. Aquí vive también la cuota de las cuentas.
 *
 * El diagnóstico se puede copiar y no lleva prompts, salida del agente ni secretos: sólo versiones,
 * estados por salto y códigos de error, así que se puede pegar en cualquier chat.
 */
import type { JSX } from 'react';
import { useState } from 'react';
import { useHealth, useHosts, useMetrics } from '../api/queries.js';
import { clock } from '../ui/activity.js';
import { Empty, ErrorNote, Loading, relativeTime, useCopy } from '../ui/bits.jsx';
import { ACTION_ICON, Glyph, HEALTH_ICON, PROVIDER_ICON, NAV_ICON, type LucideIcon } from '../ui/icons.jsx';
import { checkName, HEALTH, USAGE_LOW_PERCENT, usageWindowName } from '../ui/labels.js';
import { TopBar } from '../ui/top-bar.jsx';

const icon = (status: string): LucideIcon => HEALTH_ICON[status] ?? HEALTH_ICON['unknown']!;

export function HealthScreen(): JSX.Element {
  const health = useHealth();
  // Aquí sí interesa el estado real de cada máquina, aunque cueste una conexión por cada una.
  const hosts = useHosts({ probe: true });
  const metrics = useMetrics(24);
  const [copied, copy] = useCopy(2500);
  const [all, setAll] = useState(false);

  const checks = Object.entries(health.data?.checks ?? {});
  const bad = checks.filter(([, check]) => check.status !== 'ok');
  const good = checks.length - bad.length;
  const fleet = hosts.data?.hosts ?? [];
  const silent = fleet.filter((host) => !host.reachable);
  const usage = metrics.data?.usage ?? [];
  const system = health.data?.system;
  const status = health.data?.status;
  const tone = status === 'ok' && !silent.length ? 'ok' : status === 'failed' ? 'danger' : status ? 'warn' : 'neutral';
  const headline = !status ? (health.isError ? 'El core no responde' : 'Comprobando…')
    : status === 'failed' ? 'Algo está caído'
      : silent.length ? `${silent.map((host) => host.host).join(' y ')} no ${silent.length === 1 ? 'responde' : 'responden'}`
        : status === 'ok' ? 'Todo en orden' : 'Algo va a medias';

  const copyDiagnostics = (): void => copy(JSON.stringify({
    at: new Date().toISOString(),
    core: health.data ? { version: health.data.version, status: health.data.status } : null,
    checks: health.data?.checks ?? {},
    hosts: fleet.map((host) => ({
      host: host.host, reachable: host.reachable, providers: host.providers, tmux: host.tmux, probedAt: host.probedAt, error: host.error ?? null,
    })),
  }, null, 2));

  return <>
    <TopBar title="Salud" actions={
      <button type="button" className="btn small ghost" onClick={copyDiagnostics} title="Sin prompts, sin salida del agente y sin credenciales: se puede pegar donde haga falta">
        <Glyph icon={copied ? ACTION_ICON.approve : ACTION_ICON.copy} size={15} />{copied ? 'Copiado' : 'Copiar diagnóstico'}
      </button>} />
    <div className="page narrow health">
      <section className={`health-head ${tone}`}>
        <Glyph icon={icon(tone === 'ok' ? 'ok' : tone === 'danger' ? 'failed' : tone === 'warn' ? 'degraded' : 'unknown')} size={34} />
        <div><h2>{headline}</h2>
          <p>{checks.length ? `${good} de ${checks.length} comprobaciones bien` : 'Preguntando al core'}{fleet.length ? `, ${fleet.length - silent.length} de ${fleet.length} máquinas responden` : ''}</p></div>
      </section>
      {window.location.protocol !== 'https:' ? (
        <p className="notice warn" role="status"><Glyph icon={ACTION_ICON.insecure} size={16} />
          <span>Esta página no viaja cifrada: las passkeys no funcionan y la entrada por contraseña queda abierta. Con certificado, se apaga.</span></p>
      ) : null}

      <ErrorNote error={health.error} onRetry={() => void health.refetch()} />
      {bad.length ? (
        <section className="block">
          <h2 className="band">Lo que falla</h2>
          <ul className="lines">{bad.map(([name, check]) => <CheckLine key={name} name={name} check={check} />)}</ul>
        </section>
      ) : null}

      <section className="block">
        <h2 className="band">Máquinas</h2>
        {hosts.isLoading ? <Loading rows={3} label="Sondeando las máquinas…" /> : null}
        <ErrorNote error={hosts.error} onRetry={() => void hosts.refetch()} />
        {!hosts.isLoading && !hosts.error && fleet.length === 0 ? <Empty tight title="No hay máquinas declaradas" hint="Se añaden en la configuración del core (JARVIS_HOSTS)." /> : null}
        <ul className="lines">
          {fleet.map((host) => {
            const state = !host.reachable ? 'failed' : host.stale ? 'stale' : 'ok';
            return (
              <li key={host.host} className={`line ${HEALTH[state]!.tone}`}>
                <Glyph icon={icon(state)} size={19} />
                <span className="line-text">
                  <strong>{host.host}{host.host === hosts.data?.bastionHost ? <span className="faint"> bastión</span> : null}</strong>
                  <small>{host.error ? host.error : `${host.providers.length ? host.providers.join(', ') : 'Sin agentes'}${host.tmux ? '' : '. Le falta tmux'}`}</small>
                </span>
                <span className="line-when">{!host.reachable ? 'No responde' : host.stale ? 'Sin refrescar' : 'Responde'}<small>{relativeTime(host.probedAt)}</small></span>
              </li>
            );
          })}
        </ul>
      </section>

      {/* La ventana más apretada de cada cuenta, que es la que va a molestar primero. */}
      {usage.length ? (
        <section className="block">
          <h2 className="band">Cuota que queda</h2>
          <ul className="quotas">
            {usage.map((account) => (
              <li key={`${account.provider}:${account.executionHost}`} className={`usage-row ${account.remainingPercent <= USAGE_LOW_PERCENT ? 'low' : ''}`}>
                <span className="truncate"><Glyph icon={PROVIDER_ICON[account.provider] ?? NAV_ICON.runs} size={14} /> {account.provider} en {account.executionHost}</span>
                <strong>{account.remainingPercent}%</strong>
                <span className="usage-bar" aria-hidden="true"><i style={{ width: `${account.remainingPercent}%` }} /></span>
                <small>{usageWindowName(account.label)}{account.stale ? ', dato antiguo' : ''}</small>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="block">
        {good > 0 ? <button type="button" className="btn small ghost" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Ocultar las que van bien' : `Ver las ${good} que van bien`}<Glyph icon={ACTION_ICON.scrollDown} size={15} className="chevron" /></button> : null}
        {health.isLoading ? <Loading rows={4} label="Sondeando el core…" /> : null}
        {all ? <ul className="lines">{checks.filter(([, check]) => check.status === 'ok').map(([name, check]) => <CheckLine key={name} name={name} check={check} />)}</ul> : null}
      </section>

      {system ? (
        <dl className="facts-list system">
          <dt>Core</dt><dd>{health.data?.version}, en pie desde hace {clock(system.uptimeSeconds * 1000)}</dd>
          <dt>Bastión</dt><dd>{system.bastionHost}, {system.hosts} {system.hosts === 1 ? 'máquina' : 'máquinas'}</dd>
          <dt>Versiones</dt><dd>SQLite {system.sqlite}, Node {system.node}</dd>
        </dl>
      ) : null}
    </div>
  </>;
}

function CheckLine({ name, check }: { name: string; check: { status: string; code?: string | null; message?: string | null; lastOkAt?: string | null } }): JSX.Element {
  const label = HEALTH[check.status] ?? HEALTH['unknown']!;
  const known = checkName(name);
  return (
    <li className={`line ${label.tone}`}>
      <Glyph icon={icon(check.status)} size={19} />
      <span className="line-text"><strong>{known.title}</strong>
        <small>{check.message ?? (check.code ? '' : <span className="mono">{known.id}</span>)}{check.code ? <span className="mono faint"> {check.code}</span> : null}</small></span>
      <span className="line-when">{label.name.charAt(0).toUpperCase() + label.name.slice(1)}{check.lastOkAt ? <small>bien {relativeTime(check.lastOkAt)}</small> : check.lastOkAt === null ? <small>desde que arrancó</small> : null}</span>
    </li>
  );
}
