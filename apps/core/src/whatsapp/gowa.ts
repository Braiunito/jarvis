/**
 * El cliente del motor que mantiene abiertos los WhatsApp (GOWA, `go-whatsapp-web-multidevice`).
 *
 * No habla con él sino con su puerta (`gate.ts`), que sólo deja pasar lecturas. Aquí tampoco sale nada
 * que no esté en la ley (`law.ts`): ni hay un método para enviar ni se podría escribir uno que funcione.
 */
import { JarvisError } from '@jarvis/contracts';
import { lawful, lawfulBody } from './law.js';

export interface GowaDevice { id: string; state: string; jid?: string; phone_number?: string }
export interface GowaChat { jid: string; name: string; last_message_time?: string; archived?: boolean }
export interface GowaMessage {
  id: string;
  sender_jid: string;
  sender_display_name?: string;
  content?: string;
  timestamp: string;
  is_from_me: boolean;
  media_type?: string | null;
  filename?: string | null;
  file_length?: number | null;
  reactions?: Array<{ emoji?: string }>;
  context_metadata?: string;
}
export interface GowaPage<T> { data: T[] | null; pagination: { total: number } }

/** Lo máximo que da por página. */
export const GOWA_PAGE = 100;

export interface GowaOptions { baseUrl: string; fetch?: typeof fetch }

interface CallOptions {
  /** La cuenta sobre la que se pregunta. */
  device?: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  timeoutMs?: number;
}

export class Gowa {
  readonly #base: string;
  readonly #fetch: typeof fetch;

  constructor({ baseUrl, fetch: request = fetch }: GowaOptions) {
    this.#base = baseUrl.replace(/\/+$/, '');
    this.#fetch = request;
  }

  async devices(): Promise<GowaDevice[]> {
    return (await this.#call<GowaPage<GowaDevice>>('GET', '/devices')).data ?? [];
  }

  async addDevice(id: string): Promise<void> { await this.#call('POST', '/devices', { body: { device_id: id } }); }

  /** Desvincula del teléfono y borra la sesión y todo lo que tenía guardado. */
  async removeDevice(id: string): Promise<void> {
    await this.#call('DELETE', `/devices/${encodeURIComponent(id)}`, { timeoutMs: 40_000 });
  }

  async qr(id: string): Promise<{ path: string; seconds: number }> {
    const result = await this.#call<{ qr_link: string; qr_duration: number }>('GET', `/devices/${encodeURIComponent(id)}/login`, { timeoutMs: 25_000 });
    return { path: new URL(result.qr_link, this.#base).pathname, seconds: result.qr_duration };
  }

  async pairCode(id: string, phone: string): Promise<string> {
    return (await this.#call<{ pair_code: string }>('POST', `/devices/${encodeURIComponent(id)}/login/code`, { body: { phone }, timeoutMs: 25_000 })).pair_code;
  }

  /** Vuelve a abrir una cuenta que ya está vinculada y se quedó sin conexión. */
  async reconnect(id: string): Promise<void> { await this.#call('POST', `/devices/${encodeURIComponent(id)}/reconnect`, { timeoutMs: 25_000 }); }

  chats(device: string, query: { search?: string; archived?: boolean; limit: number; offset: number }): Promise<GowaPage<GowaChat>> {
    return this.#call('GET', '/chats', { device, query });
  }

  messages(device: string, jid: string, query: { limit: number; offset: number; media_only?: boolean; start_time?: string; end_time?: string }): Promise<GowaPage<GowaMessage> & { chat_info?: GowaChat }> {
    return this.#call('GET', `/chat/${encodeURIComponent(jid)}/messages`, { device, query });
  }

  /** Baja un fichero a su disco y dice dónde quedó. Si ya no está en WhatsApp, se lo pide al teléfono. */
  async download(device: string, jid: string, message: string): Promise<{ path: string; bytes: number }> {
    const file = await this.#call<{ file_path: string; file_size: number }>('GET', `/message/${encodeURIComponent(message)}/download`, { device, query: { phone: jid }, timeoutMs: 50_000 });
    return { path: `/${file.file_path.replace(/^\/+/, '')}`, bytes: file.file_size };
  }

  /** Un fichero de los suyos, tal cual. */
  file(path: string, { range, signal }: { range?: string; signal?: AbortSignal } = {}): Promise<Response> {
    return this.#request('GET', path, { headers: range ? { range } : {}, signal: signal ?? AbortSignal.timeout(20_000) });
  }

  async #request(method: string, url: string, { body, ...init }: { headers: Record<string, string>; signal: AbortSignal; body?: unknown }): Promise<Response> {
    const allowed = lawful(method, url);
    if (!allowed) throw new JarvisError('FORBIDDEN', 'Jarvis sólo lee WhatsApp: eso no está permitido.', { retryable: false });
    const json = lawfulBody(allowed.rule, body);
    try {
      return await this.#fetch(`${this.#base}${allowed.path}`, {
        method, redirect: 'error', signal: init.signal,
        headers: { ...init.headers, ...(json === null ? {} : { 'content-type': 'application/json' }) }, ...(json === null ? {} : { body: json }),
      });
    } catch (error) {
      const slow = (error as Error).name === 'TimeoutError';
      throw new JarvisError('UPSTREAM_UNAVAILABLE', slow ? 'WhatsApp tardó demasiado en contestar.' : 'El servicio de WhatsApp no contesta.', { retryable: true });
    }
  }

  async #call<T>(method: string, path: string, { device, query = {}, body, timeoutMs = 15_000 }: CallOptions = {}): Promise<T> {
    const search = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) if (value !== undefined) search.set(name, String(value));
    const response = await this.#request(method, `${path}${search.size ? `?${search}` : ''}`, {
      headers: device ? { 'x-device-id': device } : {}, body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const answer = await response.json().catch(() => null) as { code?: string; message?: string; results?: T } | null;
    if (response.ok && answer) return answer.results as T;
    throw problem(response.status, answer?.code ?? '', answer?.message ?? '');
  }
}

/** Sus errores, dichos para quien los lee. El texto original se queda en el registro del servicio. */
function problem(status: number, code: string, message: string): JarvisError {
  if (status === 401) return new JarvisError('UPSTREAM_UNAVAILABLE', 'El servicio de WhatsApp no acepta la clave de Jarvis.', { retryable: false });
  if (code === 'DEVICE_NOT_FOUND') return new JarvisError('CONFLICT', 'Esta cuenta no está vinculada. Vuelve a vincularla.', { retryable: false });
  if (code === 'DEVICE_NOT_READY' || /not (?:logged in|connected|login)/i.test(message)) return new JarvisError('CONFLICT', 'Esta cuenta no tiene conexión con WhatsApp ahora mismo.', { retryable: true });
  if (/failed to download|deadline|downloadable|exceeds|too large/i.test(message)) return new JarvisError('CONFLICT', 'No se pudo traer el fichero: puede que ya no esté en WhatsApp ni en el teléfono, o que pese demasiado.', { retryable: true });
  if (/not found/i.test(message)) return new JarvisError('NOT_FOUND', 'WhatsApp no encuentra eso.', { retryable: false });
  if (/phone/i.test(message) && status === 400) return new JarvisError('VALIDATION_FAILED', 'Ese número no vale. Escríbelo con el código del país, sin espacios ni signos.', { retryable: false });
  return new JarvisError('UPSTREAM_UNAVAILABLE', 'WhatsApp no pudo hacerlo. Prueba otra vez dentro de un momento.', { retryable: true });
}
