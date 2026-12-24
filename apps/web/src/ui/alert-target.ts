/**
 * Adónde lleva el enlace de una alerta, o `null` si no es algo que se deba abrir.
 *
 * El enlace lo escribe quien manda la alerta, y por la API eso es cualquiera con la clave: sólo se
 * aceptan rutas de esta consola y direcciones http(s). Un `javascript:` pintado como enlace sería
 * código ajeno ejecutándose con la sesión de quien lo toca.
 */
export function alertTarget(link: string | null): { internal: string } | { external: string } | null {
  if (!link) return null;
  if (link.startsWith('/') && !link.startsWith('//')) return { internal: link };
  try {
    const url = new URL(link);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    if (url.origin === window.location.origin) return { internal: `${url.pathname}${url.search}${url.hash}` };
    return { external: url.href };
  } catch {
    return null;
  }
}
