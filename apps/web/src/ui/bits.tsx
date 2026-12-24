/**
 * Piezas compartidas de la interfaz.
 *
 * Cada estado se dice con palabra y forma, no sólo con color: quien no distingue el verde del
 * rojo tiene que poder operar esto igual.
 *
 * Los tres estados que más se repiten —vacío, cargando, error— viven aquí y tienen una regla cada
 * uno: un vacío dice qué hacer, un esqueleto tiene la forma de lo que viene, y un error ofrece la
 * siguiente acción. Un callejón sin salida no es un estado, es un fallo de diseño.
 */
import type { JSX, ReactNode } from 'react';
import { useState } from 'react';
import type { HostFreshness, RunStatus } from '@jarvis/contracts';
import { navigate } from '../router.js';
import { announce } from './announce.jsx';
import { RUN_STATUS } from './labels.js';
import { ACTION_ICON, Glyph, NAV_ICON, RUN_STATUS_ICON } from './icons.jsx';

/**
 * Copia texto al portapapeles y dice si lo consiguió.
 *
 * `navigator.clipboard` sólo existe en un contexto seguro: por HTTP sin cifrar —que es justo el
 * modo en que se entra cuando algo va mal— no está, y el botón fallaba sin decir nada. Entonces
 * se copia a la antigua, con un `textarea` fuera de la vista; es lo que hacen los navegadores con
 * Ctrl+C y sigue funcionando en todos.
 */
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Sin permiso o sin foco: se prueba el otro camino antes de rendirse.
    }
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

/** `[copiado, copiar]`: el «copiado» dura lo justo para verlo y vuelve solo. */
export function useCopy(ms = 2000): [boolean, (text: string) => void] {
  const [copied, setCopied] = useState(false);
  const copy = (text: string): void => {
    void copyText(text).then((ok) => {
      announce(ok ? 'Copiado' : 'No se pudo copiar');
      if (!ok) return;
      setCopied(true);
      window.setTimeout(() => setCopied(false), ms);
    });
  };
  return [copied, copy];
}

/**
 * El botoncito de copiar de una respuesta.
 *
 * Sólo icono, porque va en la esquina de cada respuesta y diez palabras «Copiar» en un hilo son
 * ruido; el nombre está en `aria-label` y en el `title`. Copia el Markdown tal cual: pegado en otro
 * sitio se vuelve a formatear, y pegado en un editor de texto se lee igual.
 */
export function CopyButton({ text, label = 'Copiar la respuesta', className = '' }: {
  text: string;
  label?: string;
  className?: string;
}): JSX.Element {
  const [copied, copy] = useCopy();
  return (
    <button type="button" className={`copy-btn ${copied ? 'copied' : ''} ${className}`}
      onClick={() => copy(text)} title={copied ? 'Copiado' : label} aria-label={label}>
      <Glyph icon={copied ? ACTION_ICON.approve : ACTION_ICON.copy} size={13} />
    </button>
  );
}

export function RunStatusBadge({ status, steered = false }: { status: RunStatus; steered?: boolean }): JSX.Element {
  // Un mensaje entregado dentro de otro turno no se canceló: eso es sólo cómo se guarda.
  if (steered) {
    return <span className="badge ok" title="Entró en el turno que estaba en marcha"><Glyph icon={RUN_STATUS_ICON.completed} />Entregado</span>;
  }
  const label = RUN_STATUS[status];
  // El icono es la mitad del mensaje: sin él, «trabajando» y «falló» sólo se diferencian por el
  // color, y eso deja fuera a quien no lo distingue.
  return (
    <span className={`badge ${label.tone}`} title={label.help}>
      <Glyph icon={RUN_STATUS_ICON[status]} className={status === 'running' ? 'spin' : undefined} />
      {label.name}
    </span>
  );
}

/** Lo que se enseña no es de ahora: de qué máquinas falta noticia y dónde mirar por qué. */
export function StaleNote({ freshness, stale }: { freshness?: HostFreshness[]; stale?: boolean }): JSX.Element | null {
  const failed = (freshness ?? []).filter((host) => host.status === 'failed' || host.status === 'stale');
  if (!stale && failed.length === 0) return null;
  const names = failed.map((host) => host.host).join(', ');
  return (
    <p className="stale-note" role="status" title={failed.map((host) => `${host.host}: ${host.error ?? 'sin sincronizar'}`).join('\n') || undefined}>
      <Glyph icon={ACTION_ICON.timer} size={16} />
      <span>{failed.length ? `Sin noticias recientes de ${names}. ` : 'Estos datos son los últimos que se conocen. '}
        <Link to="/health">Ver qué falla</Link></span>
    </p>
  );
}

/** Errores de conexión: los que se diagnostican en Salud y no reintentando a ciegas. */
const CONNECTIVITY = ['HOST_UNREACHABLE', 'TMUX_MISSING', 'PROVIDER_MISSING', 'INDEX_UNAVAILABLE', 'SSH_FAILED'];

/**
 * Un error con salida.
 *
 * Decir «falló» y quedarse ahí deja a la persona con el ratón en el aire. Aquí siempre hay al
 * menos un camino: reintentar cuando el servidor dice que se puede, mirar Salud cuando el fallo
 * es de conexión, y copiar el diagnóstico —código, mensaje, petición y hora— para pedir ayuda sin
 * transcribir nada a mano. Lo que se copia no lleva prompts ni salida del agente.
 */
export function ErrorNote({ error, action, onRetry }: {
  error: unknown;
  action?: ReactNode;
  onRetry?: () => void;
}): JSX.Element | null {
  const [copied, copyReport] = useCopy(2500);
  if (!error) return null;
  const typed = error as { code?: string; message?: string; requestId?: string; retryable?: boolean };
  const code = typed.code ?? 'ERROR';
  const connectivity = CONNECTIVITY.includes(code);

  const copy = (): void => {
    const report = JSON.stringify({
      at: new Date().toISOString(),
      code,
      message: typed.message ?? String(error),
      requestId: typed.requestId ?? null,
      where: window.location.pathname,
    }, null, 2);
    copyReport(report);
  };

  const label = copied ? 'Copiado' : 'Copiar diagnóstico';
  return (
    <div className="error-note" role="alert">
      <p className="error-what"><Glyph icon={ACTION_ICON.error} size={16} /><strong>{typed.message ?? String(error)}</strong></p>
      <div className="row">
        {onRetry && typed.retryable !== false ? (
          <button type="button" className="btn small" onClick={onRetry}><Glyph icon={ACTION_ICON.retry} size={15} />Reintentar</button>
        ) : null}
        {connectivity ? <Link to="/health" className="btn small"><Glyph icon={NAV_ICON.health} size={15} />Ver qué salto falla</Link> : null}
        {action}
        <button type="button" className="btn small ghost" onClick={copy}><Glyph icon={copied ? ACTION_ICON.approve : ACTION_ICON.copy} size={15} />{label}</button>
        {/* El código es para citarlo al pedir ayuda, no para leerlo: va al final y en pequeño. */}
        <span className="tiny faint error-code" title={typed.requestId ? `Petición ${typed.requestId}` : undefined}>{code}</span>
      </div>
    </div>
  );
}

/**
 * Un vacío que dice qué hacer.
 *
 * «No hay nada» es la mitad de la información; la otra mitad es si eso es normal, y qué hace
 * falta para que deje de estarlo. Por eso `hint` no es opcional en la práctica y hay sitio para
 * la acción que lo resuelve.
 */
export function Empty({ title, hint, action, icon, tight }: {
  title: string;
  hint?: string;
  action?: ReactNode;
  icon?: typeof ACTION_ICON.empty;
  tight?: boolean;
}): JSX.Element {
  return (
    <div className={`empty ${tight ? 'tight' : ''}`}>
      <Glyph icon={icon ?? ACTION_ICON.empty} size={tight ? 20 : 28} className="empty-glyph" />
      <p className="empty-title">{title}</p>
      {hint ? <p className="empty-hint">{hint}</p> : null}
      {action ? <div className="empty-action">{action}</div> : null}
    </div>
  );
}

export type SkeletonShape = 'list' | 'table' | 'stats' | 'timeline' | 'text';

/**
 * La espera, con la forma de lo que viene.
 *
 * Se anuncia una vez —«cargando»— y no en cada fila: un lector de pantalla que repite lo mismo
 * cinco veces es ruido, no información.
 */
export function Loading({ rows = 3, shape = 'list', label = 'Cargando…' }: {
  rows?: number;
  shape?: SkeletonShape;
  label?: string;
}): JSX.Element {
  const items = Array.from({ length: rows }, (_, index) => index);

  if (shape === 'stats') {
    return (
      <div className="sk-stats" aria-busy="true" aria-live="polite">
        <span className="visually-hidden">{label}</span>
        {items.map((index) => (
          <div key={index} className="sk-stat">
            <div className="skeleton value" />
            <div className="skeleton line" style={{ width: '70%' }} />
          </div>
        ))}
      </div>
    );
  }

  if (shape === 'timeline') {
    return (
      <div className="sk-timeline" aria-busy="true" aria-live="polite">
        <span className="visually-hidden">{label}</span>
        {items.map((index) => (
          <div key={index} className="sk-event">
            <div className="time skeleton line" style={{ width: 52, marginTop: 14 }} />
            <div className="skeleton dot" />
            <div className="body">
              <div className="skeleton line" style={{ width: '38%' }} />
              <div className="skeleton line" style={{ width: `${70 - index * 7}%` }} />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (shape === 'text') {
    return (
      <div className="sk-rows" aria-busy="true" aria-live="polite">
        <span className="visually-hidden">{label}</span>
        {items.map((index) => (
          <div key={index} className="skeleton line" style={{ width: `${94 - index * 11}%` }} />
        ))}
      </div>
    );
  }

  // `list` y `table` comparten forma: marca a la izquierda, dos líneas y un dato a la derecha.
  return (
    <div className="sk-rows" aria-busy="true" aria-live="polite">
      <span className="visually-hidden">{label}</span>
      {items.map((index) => (
        <div key={index} className="sk-row">
          <div className="skeleton mark" />
          <div className="grow">
            <div className="skeleton line" style={{ width: `${58 - index * 6}%` }} />
            <div className="skeleton line" style={{ width: `${38 - index * 4}%` }} />
          </div>
          {shape === 'table' ? <div className="tail"><div className="skeleton line" style={{ width: '100%' }} /></div> : null}
        </div>
      ))}
    </div>
  );
}

export function Link({ to, children, ...rest }: { to: string; children: ReactNode } & Record<string, unknown>): JSX.Element {
  return (
    <a
      href={to}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        navigate(to);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

export const relativeTime = (iso: string | null): string => {
  if (!iso) return 'nunca';
  const seconds = Math.round((Date.now() - Date.parse(iso)) / 1000);
  if (Number.isNaN(seconds)) return 'desconocido';
  if (seconds < 60) return seconds < 10 ? 'ahora mismo' : `hace ${seconds} s`;
  if (seconds < 3600) return `hace ${Math.round(seconds / 60)} min`;
  if (seconds < 86_400) return `hace ${Math.round(seconds / 3600)} h`;
  return `hace ${Math.round(seconds / 86_400)} d`;
};
