/** Lo común a las pruebas de la sala: un servidor mínimo, un flujo en vivo de mentira y manos. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { vi } from 'vitest';
import { MachineRoomScreen } from '../src/screens/machine-room.jsx';
import { clearRoomDrafts } from '../src/ui/room/shared-doc.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export type Json = Record<string, unknown>;
export interface Call { url: string; method: string; body: Json | null }

export const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
export const base = { id: 'room-a', created_at: '2026-01-01T00:00:00Z', closed_at: null as string | null, rules: 'regla uno', rules_version: 1, rules_doc_version: 1, context: 'contexto uno', context_version: 1 };
export const member = (id: string, name: string, extra: Json = {}): Json => ({ id, name, role: '', status: 'idle', seen_at: null, rules: '', revoked_at: null, ...extra });
export const message = (seq: number, sender: string, body: string, extra: Json = {}): Json => ({ seq, sender, recipient: null, body, created_at: '2026-01-01T12:00:00Z', ...extra });

export class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  listeners = new Map<string, Array<() => void>>();
  constructor(public url: string) { FakeEventSource.instances.push(this); }
  addEventListener(name: string, fn: () => void): void { this.listeners.set(name, [...(this.listeners.get(name) ?? []), fn]); }
  close(): void { this.readyState = 2; }
  open(): void { this.readyState = 1; this.onopen?.(); }
  emit(name: string): void { for (const fn of this.listeners.get(name) ?? []) fn(); }
  static for(part: string): FakeEventSource { return FakeEventSource.instances.filter((source) => source.url.includes(part)).at(-1)!; }
}

export const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };

export class RoomPage {
  host = document.createElement('div');
  root: Root;
  calls: Call[] = [];

  constructor() {
    window.history.replaceState({}, '', '/machine-room');
    window.localStorage.clear();
    clearRoomDrafts();
    FakeEventSource.instances = [];
    vi.stubGlobal('EventSource', FakeEventSource);
    document.body.append(this.host);
    this.root = createRoot(this.host);
  }

  /** Cada ruta es una función de la petición. Gana la que lleva consulta y, si no, la más larga. */
  serve(routes: Record<string, (body: Json | null, method: string, url: string) => unknown>): void {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const body = init?.body ? JSON.parse(String(init.body)) as Json : null;
      this.calls.push({ url, method, body });
      const path = url.split('?')[0]!;
      const longest = (keys: string[]): string | undefined => keys.sort((a, b) => b.length - a.length)[0];
      const matching = Object.keys(routes).filter((key) => url.includes(key));
      const key = matching.find((one) => one.includes('=')) ?? longest(matching.filter((one) => path.endsWith(one))) ?? longest(matching);
      if (!key) return json({ rooms: [] });
      const result = await routes[key]!(body, method, url);
      return result instanceof Response ? result : json(result);
    }));
  }

  /** Una sala con lo que se le diga y la lista que la contiene. */
  serveRoom(detail: () => Json, extra: Parameters<RoomPage['serve']>[0] = {}): void {
    this.serve({ '/api/machine-room/room-a': () => ({ room: base, members: [], messages: [], ...detail() }), '/api/machine-room': () => ({ rooms: [detail()['room'] ?? base] }), ...extra });
  }

  async open(path = '/machine-room/room-a'): Promise<void> {
    window.history.replaceState({}, '', path);
    const client = new QueryClient();
    // Sin dictado: la caja de escribir lo pregunta, y aquí sólo se cuentan las peticiones de la sala.
    client.setQueryData(['dictation'], { available: false });
    await act(async () => { this.root.render(<QueryClientProvider client={client}><MachineRoomScreen /></QueryClientProvider>); });
    await settle(); await settle();
  }

  async reopen(): Promise<void> {
    await act(async () => { this.root.unmount(); });
    this.root = createRoot(this.host);
    await this.open(window.location.pathname);
  }

  close(): void { act(() => this.root.unmount()); this.host.remove(); document.querySelectorAll('.ask-host').forEach((one) => one.remove()); vi.unstubAllGlobals(); vi.useRealTimers(); window.history.replaceState({}, '', '/'); }

  get text(): string { return this.host.textContent ?? ''; }
  $<T extends HTMLElement = HTMLElement>(selector: string): T {
    const found = document.body.querySelector<T>(selector);
    if (!found) throw new Error(`no está: ${selector}`);
    return found;
  }
  all<T extends HTMLElement = HTMLElement>(selector: string): T[] { return [...document.body.querySelectorAll<T>(selector)]; }
  has(selector: string): boolean { return document.body.querySelector(selector) !== null; }
  /** Un botón o enlace, por lo que se lee de él. También los de las preguntas, que van aparte del árbol. */
  button(label: string | RegExp): HTMLButtonElement {
    const reads = (element: HTMLElement): string => element.getAttribute('aria-label') ?? element.textContent?.trim() ?? '';
    const found = this.all<HTMLButtonElement>('button, a').filter((one) => (typeof label === 'string' ? reads(one) === label : label.test(reads(one)))).at(-1);
    if (!found) throw new Error(`no hay ningún botón «${String(label)}»`);
    return found;
  }
  async click(target: string | RegExp | HTMLElement): Promise<void> {
    const element = target instanceof HTMLElement ? target : this.button(target);
    await act(async () => { element.click(); });
    await settle();
  }
  async type(selector: string, value: string): Promise<void> {
    const element = this.$<HTMLInputElement | HTMLTextAreaElement>(selector);
    const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  async submit(selector: string): Promise<void> {
    await act(async () => { this.$(selector).closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await settle();
  }
  sent(method: string, ending: string): Call[] { return this.calls.filter((call) => call.method === method && call.url.endsWith(ending)); }
}
