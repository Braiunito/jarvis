import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { hasChanges, lineDiff } from '../src/ui/room/line-diff.js';
import { FAST_MS } from '../src/ui/room/use-room-live.js';
import { base, FakeEventSource, member, message, RoomPage, settle, type Json } from './room-harness.jsx';

let page: RoomPage;
beforeEach(() => { page = new RoomPage(); });
afterEach(() => page.close());
const emit = async (stream: FakeEventSource, name = 'sync'): Promise<void> => { await act(async () => { stream.emit(name); await new Promise((resolve) => setTimeout(resolve, 80)); }); await settle(); };
const poll = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(FAST_MS + 100); }); await settle(); };
const reads = (): number => page.calls.filter((call) => call.method === 'GET' && call.url.endsWith('/room-a')).length;

it('separa abiertas de cerradas, con contadores y paginación propios, y busca', async () => {
  const open = [{ ...base, id: 'old-open', name: 'Abierta antigua', activity: '2026-01-02T00:00:00Z', participants: 2, last_seq: 5, message_count: 5 }];
  const closed = Array.from({ length: 20 }, (_, i) => ({ ...base, id: `closed-${i}`, name: `Cerrada ${i}`, closed_at: '2026-02-01T00:00:00Z' }));
  page.serve({
    '/api/machine-room': () => ({ open, closed, open_total: 1, closed_total: 60, rooms: [...open, ...closed] }),
    'status=closed&limit=20&offset=20': () => ({ closed: Array.from({ length: 20 }, (_, i) => ({ ...base, id: `more-${i}`, name: `Más ${i}`, closed_at: '2026-01-01T00:00:00Z' })), closed_total: 60 }),
  });
  await page.open('/machine-room');
  const groups = page.all('.room-group');
  expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['Abiertas', 'Cerradas']);
  expect(groups.map((group) => group.querySelector('h2 .num')?.textContent)).toEqual(['1', '60']);
  expect(groups[0]!.textContent).toContain('Abierta antigua');
  expect(groups[1]!.querySelectorAll('.room-row')).toHaveLength(20);
  await page.click('Ver más (40)');
  expect(page.all('.room-group')[1]!.querySelectorAll('.room-row')).toHaveLength(40);
  await page.type('input[aria-label="Buscar salas"]', 'vieja');
  await settle();
  expect(page.calls.some((call) => call.url.includes('q=vieja'))).toBe(true);
});

it('se actualiza en vivo con el flujo, con una sola lectura por aviso, y dice cuándo no lo hay', async () => {
  let messages: Json[] = [message(1, 'a', 'primero')];
  page.serveRoom(() => ({ members: [member('a', 'Ana')], messages }));
  await page.open();
  const stream = FakeEventSource.for('/room-a/stream');
  expect(page.$('.room-live').textContent).toContain('Reconectando');
  await act(async () => { stream.open(); });
  expect(page.$('.room-live').textContent).toBe('En vivo');
  const before = reads();
  messages = [...messages, message(2, 'a', 'llegó en vivo')];
  await emit(stream);
  expect(page.text).toContain('llegó en vivo');
  expect(reads()).toBe(before + 1);
  // Cerrado del todo se sondea, y al rato se prueba a abrir otro.
  vi.useFakeTimers();
  await act(async () => { stream.readyState = 2; stream.onerror?.(); });
  expect(page.$('.room-live').textContent).toContain('Sin flujo en vivo');
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  const second = FakeEventSource.for('/room-a/stream');
  expect(second).not.toBe(stream);
  await act(async () => { second.open(); });
  expect(page.$('.room-live').textContent).toBe('En vivo');
});

it('un aviso que llega a media lectura no se pierde', async () => {
  let messages: Json[] = [message(1, 'a', 'primero')];
  let release: (() => void) | null = null;
  let slow = false;
  page.serveRoom(() => ({}), { '/api/machine-room/room-a': async () => {
    const answer = { room: base, members: [member('a', 'Ana')], messages };
    if (slow) { slow = false; await new Promise<void>((resolve) => { release = resolve; }); }
    return answer;
  } });
  await page.open();
  const stream = FakeEventSource.for('/room-a/stream');
  await act(async () => { stream.open(); });
  // La primera relectura sale antes que el mensaje nuevo y tarda; el aviso del mensaje llega mientras.
  slow = true;
  await emit(stream);
  messages = [...messages, message(2, 'a', 'entre medias')];
  await emit(stream);
  expect(page.text).not.toContain('entre medias');
  await act(async () => { release!(); });
  await settle(); await settle();
  expect(page.text).toContain('entre medias');
});

it('responder hereda el alcance, ampliar es explícito y los importantes llevan motivo', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana'), member('b', 'Ana')], messages: [message(7, 'a', 'dirigido al operador', { recipient: 'user' }), message(8, 'system', 'Rol cambiado', { kind: 'system' })] }), { '/messages': () => ({ ok: true, seq: 9 }) });
  await page.open();
  expect(page.$('[data-room-seq="7"] .room-to').textContent).toBe('Sólo para ti');
  expect(page.$('[data-room-seq="8"]').classList.contains('system')).toBe(true);
  await page.click(page.$('[data-room-seq="7"] .room-reply'));
  expect(page.$('.room-replying').textContent).toContain('Ana dirigido al operador');
  await page.type('textarea[aria-label="Mensaje"]', 'gracias, sigo');
  await page.click('Enviar a la sala');
  const [reply] = page.sent('POST', '/messages');
  expect(reply!.body).toEqual({ body: 'gracias, sigo', reply_to: 7, op_id: expect.any(String) });
  // Abrirla a todas es una casilla aparte.
  await page.click(page.$('[data-room-seq="7"] .room-reply'));
  await page.click(page.$('.room-replying input[type="checkbox"]'));
  await page.type('textarea[aria-label="Mensaje"]', 'para todas');
  await page.click('Enviar a la sala');
  expect(page.sent('POST', '/messages')[1]!.body).toMatchObject({ reply_to: 7, audience: 'all' });
  // Importante: pide motivo y no se envía sin él.
  await page.click(page.$('input[aria-label="Importante"]'));
  await page.type('textarea[aria-label="Mensaje"]', 'urgente');
  await page.click('Enviar a la sala');
  expect(page.text).toContain('necesita un motivo');
  expect(page.sent('POST', '/messages')).toHaveLength(2);
  await page.type('input[aria-label="Motivo de la importancia"]', 'Terminal esperando permiso');
  await page.click('Enviar a la sala');
  expect(page.sent('POST', '/messages')[2]!.body).toMatchObject({ important: true, reason: 'Terminal esperando permiso' });
});

it('menciona por identidad, con la marca corta si dos se llaman igual, y filtra lo importante', async () => {
  page.serveRoom(() => ({ members: [member('aaaa1111', 'Ana'), member('bbbb2222', 'Ana'), member('cccc3333', 'Luis')], messages: [
    message(1, 'user', 'hola @Luis y @Ana#bbbb'), message(2, 'cccc3333', 'urgente, @Ana#aaaa', { important: 1, important_reason: 'Falta permiso' })] }));
  await page.open();
  expect(page.all('mark.room-mention').map((mark) => [mark.textContent, mark.getAttribute('data-member-id')])).toEqual([['@Luis', 'cccc3333'], ['@Ana#bbbb', 'bbbb2222'], ['@Ana#aaaa', 'aaaa1111']]);
  expect(page.$('[data-room-seq="2"]').textContent).toContain('Importante: Falta permiso');
  await page.click('Opciones de la sala');
  await page.click('Ver sólo lo importante');
  expect(page.has('[data-room-seq="1"]')).toBe(false);
  expect(page.has('[data-room-seq="2"]')).toBe(true);
});

it('edita el rol sin recrear el acceso y dice qué revisión confirmó el agente', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana', { role: 'Revisor. Revisa', role_name: 'Revisor', role_responsibility: 'Revisa', role_limits: '', role_version: 2, role_ack_version: 1, receiver_provider: 'codex', receiver_version: '4.0', receiver_host: 'zeus', listening: 'stream', task: { id: 't1', title: 'Migrar', status: 'blocked', blocked_reason: 'falta acceso' } })],
    role_revisions: [{ member_id: 'a', name: 'Ana', version: 2, confirmed: false, noticed_by: ['b'] }] }), { '/role': () => ({ ok: true, version: 3 }) });
  await page.open();
  expect(page.$('.room-member').textContent).toContain('Rol sin confirmar');
  await page.click(page.$('.room-member'));
  const sheet = page.$('.room-member-sheet');
  for (const part of ['Revisión 2, pendiente de confirmar. Avisadas otras 1', 'En vivo, codex v4.0 en zeus', 'Migrar', 'Bloqueada: falta acceso']) expect(sheet.textContent).toContain(part);
  await page.click(/^Editar el rol/);
  await page.type('.room-role-form input', 'Implementador');
  await page.submit('.room-role-form input');
  expect(page.sent('PUT', '/members/a/role')[0]!.body).toEqual({ name: 'Implementador', responsibility: 'Revisa', limits: '', handoff: false });
});

it('a quien no recibe se le ve con su diagnóstico, y un «trabajando» viejo no se da por activo', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana', { status: 'working', seen_at: new Date(Date.now() - 600_000).toISOString(), receiver_down: true })] }));
  await page.open();
  expect(page.$('.room-presence').textContent).toBe('Sin contacto');
  expect(page.$('.room-member').textContent).toContain('No recibe');
  await page.click(page.$('.room-member'));
  expect(page.$('.room-down').textContent).toContain('No le llegan los mensajes');
  expect(page.$('.room-diagnosis').textContent).toContain('doctor --profile');
});

it('el editor limpio sigue al servidor; con un borrador lo conserva, lo compara y no lo guarda a ciegas', async () => {
  let room: Json = { ...base };
  page.serveRoom(() => ({ room }), { '/context': () => ({ ok: true }), '/docs/context/history': () => ({ versions: [] }) });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await page.open();
  await page.click(page.$('[data-section="context"]'));
  const area = 'textarea[aria-label="Contexto de la sala"]';
  expect(page.$<HTMLTextAreaElement>(area).value).toBe('contexto uno');
  room = { ...room, context: 'contexto dos', context_version: 2 };
  await poll();
  expect(page.$<HTMLTextAreaElement>(area).value).toBe('contexto dos');
  expect(page.text).toContain('Al día, versión 2');
  await page.type(area, 'mi borrador');
  room = { ...room, context: 'contexto tres', context_version: 3 };
  await poll();
  expect(page.$<HTMLTextAreaElement>(area).value).toBe('mi borrador');
  expect(page.$('.room-outdated').textContent).toContain('Cambió a la versión 3');
  expect(page.button('Guardar el contexto').disabled).toBe(true);
  expect(page.button(/Conservar mi borrador/).disabled).toBe(true);
  await page.click(page.$('.room-outdated .btn'));
  expect(page.$('.room-diff').textContent).toContain('contexto tres');
  expect(page.$('.room-diff').textContent).toContain('mi borrador');
  // Cerrar la hoja a medias no lo pierde.
  await page.click('Cerrar');
  await act(async () => { await vi.advanceTimersByTimeAsync(300); });
  await page.click(page.$('[data-section="context"]'));
  expect(page.$<HTMLTextAreaElement>(area).value).toBe('mi borrador');
  await page.click(page.$('.room-outdated .btn'));
  await page.click('Conservar mi borrador sobre la 3');
  await page.click('Guardar el contexto');
  expect(page.sent('PUT', '/context')[0]!.body).toEqual({ context: 'mi borrador', version: 3 });
});

it('las reglas valen para esta sala salvo que se pida otra cosa, y para todas se avisa de lo que se pisa', async () => {
  page.serveRoom(() => ({}), {
    '/rules/scope': () => ({ affected: 3, rooms: [{ id: 'room-a', name: 'A', diverged: false }, { id: 'b', name: 'B', diverged: true }, { id: 'c', name: 'C', diverged: false }] }),
    '/rules': () => ({ ok: true, affected: ['room-a'] }), '/docs/rules/history': () => ({ versions: [] }),
  });
  await page.open();
  await page.click(page.$('[data-section="rules"]'));
  const area = 'textarea[aria-label="Reglas generales"]';
  await page.type(area, 'regla nueva');
  await page.click('Guardar las reglas');
  expect(page.sent('PUT', '/rules')[0]!.body).toEqual({ rules: 'regla nueva', scope: 'room', update_template: false, expected_version: 1 });
  await page.type(area, 'regla global');
  await page.click(page.all('input[name="rules-scope"]')[1]!);
  expect(page.$('.room-scope').textContent).toContain('Todas las salas abiertas (3)');
  expect(page.$('.room-scope').textContent).toContain('Una sala tiene reglas distintas');
  await page.click(page.$('.room-scope input[type="checkbox"]'));
  await page.click('Guardar las reglas');
  expect(page.$('.ask-host').textContent).toContain('3 salas abiertas');
  expect(page.sent('PUT', '/rules')).toHaveLength(1);
  await page.click('Guardar en todas');
  expect(page.sent('PUT', '/rules')[1]!.body).toMatchObject({ scope: 'all_open', update_template: true });
});

it('un enlace con ?message abre la ventana que lo contiene, y otro enlace con la sala abierta salta a él', async () => {
  page.serveRoom(() => ({ messages: [message(300, 'user', 'lo último')] }), {
    'around=12': () => ({ room: base, members: [], messages: [message(12, 'user', 'el mensaje enlazado')], has_older: true }),
    'around=40': () => ({ room: base, members: [], messages: [message(40, 'user', 'otro enlazado')], has_older: true }),
  });
  await page.open('/machine-room/room-a?message=12');
  expect(page.$('[data-room-seq="12"]').className).toContain('highlight');
  expect(page.text).toContain('Cargar los anteriores');
  await act(async () => { window.history.pushState({}, '', '/machine-room/room-a?message=40'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await settle();
  expect(page.$('[data-room-seq="40"]').className).toContain('highlight');
});

it('una sala cerrada es de sólo consulta', async () => {
  page.serveRoom(() => ({ room: { ...base, closed_at: '2026-01-02T00:00:00Z' }, members: [member('a', 'Ana')], messages: [message(1, 'a', 'histórico')] }));
  await page.open();
  expect(page.has('textarea[aria-label="Mensaje"]')).toBe(false);
  expect(page.has('.room-reply')).toBe(false);
  expect(page.$('.room-closed').textContent).toContain('Sala cerrada');
  await page.click(page.$('[data-section="rules"]'));
  expect(page.$<HTMLTextAreaElement>('textarea[aria-label="Reglas generales"]').disabled).toBe(true);
  await page.click(page.$('.room-member'));
  expect(() => page.button(/^Editar el rol/)).toThrow();
});

it('avisa de lo que cambió sin verlo, también en la cabecera, y lo da por visto al abrirlo', async () => {
  let room: Json = { ...base };
  page.serveRoom(() => ({ room }));
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await page.open();
  const changed = (section: string): boolean => page.$(`[data-section="${section}"]`).classList.contains('changed');
  expect(changed('context')).toBe(false);
  room = { ...room, context: 'contexto dos', context_version: 2 };
  await poll();
  expect([changed('context'), changed('rules')]).toEqual([true, false]);
  expect(page.button(/^Máquinas y acuerdos/).getAttribute('aria-label')).toContain('con cambios sin ver');
  await page.click(page.$('[data-section="context"]'));
  expect(changed('context')).toBe(false);
  expect(page.$('[data-panel="context"]').closest('dialog')!.open).toBe(true);
});

it('la diferencia por líneas marca lo que cambia', () => {
  const lines = lineDiff('a\nb\nc', 'a\nB\nc\nd');
  expect(lines.filter((line) => line.kind !== 'same').map((line) => `${line.kind}:${line.text}`)).toEqual(['remove:b', 'add:B', 'add:d']);
  expect(hasChanges(lineDiff('x', 'x'))).toBe(false);
});
