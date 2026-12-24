/** Lo que comparten entrar con huella y registrarla: pasar bytes a texto y contar qué salió mal. */

export const b64uToBytes = (value: string): Uint8Array => {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(padded + '='.repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
};

export const bytesToB64u = (buffer: ArrayBuffer): string =>
  btoa(String.fromCharCode(...new Uint8Array(buffer)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export const passkeysAvailable = (): boolean => typeof window !== 'undefined' && Boolean(window.PublicKeyCredential);

/**
 * El navegador cuenta sus fallos en inglés y para programadores («The operation either timed out or
 * was not allowed. See: https://www.w3.org/…»). Aquí se dicen con lo que se puede hacer.
 */
const EXPLAINED: Record<string, string> = {
  NotAllowedError: 'No se completó: se canceló o se agotó el tiempo. Vuelve a intentarlo.',
  AbortError: 'No se completó: se canceló. Vuelve a intentarlo.',
  InvalidStateError: 'La huella de este dispositivo ya está registrada: entra con ella.',
  SecurityError: 'El navegador no deja usar la huella en esta dirección. Entra por la dirección segura de siempre, con https.',
  NotSupportedError: 'Este dispositivo no tiene una forma de identificarte que sirva aquí.',
};
export function explained(error: unknown): unknown {
  const name = (error as { name?: string } | null)?.name ?? '';
  return name in EXPLAINED ? { code: name, message: EXPLAINED[name] } : error;
}
