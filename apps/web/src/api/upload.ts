/**
 * Subir un fichero sabiendo por dónde va.
 *
 * `fetch` no cuenta cuánto lleva subido y desde el teléfono, con datos, una captura tarda: sin
 * progreso parece que no pasa nada. Es lo único para lo que se usa `XMLHttpRequest`; los errores
 * salen iguales que los del cliente HTTP.
 */
import type { Attachment } from '@jarvis/contracts';
import { ApiError, UnauthenticatedError, type ApiErrorBody } from './client.js';

const failure = (status: number, text: string): Error => {
  if (status === 401) return new UnauthenticatedError('authentication required');
  try {
    const body = JSON.parse(text) as Partial<ApiErrorBody>;
    if (body.error && typeof body.error === 'object') return new ApiError(status, body.error);
  } catch { /* Un proxy que contesta HTML: se dice con el código. */ }
  return new ApiError(status, {
    code: status === 0 ? 'NETWORK' : 'INTERNAL',
    message: status === 0 ? 'Se cortó la conexión mientras se subía.' : status === 413 ? 'El fichero es demasiado grande.' : `No se pudo subir (${status}).`,
    retryable: true,
    requestId: 'unknown',
  });
};

export function uploadAttachment(workspaceId: string, file: File, onProgress?: (fraction: number) => void, signal?: AbortSignal): Promise<{ attachment: Attachment }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    /*
     * El cuerpo va siempre como octetos, y el tipo real en la URL. El `Content-Type` decide cómo se
     * parsea por el camino, y aquí no lo tiene que parsear nadie: un `.json` como `application/json`
     * llegaría parseado y vuelto a escribir, que no es el fichero que se eligió.
     */
    request.open('POST', `/api/attachments?workspaceId=${encodeURIComponent(workspaceId)}&name=${encodeURIComponent(file.name)}&type=${encodeURIComponent(file.type || 'application/octet-stream')}`);
    request.setRequestHeader('content-type', 'application/octet-stream');
    request.upload.onprogress = (event) => { if (event.lengthComputable) onProgress?.(event.loaded / event.total); };
    request.onload = () => {
      if (request.status < 200 || request.status >= 300) { reject(failure(request.status, request.responseText)); return; }
      try { resolve(JSON.parse(request.responseText) as { attachment: Attachment }); } catch { reject(failure(request.status, '')); }
    };
    request.onerror = () => reject(failure(0, ''));
    request.onabort = () => reject(new DOMException('cancelled', 'AbortError'));
    signal?.addEventListener('abort', () => request.abort(), { once: true });
    request.send(file);
  });
}
