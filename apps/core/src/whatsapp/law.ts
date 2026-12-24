/**
 * LA LEY: por aquí no se envía nada a nadie (ADR-0011).
 *
 * Jarvis lee WhatsApp y, de vez en cuando, baja un fichero. El motor de debajo sabe enviar mensajes,
 * reaccionar, borrar, llamar, tocar grupos y cambiar el perfil; nada de eso está en esta lista, y lo que
 * no está en la lista no pasa. La aplica la puerta (`gate.ts`), que es lo único que llega al motor y
 * lo único que tiene su clave, y también el cliente del core antes de salir.
 *
 * Añadir una línea aquí es cambiar un acuerdo con el dueño de la cuenta, no un detalle técnico: sólo con
 * su permiso dicho para eso. Hay una prueba que falla si la lista cambia.
 */
const ACCOUNT = 'wa[a-z0-9]{16}';
const CHAT = '[\\w.:-]{1,80}@(?:s\\.whatsapp\\.net|lid|g\\.us|newsletter)';

export interface Allowed {
  method: 'GET' | 'POST' | 'DELETE';
  path: RegExp;
  /** Lo único que se deja pasar en la consulta y en el cuerpo. */
  query?: readonly string[];
  body?: readonly string[];
}

const rule = (method: Allowed['method'], path: string, extra: Pick<Allowed, 'query' | 'body'> = {}): Allowed => ({ method, path: new RegExp(`^${path}$`), ...extra });

export const LAW: readonly Allowed[] = [
  // Vincular, reconectar y desvincular la propia cuenta.
  rule('GET', '/devices'),
  rule('POST', '/devices', { body: ['device_id'] }),
  rule('DELETE', `/devices/${ACCOUNT}`),
  rule('GET', `/devices/${ACCOUNT}/login`),
  rule('POST', `/devices/${ACCOUNT}/login/code`, { body: ['phone'] }),
  rule('POST', `/devices/${ACCOUNT}/reconnect`),
  // Leer lo que ya llegó.
  rule('GET', '/chats', { query: ['search', 'archived', 'limit', 'offset'] }),
  rule('GET', `/chat/${CHAT}/messages`, { query: ['limit', 'offset', 'media_only', 'start_time', 'end_time'] }),
  // Bajar un fichero que alguien pidió.
  rule('GET', '/message/[\\w.:-]{1,128}/download', { query: ['phone'] }),
  rule('GET', '/statics/(?:qrcode|media(?:/[\\w@:-][\\w.@:-]*){0,3})/[\\w-][\\w.@:-]*'),
];

/** La petición tal como puede salir, rehecha sólo con lo permitido; `null` si está prohibida. */
export function lawful(method: string, url: string): { path: string; rule: Allowed } | null {
  let path: string;
  let search: URLSearchParams;
  try {
    const at = url.indexOf('?');
    path = decodeURIComponent(at < 0 ? url : url.slice(0, at));
    search = new URLSearchParams(at < 0 ? '' : url.slice(at + 1));
  } catch { return null; }
  // Un camino que aún trae `%` o `..` después de leerlo quiere parecer otro.
  if (/%|\.\.|\/\/|\\/.test(path)) return null;
  const allowed = LAW.find((candidate) => candidate.method === method && candidate.path.test(path));
  if (!allowed) return null;
  const query = new URLSearchParams();
  for (const name of allowed.query ?? []) { const value = search.get(name); if (value !== null) query.set(name, value); }
  return { path: `${encodeURI(path)}${query.size ? `?${query}` : ''}`, rule: allowed };
}

/** El cuerpo, con los campos permitidos y nada más: el motor aceptaría ahí avisos a otra parte o un proxy. */
export function lawfulBody(rule: Allowed, body: unknown): string | null {
  if (!rule.body) return null;
  const given = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  return JSON.stringify(Object.fromEntries(rule.body.flatMap((name) => (typeof given[name] === 'string' ? [[name, given[name]]] : []))));
}
