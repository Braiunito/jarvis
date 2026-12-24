/**
 * El escudo: el estado de todo y la única puerta a Salud.
 *
 * Con todo en orden es un escudo en gris, que no pide que lo mires. Cuando algo falla cambian la
 * forma, el color y la palabra, y la palabra dice lo más grave: entrar sin autenticación pesa más
 * que un host caído, y un fallo más que ir por HTTP. Lo demás va en el nombre accesible y en el
 * `title`, para no hacer un rótulo de tres líneas.
 *
 * Sin autenticación es más grave que sin cifrar: sin cifrar, alguien que ya está en la red puede
 * leer lo que pasa; sin autenticación, cualquiera que llegue **es** tú.
 */
import { createContext, useContext, type JSX } from 'react';
import { useHealth } from '../api/queries.js';
import { useRoute } from '../router.js';
import { Link } from './bits.jsx';
import { Glyph, SHIELD_ICON } from './icons.jsx';

export interface Me {
  authenticated: boolean;
  user: { username: string; displayName: string };
  insecureLogin?: boolean;
  /**
   * El modo de pruebas: no se pidió nada para entrar.
   *
   * Se enseña **mientras se trabaja** y no sólo al entrar, porque con este modo nadie pasa por el
   * login. Lo peligroso de este modo no es tenerlo, es olvidarlo puesto.
   */
  testNoAuth?: boolean;
}

export const MeContext = createContext<Me | null>(null);

export function HealthShield({ label = false }: { label?: boolean }): JSX.Element {
  const me = useContext(MeContext);
  const route = useRoute();
  const health = useHealth();
  const status = health.data?.status ?? null;
  const unreachable = !health.data && health.isError;

  const problems: string[] = [];
  if (me?.testNoAuth) problems.push('Modo de pruebas: no se pide autenticación. Cualquiera que llegue a esta red entra como tú, y detrás está la clave de la flota.');
  if (unreachable) problems.push('El core no responde a la comprobación de salud.');
  if (status === 'failed') problems.push('Alguna comprobación ha fallado.');
  if (me?.insecureLogin) problems.push('La entrada por contraseña sobre HTTP sigue abierta: todo viaja en claro.');
  if (status === 'degraded') problems.push('Alguna comprobación va con problemas.');

  const [tone, icon, word] = me?.testNoAuth
    ? ['danger', SHIELD_ICON.insecure, 'Sin autenticación'] as const
    : unreachable
      ? ['danger', SHIELD_ICON.danger, 'Sin respuesta'] as const
      : status === 'failed'
        ? ['danger', SHIELD_ICON.danger, 'Con fallos'] as const
        : me?.insecureLogin
          ? ['warn', SHIELD_ICON.insecure, 'HTTP sin cifrar'] as const
          : status === 'degraded'
            ? ['warn', SHIELD_ICON.warn, 'Con avisos'] as const
            : status === 'ok'
              ? ['ok', SHIELD_ICON.ok, 'Salud'] as const
              : ['neutral', SHIELD_ICON.neutral, 'Salud'] as const;

  const summary = problems.length > 0 ? problems.join(' ') : status === 'ok' ? 'Todo en orden.' : 'Comprobando…';

  return (
    <Link to="/health" className={`health-shield ${label ? 'rail-item' : 'icon-btn'} ${tone}`}
      aria-current={route.path.startsWith('/health') ? 'page' : undefined}
      aria-label={word === 'Salud' ? `Salud: ${summary}` : `Salud: ${word}. ${summary}`}
      title={summary}>
      <Glyph icon={icon} size={20} />
      {label ? <span>{word === 'Salud' ? 'Salud' : word}</span> : null}
    </Link>
  );
}
