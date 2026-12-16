import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MachineRoomScreen } from '../src/screens/machine-room.jsx';
import { clearRoomDrafts } from '../src/ui/room/shared-doc.js';
import { hasChanges, lineDiff } from '../src/ui/room/line-diff.js';

type Json = Record<string, unknown>;
const json = (value: unknown, status = 200): Response => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const settle = async (): Promise<void> => { await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); }); };
const base = { created_at: '2026-01-01T00:00:00Z', closed_at: null, rules: 'regla uno', rules_version: 1, rules_doc_version: 1, context: 'contexto uno', context_version: 1 };
const member = (id: string, name: string, extra: Json = {}): Json => ({ id, name, role: '', status: 'idle', seen_at: null, rules: '', revoked_at: null, ...extra });
let host: HTMLDivElement;
let root: Root;
let calls: Array<{ url: string; method: string; body: Json | null }>;

class FakeEventSource {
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
  static for(part: string): FakeEventSource { return FakeEventSource.instances.filter((s) => s.url.includes(part)).at(-1)!; }
}

/** Un servidor mínimo: cada ruta puede ser un valor o una función de la petición. */
function serve(routes: Record<string, (body: Json | null, method: string) => unknown>): void {
  calls = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(String(init.body)) as Json : null;
    calls.push({ url, method, body });
    // Prioridad: claves con parámetros de consulta, luego la ruta que termina así, y por último la que la contiene.
    const path = url.split('?')[0]!;
    const matching = Object.keys(routes).filter((k) => url.includes(k));
    const key = matching.find((k) => k.includes('=')) ?? matching.filter((k) => path.endsWith(k)).sort((a, b) => b.length - a.length)[0] ?? matching.sort((a, b) => b.length - a.length)[0];
    if (!key) return json({ rooms: [] });
    const result = routes[key]!(body, method);
    return result instanceof Response ? result : json(result);
  }));
}
const type = async (element: HTMLInputElement | HTMLTextAreaElement, value: string): Promise<void> => {
  const proto = element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  await act(async () => { Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(element, value); element.dispatchEvent(new Event('input', { bubbles: true })); });
};
const button = (label: string | RegExp): HTMLButtonElement => {
  const found = [...host.querySelectorAll('button')].find((b) => (typeof label === 'string' ? b.textContent?.trim() === label : label.test(b.textContent ?? '')));
  if (!found) throw new Error(`missing button: ${String(label)}`);
  return found;
};
const click = async (element: HTMLElement): Promise<void> => { await act(async () => { element.click(); }); };
const submit = async (element: Element): Promise<void> => { await act(async () => { element.closest('form')?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); }); };
const render = async (): Promise<void> => { await act(async () => { root.render(<MachineRoomScreen />); }); await settle(); await settle(); };

beforeEach(() => {
  window.history.replaceState({}, '', '/machine-room');
  window.localStorage.clear();
  clearRoomDrafts();
  FakeEventSource.instances = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  vi.stubGlobal('confirm', vi.fn(() => true));
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it('separa abiertas de cerradas, con contadores y paginación propios, y busca', async () => {
  const open = [{ ...base, id: 'old-open', name: 'Abierta antigua', activity: '2026-01-02T00:00:00Z', participants: 2, last_seq: 5, message_count: 5 }];
  const closed = Array.from({ length: 20 }, (_, i) => ({ ...base, id: `closed-${i}`, name: `Cerrada ${i}`, closed_at: '2026-02-01T00:00:00Z', activity: `2026-02-${String(20 - i).padStart(2, '0')}T00:00:00Z` }));
  serve({
    '/api/machine-room': (_b, _m) => ({ open, closed, open_total: 1, closed_total: 60, rooms: [...open, ...closed] }),
    'status=closed&limit=20&offset=20': () => ({ closed: Array.from({ length: 20 }, (_, i) => ({ ...base, id: `closed-more-${i}`, name: `Más ${i}`, closed_at: '2026-01-01T00:00:00Z' })), closed_total: 60 }),
  });
  await render();
  const groups = [...host.querySelectorAll('.machine-group')];
  expect(groups.map((g) => g.getAttribute('aria-label'))).toEqual(['Abiertas', 'Cerradas']);
  expect(groups[0]!.textContent).toContain('Abierta antigua');
  expect(groups[0]!.querySelector('.machine-counter')?.textContent).toBe('1');
  expect(groups[1]!.querySelector('.machine-counter')?.textContent).toBe('60 · 20 a la vista');
  expect(groups[1]!.querySelectorAll('.machine-room-card')).toHaveLength(20);
  await click(button('Ver más cerradas (40)'));
  await settle();
  expect(host.querySelectorAll('.machine-group-closed .machine-room-card')).toHaveLength(40);
  expect(host.querySelector('optgroup[label^="Abiertas"]')).toBeTruthy();
  await type(host.querySelector('#machine-search') as HTMLInputElement, 'vieja');
  await settle();
  expect(calls.some((c) => c.url.includes('q=vieja'))).toBe(true);
});

it('se actualiza en vivo con el flujo, sin consultar cada pocos segundos, y avisa cuando no hay flujo', async () => {
  let messages: Json[] = [{ seq: 1, sender: 'a', recipient: null, body: 'primero', created_at: '2026-01-01T00:00:00Z' }];
  serve({ '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a' }, members: [member('a', 'Ana')], messages }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a' }] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  await render();
  const stream = FakeEventSource.for('/room-a/stream');
  expect(host.querySelector('.machine-live')?.textContent).toContain('Reconectando');
  await act(async () => { stream.open(); });
  expect(host.querySelector('.machine-live')?.textContent).toContain('En vivo');
  const before = calls.filter((c) => c.url.endsWith('/room-a')).length;
  messages = [...messages, { seq: 2, sender: 'a', recipient: null, body: 'llegó en vivo', created_at: '2026-01-01T00:01:00Z' }];
  await act(async () => { stream.emit('sync'); await new Promise((resolve) => setTimeout(resolve, 80)); });
  await settle();
  expect(host.textContent).toContain('llegó en vivo');
  expect(calls.filter((c) => c.url.endsWith('/room-a')).length).toBe(before + 1);
  // Si el flujo se cae para siempre, se dice y se sigue sondeando.
  vi.useFakeTimers();
  await act(async () => { stream.readyState = 2; stream.onerror?.(); });
  expect(host.querySelector('.machine-live')?.textContent).toContain('Sin flujo en vivo');
});

it('responder hereda el alcance (no manda destinatario), ampliar es explícito y los importantes llevan motivo', async () => {
  const messages: Json[] = [{ seq: 7, sender: 'a', recipient: 'user', body: 'dirigido al operador', created_at: '2026-01-01T00:00:00Z' }, { seq: 8, sender: 'system', kind: 'system', recipient: null, body: 'Rol cambiado', created_at: '2026-01-01T00:01:00Z' }];
  serve({ '/messages': () => ({ ok: true, seq: 9 }), '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a' }, members: [member('a', 'Ana'), member('b', 'Ana')], messages }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a' }] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  await render();
  expect(host.querySelector('[data-room-seq="8"]')?.className).toContain('machine-system');
  expect(host.querySelector('[data-room-seq="8"]')?.textContent).toContain('Sala');
  await click(host.querySelector('[data-room-seq="7"] .machine-reply') as HTMLElement);
  expect(host.querySelector('.machine-replying')?.textContent).toContain('Respondiendo a Ana');
  expect(host.querySelector('.machine-replying input[type="checkbox"]')).toBeTruthy();
  const text = host.querySelector('textarea[aria-label="Mensaje"]') as HTMLTextAreaElement;
  await type(text, 'gracias, sigo');
  await submit(text);
  await settle();
  const sent = calls.find((c) => c.method === 'POST' && c.url.endsWith('/messages'))!;
  expect(sent.body).toMatchObject({ body: 'gracias, sigo', reply_to: 7 });
  expect(sent.body).not.toHaveProperty('recipient');
  expect(sent.body).not.toHaveProperty('audience');
  expect(typeof sent.body!['op_id']).toBe('string');
  // Importante: pide motivo y no envía sin él.
  await click(host.querySelector('.machine-composer input[type="checkbox"]') as HTMLElement);
  await type(text, 'urgente');
  await submit(text);
  expect(host.textContent).toContain('necesita un motivo');
  expect(calls.filter((c) => c.method === 'POST' && c.url.endsWith('/messages'))).toHaveLength(1);
  await type(host.querySelector('input[aria-label="Motivo de la importancia"]') as HTMLInputElement, 'Terminal esperando permiso');
  await submit(text);
  await settle();
  const important = calls.filter((c) => c.method === 'POST' && c.url.endsWith('/messages')).at(-1)!;
  expect(important.body).toMatchObject({ important: true, reason: 'Terminal esperando permiso' });
});

it('menciona por identidad (con la marca corta cuando dos comparten nombre) y filtra los importantes', async () => {
  serve({ '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a' }, members: [member('aaaa1111', 'Ana'), member('bbbb2222', 'Ana'), member('cccc3333', 'Luis')], messages: [
    { seq: 1, sender: 'user', recipient: null, body: 'hola @Luis y @Ana#bbbb', created_at: '2026-01-01T00:00:00Z' },
    { seq: 2, sender: 'cccc3333', recipient: null, body: 'urgente', important: 1, important_reason: 'Falta permiso', created_at: '2026-01-01T00:01:00Z' }] }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a' }] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  await render();
  const marks = [...host.querySelectorAll('mark.machine-mention')].map((m) => [m.textContent, m.getAttribute('data-member-id')]);
  expect(marks).toEqual([['@Luis', 'cccc3333'], ['@Ana#bbbb', 'bbbb2222']]);
  expect(host.querySelector('[data-room-seq="2"]')?.textContent).toContain('Importante: Falta permiso');
  await click(button('Solo importantes'));
  expect(host.querySelector('[data-room-seq="1"]')).toBeNull();
  expect(host.querySelector('[data-room-seq="2"]')).toBeTruthy();
});

it('edita el rol de un participante sin recrear el acceso y muestra qué revisión confirmó', async () => {
  serve({ '/role': () => ({ ok: true, version: 3 }), '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a' }, members: [member('a', 'Ana', { role: 'Revisor — Revisa', role_name: 'Revisor', role_responsibility: 'Revisa', role_limits: '', role_version: 2, role_ack_version: 1, receiver_provider: 'codex', receiver_version: '4.0', receiver_host: 'zeus', listening: 'stream', task: { id: 't1', title: 'Migrar', status: 'blocked', blocked_reason: 'falta acceso' } })], messages: [], role_revisions: [{ member_id: 'a', name: 'Ana', version: 2, confirmed: false, noticed_by: ['b'] }] }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a' }] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  await render();
  const card = host.querySelector('.machine-card')!;
  expect(card.textContent).toContain('Rol rev. 2: … pendiente de confirmar');
  expect(card.textContent).toContain('Escucha: en vivo · codex v4.0 · zeus');
  expect(card.textContent).toContain('Tarea: Migrar · bloqueada: falta acceso');
  await click(button('Editar rol'));
  await type(host.querySelector('.machine-role-form input') as HTMLInputElement, 'Implementador');
  await submit(host.querySelector('.machine-role-form input')!);
  await settle();
  const saved = calls.find((c) => c.method === 'PUT' && c.url.endsWith('/members/a/role'))!;
  expect(saved.body).toMatchObject({ name: 'Implementador', responsibility: 'Revisa', handoff: false });
});

it('un receptor caído se ve con su diagnóstico y el estado «trabajando» caducado no se muestra como activo', async () => {
  const stale = new Date(Date.now() - 10 * 60_000).toISOString();
  serve({ '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a' }, members: [member('a', 'Ana', { status: 'working', seen_at: stale, receiver_down: true })], messages: [] }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a' }] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  await render();
  expect(host.querySelector('.machine-card')?.textContent).toContain('Sin contacto');
  expect(host.querySelector('.machine-card')?.textContent).not.toContain('Trabajando');
  expect(host.querySelector('.machine-down')?.textContent).toContain('Receptor caído');
  await click(button('Diagnosticar'));
  expect(host.querySelector('.machine-diagnosis')?.textContent).toContain('doctor --profile');
});

it('el editor limpio se actualiza junto con su versión; con un borrador se conserva, se compara y no se guarda contra una versión nueva', async () => {
  let room = { ...base, id: 'room-a' };
  serve({ '/context': () => ({ ok: true }), '/docs/context/history': () => ({ versions: [] }), '/api/machine-room/room-a': () => ({ room, members: [], messages: [] }), '/api/machine-room': () => ({ rooms: [room] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await render();
  const area = (): HTMLTextAreaElement => host.querySelector('textarea[aria-label="Contexto temporal"]') as HTMLTextAreaElement;
  expect(area().value).toBe('contexto uno');
  // Limpio: cambia el servidor, cambia todo junto.
  room = { ...room, context: 'contexto dos', context_version: 2 };
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  await settle();
  expect(area().value).toBe('contexto dos');
  expect(host.querySelector('[data-section="context"]')?.textContent).toContain('v2');
  // Con borrador: se conserva el propio texto y se avisa del cambio ajeno.
  await type(area(), 'mi borrador');
  room = { ...room, context: 'contexto tres', context_version: 3 };
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  await settle();
  expect(area().value).toBe('mi borrador');
  expect(host.querySelector('.machine-doc-outdated')?.textContent).toContain('cambió a la versión 3');
  const guardar = (): HTMLButtonElement => button('Guardar contexto');
  expect(guardar().disabled).toBe(true);
  expect(button(/Conservar mi borrador/).disabled).toBe(true);
  await click(host.querySelector('[data-panel="context"] .machine-doc-outdated .btn') as HTMLElement); // Comparar cambios
  expect(host.querySelector('.machine-diff')?.textContent).toContain('contexto tres');
  expect(host.querySelector('.machine-diff')?.textContent).toContain('mi borrador');
  await click(button(/Conservar mi borrador sobre la v3/));
  expect(guardar().disabled).toBe(false);
  await click(guardar());
  await settle();
  expect(calls.find((c) => c.method === 'PUT' && c.url.endsWith('/context'))!.body).toEqual({ context: 'mi borrador', version: 3 });
});

it('las reglas piden alcance explícito: esta sala por defecto y, para todas las abiertas, avisan de las divergencias antes de guardar', async () => {
  serve({
    '/rules/scope': () => ({ affected: 3, rooms: [{ id: 'room-a', name: 'A', diverged: false }, { id: 'b', name: 'B', diverged: true }, { id: 'c', name: 'C', diverged: false }] }),
    '/rules': () => ({ ok: true, affected: ['room-a'] }),
    '/docs/rules/history': () => ({ versions: [] }),
    '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a' }, members: [], messages: [] }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a' }] }),
  });
  window.history.replaceState({}, '', '/machine-room/room-a');
  await render();
  const area = host.querySelector('textarea[aria-label="Reglas generales"]') as HTMLTextAreaElement;
  await type(area, 'regla nueva');
  await click(button('Guardar reglas'));
  await settle();
  expect(calls.find((c) => c.method === 'PUT' && c.url.endsWith('/rules'))!.body).toEqual({ rules: 'regla nueva', scope: 'room', update_template: false, expected_version: 1 });
  await type(area, 'regla global');
  await click(host.querySelectorAll<HTMLInputElement>('input[name="rules-scope"]')[1]!);
  await settle();
  expect(host.textContent).toContain('Todas las salas abiertas (3)');
  expect(host.textContent).toContain('1 sala(s) tienen reglas distintas');
  await click(host.querySelector('.machine-scope input[type="checkbox"]') as HTMLElement);
  await click(button('Guardar reglas'));
  await settle();
  expect(window.confirm).toHaveBeenLastCalledWith(expect.stringContaining('3 salas abiertas'));
  expect(calls.filter((c) => c.method === 'PUT' && c.url.endsWith('/rules')).at(-1)!.body).toMatchObject({ scope: 'all_open', update_template: true });
});

it('un enlace con ?message abre la ventana que contiene ese mensaje aunque esté fuera de los últimos 200', async () => {
  window.history.replaceState({}, '', '/machine-room/room-a?message=12');
  serve({ 'around=12': () => ({ room: { ...base, id: 'room-a' }, members: [], messages: [{ seq: 12, sender: 'user', recipient: null, body: 'el mensaje enlazado', created_at: '2026-01-01T00:00:00Z' }], has_older: true }), '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a' }, members: [], messages: [] }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a' }] }) });
  await render();
  expect(calls.some((c) => c.url.includes('?around=12'))).toBe(true);
  expect(host.textContent).toContain('el mensaje enlazado');
  expect(host.querySelector('[data-room-seq="12"]')?.className).toContain('machine-highlight');
  expect(host.textContent).toContain('Cargar mensajes anteriores');
});

it('una sala cerrada es de sólo consulta y las secciones móviles siguen montadas para no perder borradores', async () => {
  serve({ '/api/machine-room/room-a': () => ({ room: { ...base, id: 'room-a', closed_at: '2026-01-02T00:00:00Z' }, members: [member('a', 'Ana')], messages: [{ seq: 1, sender: 'a', recipient: null, body: 'histórico', created_at: '2026-01-01T00:00:00Z' }] }), '/api/machine-room': () => ({ rooms: [{ ...base, id: 'room-a', closed_at: '2026-01-02T00:00:00Z' }] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  await render();
  expect(host.querySelector('form.machine-composer')).toBeNull();
  expect(host.querySelector('.machine-reply')).toBeNull();
  expect(host.querySelector<HTMLTextAreaElement>('textarea[aria-label="Reglas generales"]')?.disabled).toBe(true);
  expect(host.querySelector('button[class*="machine-close"]')?.textContent).toBe('Eliminar sala');
  expect(() => button('Editar rol')).toThrow();
});

it('avisa en la barra de lo que cambió sin verlo y lo da por visto al abrirlo', async () => {
  let room = { ...base, id: 'room-a' };
  serve({ '/api/machine-room/room-a': () => ({ room, members: [], messages: [] }), '/api/machine-room': () => ({ rooms: [room] }) });
  window.history.replaceState({}, '', '/machine-room/room-a');
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await render();
  const context = (): HTMLButtonElement => host.querySelector('[data-section="context"]') as HTMLButtonElement;
  expect(context().classList.contains('changed')).toBe(false);
  room = { ...room, context: 'contexto dos', context_version: 2 };
  await act(async () => { await vi.advanceTimersByTimeAsync(3100); });
  await settle();
  expect(context().classList.contains('changed')).toBe(true);
  expect(host.querySelector('[data-section="rules"]')?.classList.contains('changed')).toBe(false);
  await click(context());
  expect(context().classList.contains('changed')).toBe(false);
  expect(host.querySelector<HTMLDialogElement>('dialog[data-panel="context"]')?.open).toBe(true);
});

it('la diferencia por líneas marca lo que cambia', () => {
  const lines = lineDiff('a\nb\nc', 'a\nB\nc\nd');
  expect(lines.filter((l) => l.kind !== 'same').map((l) => `${l.kind}:${l.text}`)).toEqual(['remove:b', 'add:B', 'add:d']);
  expect(hasChanges(lineDiff('x', 'x'))).toBe(false);
});
