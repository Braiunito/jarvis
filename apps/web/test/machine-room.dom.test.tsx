import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { FAST_MS } from '../src/ui/room/use-room-live.js';
import { base, json, member, message, RoomPage, settle, type Json } from './room-harness.jsx';

let page: RoomPage;
let copy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  page = new RoomPage();
  copy = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: copy } });
  vi.stubGlobal('isSecureContext', true);
});
afterEach(() => page.close());

// ---- la lista ----------------------------------------------------------------------

it('explica cómo traer una máquina y enlaza el índice público del instalador', async () => {
  page.serve({ '/api/machine-room': () => ({ rooms: [base] }) });
  await page.open('/machine-room');
  await page.click('Cómo traer una máquina');
  expect(page.$<HTMLAnchorElement>('a.machine-skill-button').getAttribute('href')).toBe('/api/machine-room/resources');
});

it('sin salas invita a crear la primera, y crearla la abre', async () => {
  page.serve({ '/api/machine-room': (_body, method) => (method === 'POST' ? { room: base } : { rooms: [] }), '/api/machine-room/room-a': () => ({ room: base, members: [], messages: [] }) });
  await page.open('/machine-room');
  expect(page.text).toContain('Todavía no hay salas');
  await page.click('Crear la primera');
  expect(window.location.pathname).toBe('/machine-room/room-a');
});

it('cambia el nombre de una sala desde la lista y la abre tocando su fila', async () => {
  let room: Json = { ...base, name: 'Proyecto' };
  page.serve({ '/room-a/name': (body) => { room = { ...room, name: body!['name'] }; return { room }; }, '/api/machine-room/room-a': () => ({ room, members: [], messages: [] }), '/api/machine-room': () => ({ rooms: [room] }) });
  await page.open('/machine-room');
  await page.click('Opciones de Proyecto');
  await page.click('Cambiar el nombre');
  const field = page.$<HTMLInputElement>('.ask-host input');
  expect(field.value).toBe('Proyecto');
  await page.type('.ask-host input', 'Equipo');
  await page.click('Guardar');
  await settle();
  expect(page.sent('PUT', '/name')[0]!.body).toEqual({ name: 'Equipo' });
  expect(page.$('.room-row').textContent).toContain('Equipo');
  await page.click(page.$('.room-row a'));
  expect(window.location.pathname).toBe('/machine-room/room-a');
  expect(page.$('.topbar h1').textContent).toBe('Equipo');
});

it('elimina una sala cerrada sólo después de confirmarlo', async () => {
  const closed = { ...base, name: 'Sala vieja', closed_at: '2026-01-02T00:00:00Z' };
  let gone = false;
  page.serve({ '/api/machine-room/room-a': (_body, method) => { if (method === 'DELETE') gone = true; return { ok: true }; }, '/api/machine-room': () => ({ rooms: gone ? [] : [closed] }) });
  await page.open('/machine-room');
  await page.click('Opciones de Sala vieja');
  await page.click(/^Eliminar la sala/);
  expect(page.$('.ask-host').textContent).toContain('No se puede deshacer');
  await page.click('Cancelar');
  expect(page.sent('DELETE', '/room-a')).toHaveLength(0);
  await page.click('Opciones de Sala vieja');
  await page.click(/^Eliminar la sala/);
  await page.click(page.$('.ask-host:last-of-type .destructive'));
  expect(page.sent('DELETE', '/room-a')).toHaveLength(1);
  expect(page.text).not.toContain('Sala vieja');
});

it('dice en la lista quién espera permiso y qué salas tienen algo nuevo', async () => {
  window.localStorage.setItem('jarvis.room.last-read.b', '9');
  page.serve({ '/api/machine-room': () => ({ rooms: [{ ...base, name: 'A', pending_approvals: 1, last_seq: 4, message_count: 4 }, { ...base, id: 'b', name: 'B', last_seq: 9, message_count: 9 }] }) });
  await page.open('/machine-room');
  const [first, second] = page.all('.room-row');
  expect(first!.textContent).toContain('Espera tu permiso');
  expect(first!.textContent).toContain('mensajes nuevos');
  expect(second!.textContent).not.toContain('mensajes nuevos');
});

// ---- las máquinas ------------------------------------------------------------------

async function addMachine(role = ''): Promise<void> {
  const members: Json[] = [];
  page.serve({
    '/resource-link': () => ({ path: '/api/machine-room/resources/member-a#secret-link' }),
    '/members': (body) => { members.push(member('member-a', String(body!['name']), { role: body!['role'] })); return { id: 'member-a', token: 'secret-room-a' }; },
    '/api/machine-room/room-a': () => ({ room: base, members, messages: [] }), '/api/machine-room': () => ({ rooms: [base] }),
  });
  await page.open();
  await page.click('Añadir');
  await page.type('#machine-name', 'Máquina A');
  await page.type('#machine-role', role);
  await page.submit('#machine-name');
  await settle();
}

it('añadir una máquina abre su hoja, y copiar el acceso da el enlace sin enseñar la credencial', async () => {
  await addMachine('Validar planos y coordinar pruebas');
  expect(page.sent('POST', '/members')[0]!.body).toEqual({ name: 'Máquina A', role: 'Validar planos y coordinar pruebas' });
  await page.click(/^Copiar el acceso/);
  expect(copy).toHaveBeenCalledWith(`${window.location.origin}/api/machine-room/resources/member-a#secret-link`);
  expect(page.text).toContain('Enlace secreto copiado');
  expect(page.text).not.toContain('secret-room-a');
});

it('si el portapapeles no deja, el enlace privado queda a la vista para copiarlo a mano', async () => {
  copy.mockRejectedValue(new Error('denied'));
  await addMachine();
  await page.click(/^Copiar el acceso/);
  expect(page.$<HTMLInputElement>('input[aria-label="Enlace privado de Máquina A"]').value).toContain('#secret-link');
  expect(page.text).toContain('No se pudo copiar');
});

it('enseña el rol de cada máquina y si está, sin dar por presente a quien no da señales', async () => {
  const now = new Date().toISOString();
  page.serveRoom(() => ({ members: [member('a', 'Ana', { role: 'Validar planos', status: 'working', seen_at: now }), member('b', 'B', { seen_at: now }), member('c', 'C')] }));
  await page.open();
  expect(page.all('.room-member').map((one) => one.querySelector('.room-presence')!.textContent)).toEqual(['Trabajando', 'Esperando', 'Sin conectar']);
  expect(page.$('.room-member').textContent).toContain('Validar planos');
  expect(page.$('.topbar-sub').textContent).toContain('3 máquinas, 2 conectadas');
});

it('abre los detalles con el rol entero, y Escape sale de la pantalla completa', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('min-width: 1080px'), addEventListener: () => undefined, removeEventListener: () => undefined }));
  const role = 'R'.repeat(210);
  page.serveRoom(() => ({ members: [member('a', 'Ana', { role })] }));
  await page.open();
  await page.click(page.$('.room-member'));
  expect(page.$<HTMLDialogElement>('dialog.sheet').open).toBe(true);
  expect(page.$('dialog.sheet .facts-list').textContent).toContain(role);
  await page.click('Cerrar');
  await page.click('Opciones de la sala');
  await page.click(/pantalla completa/);
  expect(page.has('.room.full')).toBe(true);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  expect(page.has('.room.full')).toBe(false);
});

it('quita a una máquina tras confirmarlo y conserva lo que dijo', async () => {
  let removed: string | null = null;
  page.serveRoom(() => ({ members: [member('m1', 'Ana', { revoked_at: removed, removed_at: removed })], messages: [message(1, 'm1', 'Mensaje anterior')] }), { '/remove-member': () => { removed = 'now'; return { ok: true }; } });
  await page.open();
  await page.click(page.$('.room-member'));
  await page.click(/^Quitar de la sala/);
  await page.click(page.$('.ask-host .destructive'));
  await settle();
  expect(page.sent('POST', '/remove-member')[0]!.body).toEqual({ id: 'm1' });
  expect(page.has('.room-member')).toBe(false);
  expect(page.text).toContain('Mensaje anterior');
  expect(page.$('.room-who strong').textContent).toBe('Ana');
});

// ---- la conversación ---------------------------------------------------------------

it('la URL es la sala: se conserva al recargar y sigue la navegación', async () => {
  page.serve({ '/api/machine-room/room-a': () => ({ room: { ...base, name: 'Una' }, members: [], messages: [] }), '/api/machine-room/room-b': () => ({ room: { ...base, id: 'room-b', name: 'Otra' }, members: [], messages: [] }), '/api/machine-room': () => ({ rooms: [base] }) });
  await page.open();
  expect(page.$('.topbar h1').textContent).toBe('Una');
  await page.reopen();
  expect(page.$('.topbar h1').textContent).toBe('Una');
  await act(async () => { window.history.pushState({}, '', '/machine-room/room-b'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await settle();
  expect(page.$('.topbar h1').textContent).toBe('Otra');
  await act(async () => { window.history.pushState({}, '', '/machine-room'); window.dispatchEvent(new PopStateEvent('popstate')); });
  await settle();
  expect(page.$('.topbar h1').textContent).toBe('Sala');
});

it('cada participante conserva color, cara y lado; lo tuyo va a la derecha', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana'), member('b', 'Braian')], messages: [message(1, 'a', 'Uno'), message(2, 'b', 'Dos'), message(3, 'a', 'Tres'), message(4, 'user', 'Cuatro')] }));
  await page.open();
  const rows = page.all('.room-msg');
  expect(rows[0]!.className).toBe(rows[2]!.className);
  expect(rows[0]!.classList.contains('left')).toBe(true);
  expect(rows[1]!.classList.contains('right')).toBe(true);
  expect(rows[3]!.classList.contains('mine-msg')).toBe(true);
  const face = (row: HTMLElement): string => row.querySelector('.robot')!.innerHTML;
  expect(face(rows[0]!)).toBe(face(rows[2]!));
  // Dibujadas aquí: ninguna imagen de fuera sabe qué salas hay.
  expect(page.has('.room img')).toBe(false);
  // El color no depende de quién siga en la sala ni de cuánto historial se cargó.
  expect(JSON.parse(window.localStorage.getItem('jarvis.room.identities.room-a')!)).toEqual({ a: 0, b: 1 });
});

it('agrupa por día y a quien habla seguido, con la hora dentro de cada burbuja', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana')], messages: [
    message(1, 'a', 'Uno', { created_at: '2026-01-01T12:48:52Z', sender_status: 'working' }), message(2, 'a', 'Dos', { created_at: '2026-01-01T12:50:05Z' }), message(3, 'user', 'Tres', { created_at: '2026-01-02T13:12:06Z' })] }));
  await page.open();
  expect(page.all('.room-day')).toHaveLength(2);
  const rows = page.all('.room-msg');
  expect(rows[0]!.querySelector('.room-foot time')?.textContent).toBe(new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' }).format(new Date('2026-01-01T12:48:52Z')));
  expect(rows[0]!.querySelector('.room-who')?.textContent).toBe('Anatrabajando');
  expect(rows[1]!.classList.contains('joined')).toBe(true);
  expect(rows[1]!.querySelector('.room-who')).toBeNull();
  // Quien no ve la agrupación sigue sabiendo quién habla.
  expect(rows[1]!.textContent).toContain('Ana: ');
});

it('lo que escriben las máquinas se lee con formato; lo tuyo, tal cual', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana')], messages: [message(1, 'a', 'Hecho:\n\n- uno\n- **dos**'), message(2, 'user', '- no **soy** una lista')] }));
  await page.open();
  const rows = page.all('.room-msg');
  expect(rows[0]!.querySelectorAll('li')).toHaveLength(2);
  expect(rows[0]!.querySelector('strong + *, li strong')?.textContent).toBe('dos');
  expect(rows[1]!.querySelector('.room-own')?.textContent).toBe('- no **soy** una lista');
});

it('pliega lo largo, salvo lo último, y se abre con un toque', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana')], messages: [message(1, 'a', 'palabra '.repeat(200)), message(2, 'a', 'otra '.repeat(300))] }));
  await page.open();
  const [first, last] = page.all('.room-msg');
  expect(first!.querySelector('.room-folded')).toBeTruthy();
  expect(last!.querySelector('.room-folded')).toBeNull();
  await page.click(first!.querySelector<HTMLElement>('.room-fold')!);
  expect(first!.querySelector('.room-folded')).toBeNull();
});

it('una, dos y dos palomitas azules salen sólo de confirmaciones reales', async () => {
  const receipt = (seq: number, id: string, received: boolean, read: boolean): Json => ({ message_seq: seq, member_id: id, received_at: received ? 'now' : null, read_at: read ? 'now' : null });
  page.serveRoom(() => ({
    members: [member('a', 'a'), member('b', 'b')], messages: [1, 2, 3, 4].map((seq) => message(seq, 'user', `Mensaje ${seq}`)),
    receipts: [receipt(1, 'a', true, false), receipt(1, 'b', false, false), receipt(2, 'a', true, true), receipt(2, 'b', true, false), receipt(3, 'a', true, true), receipt(3, 'b', true, true)],
  }));
  await page.open();
  const ticks = page.all('.room-ticks');
  expect(ticks.map((tick) => tick.getAttribute('aria-label'))).toEqual(['Enviado, pendiente de recepción', 'Recibido por todos', 'Leído por todos', 'Enviado, sin confirmaciones disponibles']);
  expect(ticks.map((tick) => tick.querySelector('.lucide-check-check') !== null)).toEqual([false, true, true, false]);
  expect(ticks.map((tick) => tick.classList.contains('read'))).toEqual([false, false, true, false]);
  expect(ticks[0]!.getAttribute('title')).toContain('b: pendiente de recepción');
});

it('un tropiezo del sondeo no se cuenta; dos seguidos sí, y el aviso se va al recuperarse', async () => {
  let count = 0;
  page.serveRoom(() => ({}), { '/api/machine-room/room-a': () => {
    count += 1;
    return count === 2 || count === 3 ? new Response('bad gateway', { status: 502, headers: { 'x-request-id': 'req-123' } }) : { room: { ...base, name: 'Equipo' }, members: [], messages: [] };
  } });
  vi.useFakeTimers({ shouldAdvanceTime: true });
  await page.open();
  const tick = async (): Promise<void> => { await act(async () => { await vi.advanceTimersByTimeAsync(FAST_MS); }); };
  await tick();
  expect(page.text).not.toContain('No se pudo actualizar la sala');
  await tick();
  for (const part of ['No se pudo actualizar la sala', 'HTTP 502', 'req-123', 'Se intentará de nuevo', 'Equipo']) expect(page.text).toContain(part);
  await tick();
  expect(page.text).not.toContain('No se pudo actualizar la sala');
});

it('si el envío falla lo dice y el texto sigue ahí; reintentarlo es el mismo envío', async () => {
  let fail = true;
  page.serveRoom(() => ({}), { '/messages': () => (fail ? json({}, 502) : { ok: true, seq: 1 }) });
  await page.open();
  await page.type('textarea[aria-label="Mensaje"]', 'Hola');
  await page.click('Enviar a la sala');
  expect(page.text).toContain('No se pudo confirmar el envío del mensaje');
  expect(page.text).toContain('HTTP 502');
  expect(page.$<HTMLTextAreaElement>('textarea[aria-label="Mensaje"]').value).toBe('Hola');
  fail = false;
  await page.click('Enviar a la sala');
  const [first, second] = page.sent('POST', '/messages');
  expect(second!.body!['op_id']).toBe(first!.body!['op_id']);
  expect(page.$<HTMLTextAreaElement>('textarea[aria-label="Mensaje"]').value).toBe('');
  expect(page.text).not.toContain('No se pudo confirmar');
});

it('lo escrito a medias sobrevive a salir de la sala', async () => {
  page.serveRoom(() => ({}));
  await page.open();
  await page.type('textarea[aria-label="Mensaje"]', 'a medias');
  await page.reopen();
  expect(page.$<HTMLTextAreaElement>('textarea[aria-label="Mensaje"]').value).toBe('a medias');
});

it('un pedido de permiso se ve arriba y se decide con un comentario', async () => {
  page.serveRoom(() => ({ members: [member('a', 'Ana')], messages: [message(5, 'a', 'Quiero publicar', { approval: 'pending', important: 1, important_reason: 'Publicar en producción' })] }), { '/messages/5/approval': () => ({ ok: true }) });
  await page.open();
  expect(page.$('.room-waiting').textContent).toContain('Ana espera tu permiso');
  await page.click('Aprobar');
  await page.type('.ask-host textarea', 'Con copia antes');
  await page.click(page.$('.ask-host .primary'));
  expect(page.sent('POST', '/messages/5/approval')[0]!.body).toEqual({ decision: 'approve', note: 'Con copia antes' });
});
