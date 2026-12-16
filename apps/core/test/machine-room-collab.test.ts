import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FakeSessionIndex } from '@jarvis/testkit';
import { buildApp } from '../src/app.js';
import { openDatabase } from '../src/platform/db.js';
import { buildServices } from '../src/services.js';
import { ROOM_CLIENTS } from '../src/machine-room/resource-index.js';

const secret = process.env['JARVIS_INTERNAL_SECRET'] as string;
const signed = (userId: string): string => {
  const data = Buffer.from(JSON.stringify({ userId, username: userId, exp: Math.floor(Date.now() / 1000) + 600, requestId: 'test' })).toString('base64url');
  return `${data}.${createHmac('sha256', secret).update(data).digest('base64url')}`;
};
const services = buildServices({ db: openDatabase({ path: ':memory:' }), index: new FakeSessionIndex([]) as never });
const app = buildApp({ services });
const admin = () => ({ 'x-jarvis-identity': signed('person') });
const agent = (token: string) => ({ 'x-jarvis-identity': signed('svc:machine-room'), 'x-jarvis-room-token': token });
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
const call = (method: Method, url: string, payload?: object, headers: Record<string, string> = admin()) => app.inject({ method, url: `/api/machine-room${url}`, headers, ...(payload ? { payload } : {}) });
let port = 0;
beforeAll(async () => { await app.listen({ port: 0, host: '127.0.0.1' }); port = (app.server.address() as AddressInfo).port; });
afterAll(async () => { await app.close(); services.close(); });

type Agent = { id: string; token: string; name: string };
async function newRoom(names: string[] = ['A', 'B', 'C'], enroll = true): Promise<{ room: string; agents: Agent[] }> {
  const room = (await call('POST', '')).json().room.id as string;
  const agents: Agent[] = [];
  for (const name of names) {
    const member = (await call('POST', `/${room}/members`, { name })).json() as { id: string; token: string };
    agents.push({ ...member, name });
    if (enroll) expect((await call('POST', '/agent/ack', { version: 1 }, agent(member.token))).statusCode).toBe(200);
  }
  return { room, agents };
}
/** Para pruebas que simulan un cliente viejo sin medir el aviso de actualizar, que tiene su propia prueba. */
const noticed = (room: string): void => { services.db.prepare('UPDATE machine_members SET client_notice = ? WHERE room_id = ?').run(ROOM_CLIENTS['windows-client'].version, room); };
const bodies = (messages: Array<{ body: string }>): string[] => messages.map((m) => m.body);
const poll = async (a: Agent, after = 0) => (await call('GET', `/agent/poll?after=${after}`, undefined, agent(a.token))).json();
const hasLink = (events: Array<{ type: string; entity: string | null }>, seq: number): boolean => events.some((e) => e.type === 'message' && e.entity === String(seq));

describe('respuestas dirigidas', () => {
  it('una respuesta hereda el alcance, ampliarlo es explícito y nadie más ve contenido ni metadatos', async () => {
    const { room, agents: [a, b, c] } = await newRoom() as { room: string; agents: [Agent, Agent, Agent] };
    const sent = (await call('POST', '/agent/messages', { body: 'privado de A para B', recipient: b.id }, agent(a.token))).json();
    expect(sent).toMatchObject({ ok: true, recipient: b.id });
    const reply = (await call('POST', '/agent/messages', { body: 'B responde', reply_to: sent.seq }, agent(b.token))).json();
    expect(reply.recipient).toBe(a.id);
    // Pedir difundir una respuesta a un dirigido sin decirlo es un error, no una difusión silenciosa.
    const widening = await call('POST', '/agent/messages', { body: 'a todos?', reply_to: sent.seq, recipient: null }, agent(b.token));
    expect(widening.statusCode).toBe(400);
    expect(widening.json().error.message).toContain('audience');
    const wide = (await call('POST', '/agent/messages', { body: 'ahora a todos', reply_to: sent.seq, audience: 'all' }, agent(b.token))).json();
    expect(wide.recipient).toBeNull();
    // C no recibe nada privado: ni sondeo, ni historial, ni resumen, ni registro de sincronización.
    expect(bodies((await poll(c)).messages)).toEqual(['ahora a todos']);
    expect(bodies((await call('GET', '/agent/history?limit=50', undefined, agent(c.token))).json().messages)).toEqual(['ahora a todos']);
    const state = (await call('GET', '/agent/state?since=0', undefined, agent(c.token))).json();
    expect(hasLink(state.sync.changes, sent.seq)).toBe(false);
    expect(hasLink(state.sync.changes, reply.seq)).toBe(false);
    expect(hasLink(state.sync.changes, wide.seq)).toBe(true);
    expect(JSON.stringify(state)).not.toContain('privado de A');
    expect(state.recent.map((m: { preview: string }) => m.preview)).toEqual(['ahora a todos']);
    expect(state.inbox.unread).toBe(1);
    // A sí ve las dos respuestas, y B ve su propio mensaje.
    expect(bodies((await poll(a)).messages)).toEqual(['privado de A para B', 'B responde', 'ahora a todos']);
    // Una respuesta a un mensaje general sigue siendo general, y a un tercero ajeno al original se le niega.
    const open = (await call('POST', '/agent/messages', { body: 'general', }, agent(a.token))).json();
    expect((await call('POST', '/agent/messages', { body: 'sigue general', reply_to: open.seq }, agent(c.token))).json().recipient).toBeNull();
    expect((await call('POST', '/agent/messages', { body: 'x', reply_to: sent.seq }, agent(c.token))).statusCode).toBe(400);
    void room;
  });

  it('funciona igual con el operador y falla sin difundir si el destinatario fue revocado', async () => {
    const { room, agents: [a, b, c] } = await newRoom() as { room: string; agents: [Agent, Agent, Agent] };
    const fromOperator = (await call('POST', `/${room}/messages`, { body: 'del operador a B', recipient: b.id })).json();
    const answer = (await call('POST', '/agent/messages', { body: 'B al operador', reply_to: fromOperator.seq }, agent(b.token))).json();
    expect(answer.recipient).toBe('user');
    expect(bodies((await poll(a)).messages)).toEqual([]);
    expect(bodies((await poll(c)).messages)).toEqual([]);
    expect((await call('GET', `/${room}`)).json().messages.map((m: { recipient: string | null }) => m.recipient)).toEqual([b.id, 'user']);
    // «Sólo al operador», sin responder a nada.
    expect((await call('POST', '/agent/messages', { body: 'sólo para el operador', recipient: 'user' }, agent(a.token))).json().recipient).toBe('user');
    expect(bodies((await poll(b)).messages)).toEqual(['del operador a B', 'B al operador']);
    await call('POST', `/${room}/revoke`, { id: b.id });
    const before = (await call('GET', `/${room}`)).json().messages.length;
    const revoked = await call('POST', '/agent/messages', { body: 'a un revocado', recipient: b.id }, agent(a.token));
    expect(revoked.statusCode).toBe(409);
    expect((await call('GET', `/${room}`)).json().messages).toHaveLength(before);
  });
});

describe('alertas personales sin ruido', () => {
  it('20 mensajes normales no alertan y un permiso reenviado tres veces alerta una sola vez', async () => {
    const { room, agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    const notify = vi.spyOn(services.alerts, 'notify');
    for (let i = 0; i < 20; i++) await call('POST', '/agent/messages', { body: `avance ${i}` }, agent(a.token));
    await call('POST', `/${room}/messages`, { body: 'del operador', important: true, reason: 'no cuenta' });
    expect(notify).not.toHaveBeenCalled();
    const payload = { body: 'La terminal espera autorización humana para ejecutar la migración', important: true, reason: 'Terminal detenida esperando permiso', incident: 'perm-1', op_id: 'op-permiso-0001' };
    const first = (await call('POST', '/agent/messages', payload, agent(a.token))).json();
    const second = (await call('POST', '/agent/messages', payload, agent(a.token))).json();
    const third = (await call('POST', '/agent/messages', payload, agent(a.token))).json();
    expect(second).toMatchObject({ seq: first.seq, duplicate: true });
    expect(third.seq).toBe(first.seq);
    // Un reintento con otro id de operación pero el mismo incidente tampoco duplica el aviso.
    await call('POST', '/agent/messages', { ...payload, op_id: 'op-permiso-0002' }, agent(a.token));
    expect(notify).toHaveBeenCalledTimes(1);
    const alert = notify.mock.calls[0]![0];
    expect(alert).toMatchObject({ importance: 'high', link: `/machine-room/${room}?message=${first.seq}` });
    expect(alert.body).toContain('Terminal detenida esperando permiso');
    // Lo que llega al teléfono es el motivo; el mensaje entero queda en el detalle, dentro de Jarvis.
    expect(`${alert.title} ${alert.body}`).not.toContain('migración');
    expect(alert.detail).toContain('migración');
    expect((await call('GET', `/${room}`)).json().messages.filter((m: { important: number }) => m.important).map((m: { seq: number }) => m.seq)).toContain(first.seq);
    expect((await call('POST', '/agent/messages', { body: 'x', important: true }, agent(a.token))).statusCode).toBe(400);
    notify.mockRestore();
  });

  it('el aviso se reintenta aparte del envío y no se duplica', async () => {
    const { agents: [a] } = await newRoom(['A']) as { agents: [Agent] };
    const notify = vi.spyOn(services.alerts, 'notify').mockReturnValueOnce(null);
    await call('POST', '/agent/messages', { body: 'bloqueo', important: true, reason: 'Bloqueo sin salida', incident: 'inc-retry' }, agent(a.token));
    expect(notify).toHaveBeenCalledTimes(1);
    notify.mockRestore();
    const retry = vi.spyOn(services.alerts, 'notify');
    const pending = services.db.prepare('SELECT COUNT(*) AS n FROM machine_room_alerts WHERE sent_at IS NULL AND incident_key = ?').get('inc-retry') as { n: number };
    expect(pending.n).toBe(1);
    // El siguiente envío, el barrido o un reinicio lo reenvían una vez y lo dan por enviado.
    await call('POST', '/agent/messages', { body: 'otro mensaje corriente' }, agent(a.token));
    expect(retry).toHaveBeenCalledTimes(1);
    expect(services.db.prepare('SELECT COUNT(*) AS n FROM machine_room_alerts WHERE sent_at IS NULL AND incident_key = ?').get('inc-retry')).toEqual({ n: 0 });
    const { createRoomContext } = await import('../src/machine-room/context.js');
    const ctx = createRoomContext(services);
    ctx.flushAlerts(); ctx.flushAlerts();
    expect(retry).toHaveBeenCalledTimes(1);
    retry.mockRestore();
  });
});

describe('pedidos de aprobación', () => {
  it('una IA pide tu OK: alerta alta que abre el mensaje; al aprobar le llega la respuesta y la alerta pasa a resuelta', async () => {
    const { room, agents: [a, b] } = await newRoom(['Implementador', 'Revisor']) as { room: string; agents: [Agent, Agent] };
    await call('PUT', `/${room}/name`, { name: 'Nexxt' });
    const notify = vi.spyOn(services.alerts, 'notify');
    const asked = (await call('POST', '/agent/messages', { body: 'Quiero desplegar la migración 33 en producción.', recipient: 'user', approval: true, reason: 'Desplegar la migración 33' }, agent(a.token))).json();
    expect(asked).toMatchObject({ approval: 'pending', recipient: 'user' } as object);
    expect(notify).toHaveBeenCalledTimes(1);
    const alert = notify.mock.calls[0]![0];
    expect(alert).toMatchObject({ title: 'Implementador necesita tu OK · Nexxt', importance: 'high', link: `/machine-room/${room}?message=${asked.seq}`, key: `room:${room}:msg:${asked.seq}` });
    expect(alert.detail).toContain('Quiero desplegar la migración 33');
    // Un tercero no lo ve: es para el operador.
    expect(bodies((await poll(b)).messages)).not.toContain('Quiero desplegar la migración 33 en producción.');
    const detail = (await call('GET', `/${room}`)).json();
    expect(detail.messages.find((m: { seq: number }) => m.seq === asked.seq)).toMatchObject({ approval: 'pending', important: 1 });
    expect((await call('GET', '?status=open')).json().open.find((r: { id: string }) => r.id === room).pending_approvals).toBe(1);

    const decided = (await call('POST', `/${room}/messages/${asked.seq}/approval`, { decision: 'approve', note: 'Adelante, con backup antes' })).json();
    expect(decided).toMatchObject({ ok: true, seq: asked.seq });
    const back = (await poll(a)).messages.find((m: { seq: number }) => m.seq === decided.reply);
    expect(back).toMatchObject({ sender: 'user', recipient: a.id, reply_to: asked.seq, body: '✅ Aprobado: Adelante, con backup antes' });
    const resolved = services.alerts.list({ q: 'Aprobado' }).alerts[0];
    expect(resolved).toMatchObject({ title: 'Aprobado · Implementador en Nexxt', importance: 'low', key: `room:${room}:msg:${asked.seq}` });
    expect(resolved?.readAt).not.toBeNull();
    expect((await call('POST', `/${room}/messages/${asked.seq}/approval`, { decision: 'reject' })).statusCode).toBe(409);
    expect((await call('GET', `/${room}`)).json().messages.find((m: { seq: number }) => m.seq === asked.seq)).toMatchObject({ approval: 'approved', approval_note: 'Adelante, con backup antes' });
    notify.mockRestore();
  });

  it('un cliente viejo que te pide el OK por un mensaje dirigido también avisa; entre agentes no, y crítico es crítico', async () => {
    const { room, agents: [a, b] } = await newRoom(['A', 'B']) as { room: string; agents: [Agent, Agent] };
    const notify = vi.spyOn(services.alerts, 'notify');
    await call('POST', '/agent/messages', { body: 'Espero el OK de Manager para seguir', recipient: b.id }, agent(a.token));
    await call('POST', '/agent/messages', { body: 'Necesito tu OK para borrar la rama vieja.', recipient: 'user' }, agent(a.token));
    expect(notify).toHaveBeenCalledTimes(1);
    expect(notify.mock.calls[0]![0]).toMatchObject({ importance: 'high', body: 'Necesito tu OK para borrar la rama vieja.' });
    await call('POST', '/agent/messages', { body: 'Todo parado: ¿apruebas restaurar la copia?', approval: true, critical: true, reason: 'Restaurar la copia' }, agent(a.token));
    expect(notify.mock.calls[1]![0]).toMatchObject({ importance: 'critical' });
    expect((await call('POST', `/${room}/messages`, { body: 'x', approval: true })).statusCode).toBe(400);
    expect((await call('POST', '/agent/messages', { body: 'x', approval: true }, agent(a.token))).statusCode).toBe(400); // sin motivo
    notify.mockRestore();
  });
});

describe('estado compartido que se usa', () => {
  it('el contexto se escribe directamente: reescribir pide la versión leída, añadir no; queda en el historial con su autor', async () => {
    const { room, agents: [a, b] } = await newRoom(['Manager', 'Worker']) as { room: string; agents: [Agent, Agent] };
    const first = (await call('PUT', '/agent/context', { content: 'Objetivo: lote V', base_version: 0 }, agent(a.token))).json();
    expect(first).toMatchObject({ ok: true, version: 1 });
    // Quien no vio ese cambio no lo pisa.
    const stale = await call('PUT', '/agent/context', { content: 'otra cosa', base_version: 0 }, agent(b.token));
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error.message).toContain('version 1');
    expect((await call('PUT', '/agent/context', { append: 'Turno: Worker verifica el ZIP' }, agent(b.token))).json()).toMatchObject({ version: 2 });
    expect((await call('PUT', '/agent/context', { append: '   ' }, agent(b.token))).statusCode).toBe(400);
    expect((await call('PUT', '/agent/context', { content: 'x' }, agent(b.token))).statusCode).toBe(400);
    expect((await call('GET', `/${room}`)).json().room.context).toBe('Objetivo: lote V\nTurno: Worker verifica el ZIP');
    const history = (await call('GET', `/${room}/docs/context/history`)).json().versions as Array<{ version: number; author_name: string | null; kind: string }>;
    expect(history.slice(0, 2).map((v) => [v.version, v.author_name, v.kind])).toEqual([[2, 'Worker', 'agent'], [1, 'Manager', 'agent']]);
    // Las propuestas abiertas sobre la versión anterior quedan obsoletas, como con cualquier cambio.
    expect((await call('GET', '/agent/state', undefined, agent(a.token))).json().context).toMatchObject({ version: 2 });
  });

  it('crear una tarea y tomarla es un paso', async () => {
    const { agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    const task = (await call('POST', '/agent/tasks', { title: 'V-1: diagnosticar', take: true }, agent(a.token))).json().task;
    expect(task).toMatchObject({ status: 'taken', owner: a.id, title: 'V-1: diagnosticar' });
  });

  it('el tablero viaja con los mensajes y recuerda registrar lo que se mueve, sólo cuando toca', async () => {
    const { agents: [a, b] } = await newRoom(['Manager', 'Worker']) as { room: string; agents: [Agent, Agent] };
    const receiverPoll = async (who: Agent, after: number) => (await call('GET', `/agent/poll?after=${after}&receiver=1&provider=claude&version=4.2&instance=abcdef123456`, undefined, agent(who.token))).json();
    for (let i = 0; i < 12; i++) await call('POST', '/agent/messages', { body: `avance ${i}` }, agent(a.token));
    const move = (await call('POST', '/agent/messages', { body: 'Worker: prioridad máxima, diagnosticar V-1', recipient: b.id }, agent(a.token))).json();
    const got = await receiverPoll(b, move.seq - 1);
    expect(got.board.tasks).toMatchObject({ open: 0, mine: [] });
    expect(got.board.context).toMatchObject({ version: 0, chars: 0, messages_since: 13 });
    expect(got.board.nudges.join('\n')).toContain(`#${move.seq} mueve trabajo`);
    expect(got.board.nudges.join('\n')).toContain('El contexto de la sala está vacío');
    // Sin mensajes nuevos no hay tablero: sólo acompaña a una entrega.
    expect((await receiverPoll(b, move.seq)).board).toBeUndefined();
    // Registrado el trabajo y escrito el contexto, los recordatorios callan.
    await call('POST', '/agent/tasks', { title: 'V-1', take: true }, agent(b.token));
    await call('PUT', '/agent/context', { append: 'V-1: Worker' }, agent(a.token));
    const next = (await call('POST', '/agent/messages', { body: 'tomo también el empaquetado', recipient: b.id }, agent(a.token))).json();
    const calm = await receiverPoll(b, next.seq - 1);
    expect(calm.board.tasks.mine).toHaveLength(1);
    expect(calm.board.nudges).toEqual([]);
  });

  it('un cliente viejo recibe una vez, por mensaje dirigido, qué le falta y cómo actualizarse', async () => {
    const { room, agents: [a, b] } = await newRoom(['Viejo', 'Nuevo']) as { room: string; agents: [Agent, Agent] };
    const poll = (who: Agent, version: string) => call('GET', `/agent/poll?after=0&receiver=1&provider=claude&version=${version}&instance=abcdef123456`, undefined, { ...agent(who.token), host: 'jarvis.example.com', 'x-forwarded-proto': 'https' });
    await poll(a, 'windows-2.1');
    await poll(a, 'windows-2.1');
    await poll(b, 'windows-4.3');
    const notices = (await call('GET', `/${room}`)).json().messages.filter((m: { sender: string; body: string }) => m.sender === 'system' && m.body.includes('desactualizado'));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({ recipient: a.id });
    expect(notices[0].body).toContain('windows-2.1');
    expect(notices[0].body).toContain('iwr https://jarvis.example.com/room/install-windows.txt');
    expect(notices[0].body).toContain('--needs-approval');
    // Sólo lo ve su destinatario.
    expect(bodies((await poll(b, 'windows-4.3')).json().messages).join('\n')).not.toContain('desactualizado');
  });
});

describe('alcance de las reglas', () => {
  it('editar una sala deja intacta la otra, y la regla global alcanza exactamente lo elegido', async () => {
    const one = (await call('POST', '')).json().room.id as string;
    const two = (await call('POST', '')).json().room.id as string;
    const closed = (await call('POST', '')).json().room.id as string;
    await call('POST', `/${closed}/close`);
    const rulesOf = async (id: string) => (await call('GET', `/${id}`)).json().room as { rules: string; rules_version: number };
    const baseline = (await rulesOf(two)).rules_version;
    const edit = (await call('PUT', `/${one}/rules`, { rules: 'solo la primera' })).json();
    expect(edit.affected).toEqual([one]);
    expect((await rulesOf(two)).rules).not.toBe('solo la primera');
    expect((await rulesOf(two)).rules_version).toBe(baseline);
    const preview = (await call('GET', `/${one}/rules/scope`)).json();
    expect(preview.rooms.find((r: { id: string }) => r.id === two).diverged).toBe(true);
    expect(preview.rooms.map((r: { id: string }) => r.id)).not.toContain(closed);
    const closedVersion = (await rulesOf(closed)).rules_version;
    const global = (await call('PUT', `/${one}/rules`, { rules: 'para todas', scope: 'all_open' })).json();
    expect(global.affected).toEqual(expect.arrayContaining([one, two]));
    expect(global.affected).not.toContain(closed);
    expect((await rulesOf(two)).rules).toBe('para todas');
    expect((await rulesOf(closed)).rules_version).toBe(closedVersion);
    // La plantilla de futuras salas es una opción aparte.
    expect(((await call('POST', '')).json().room.rules)).not.toBe('para todas');
    await call('PUT', `/${one}/rules`, { rules: 'plantilla nueva', update_template: true });
    expect(((await call('POST', '')).json().room.rules)).toBe('plantilla nueva');
    expect((await call('PUT', `/${one}/rules`, { rules: 'x', scope: 'todas' })).statusCode).toBe(400);
    expect((await call('PUT', `/${one}/rules`, { rules: 'x', expected_version: 99 })).statusCode).toBe(409);
  });
});

describe('roles', () => {
  it('cambiar un rol avisa a todos sin mensajes del usuario, exige confirmar y no recrea el acceso', async () => {
    const { room, agents: [a, b, twin] } = await newRoom(['A', 'B', 'A']) as { room: string; agents: [Agent, Agent, Agent] };
    expect(a.id).not.toBe(twin.id);
    const notify = vi.spyOn(services.alerts, 'notify');
    const changed = (await call('PUT', `/${room}/members/${b.id}/role`, { name: 'Revisor', responsibility: 'Revisar los cambios del implementador', limits: 'No modifica archivos' })).json();
    expect(changed).toMatchObject({ ok: true, version: 1 });
    expect(notify).not.toHaveBeenCalled();
    for (const who of [a, b, twin]) {
      const inbox = (await poll(who)).messages as Array<{ body: string; kind: string }>;
      expect(inbox).toHaveLength(1);
      expect(inbox[0]!.kind).toBe('system');
      expect(inbox[0]!.body).toContain('revisión 1');
      expect(inbox[0]!.body).toContain('Revisor');
    }
    // Estado vigente antes de aceptar decisiones dependientes del rol.
    const blocked = await call('POST', '/agent/proposals', { doc: 'context', base_version: 0, content: 'x', reason: 'r' }, agent(b.token));
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().error.message).toContain('ack --role 1');
    const detail = (await call('GET', `/${room}`)).json();
    expect(detail.role_revisions.find((r: { member_id: string }) => r.member_id === b.id)).toMatchObject({ confirmed: false, version: 1 });
    expect((await call('POST', '/agent/ack', { role_version: 7 }, agent(b.token))).statusCode).toBe(409);
    expect((await call('POST', '/agent/ack', { role_version: 1 }, agent(b.token))).statusCode).toBe(200);
    expect((await call('GET', `/${room}`)).json().role_revisions.find((r: { member_id: string }) => r.member_id === b.id).confirmed).toBe(true);
    expect((await call('POST', '/agent/proposals', { doc: 'context', base_version: 0, content: 'x', reason: 'r' }, agent(b.token))).statusCode).toBe(200);
    // Mismo acceso: la credencial y el historial siguen valiendo.
    expect((await call('GET', '/agent/poll', undefined, agent(b.token))).statusCode).toBe(200);
    expect((await call('PUT', `/${room}/members/${b.id}/role`, { name: 'Revisor', responsibility: 'Revisar los cambios del implementador', limits: 'No modifica archivos' })).statusCode).toBe(400);
    notify.mockRestore();
  });

  it('quien deja de implementar debe traspasar su tarea y el otro agente la acepta, sin dobles asignaciones', async () => {
    const { room, agents: [a, b] } = await newRoom(['A', 'B']) as { room: string; agents: [Agent, Agent] };
    await call('PUT', `/${room}/members/${a.id}/role`, { name: 'Implementador', responsibility: 'Implementar' });
    await call('POST', '/agent/ack', { role_version: 1 }, agent(a.token));
    const task = (await call('POST', '/agent/tasks', { title: 'Migrar tabla', acceptance: 'pruebas verdes' }, agent(a.token))).json().task;
    expect((await call('POST', `/agent/tasks/${task.id}/take`, undefined, agent(a.token))).json().task.status).toBe('taken');
    // Dos agentes no toman la misma tarea.
    expect((await call('POST', `/agent/tasks/${task.id}/take`, undefined, agent(b.token))).statusCode).toBe(409);
    await call('PUT', `/${room}/members/${a.id}/role`, { name: 'Revisor', responsibility: 'Revisar' });
    const flagged = (await call('GET', `/${room}`)).json().tasks.find((t: { id: string }) => t.id === task.id);
    expect(flagged.handoff_requested).toBe(true);
    await call('POST', '/agent/ack', { role_version: 2 }, agent(a.token));
    const attention = (await call('GET', '/agent/state', undefined, agent(a.token))).json().attention.map((i: { kind: string }) => i.kind);
    expect(attention).toContain('task_handoff_requested');
    // Con el traspaso pedido no se entrega: se transfiere con aceptación explícita.
    expect((await call('POST', `/agent/tasks/${task.id}/deliver`, { evidence: 'ya' }, agent(a.token))).statusCode).toBe(409);
    expect((await call('POST', `/agent/tasks/${task.id}/handoff`, { to: b.id, note: 'hecho: tabla; archivos: db.ts; riesgo: ninguno; sigue: índices' }, agent(a.token))).json().task.status).toBe('handoff_pending');
    expect((await call('POST', `/agent/tasks/${task.id}/accept-handoff`, undefined, agent(a.token))).statusCode).toBe(409);
    await call('POST', '/agent/ack', { role_version: 0 }, agent(b.token)).catch(() => undefined);
    expect((await call('POST', `/agent/tasks/${task.id}/accept-handoff`, undefined, agent(b.token))).json().task).toMatchObject({ owner: b.id, status: 'taken' });
    expect((await call('POST', `/agent/tasks/${task.id}/deliver`, { evidence: 'pruebas verdes' }, agent(b.token))).json().task.status).toBe('delivered');
    expect((await call('POST', `/agent/tasks/${task.id}/accept`, undefined, agent(b.token))).statusCode).toBe(403);
    expect((await call('POST', `/${room}/tasks/${task.id}/accept`)).json().task.status).toBe('accepted');
  });
});

describe('consenso entre agentes', () => {
  const proposal = async (a: Agent, over: object = {}) => (await call('POST', '/agent/proposals', { doc: 'context', base_version: 0, content: 'Objetivo: migrar a la v2', reason: 'Fijar el objetivo', expected: 'Todos trabajan sobre lo mismo', ...over }, agent(a.token)));
  const vote = (a: Agent, id: string, hash: string, choice = 'approve', comment = '') => call('POST', `/agent/proposals/${id}/vote`, { vote: choice, content_hash: hash, comment }, agent(a.token));

  it('tres IA acuerdan y se aplica una sola vez, sin contar silencio, votos repetidos ni al operador', async () => {
    const { room, agents: [a, b, c] } = await newRoom() as { room: string; agents: [Agent, Agent, Agent] };
    const notify = vi.spyOn(services.alerts, 'notify');
    const made = (await proposal(a)).json().proposal;
    expect(made).toMatchObject({ status: 'open', base_version: 0, doc: 'context' });
    expect(made.diff).toContain('+ Objetivo');
    // Nada cambia con una propuesta, ni con el silencio, ni con un voto repetido, ni con el operador.
    expect((await call('GET', `/${room}`)).json().room.context).toBe('');
    expect((await vote(a, made.id, made.content_hash)).json().proposal.status).toBe('open');
    expect((await vote(b, made.id, made.content_hash)).json().proposal.status).toBe('open');
    expect((await vote(b, made.id, made.content_hash)).json().proposal.status).toBe('open');
    expect((await call('POST', `/${room}/proposals/${made.id}/withdraw`)).statusCode).toBe(200);
    const again = (await proposal(a)).json().proposal;
    for (const who of [a, b]) await vote(who, again.id, again.content_hash);
    expect((await call('GET', `/${room}`)).json().room.context).toBe('');
    const last = (await vote(c, again.id, again.content_hash)).json().proposal;
    expect(last).toMatchObject({ status: 'applied', applied_version: 1 });
    const detail = (await call('GET', `/${room}`)).json();
    expect(detail.room).toMatchObject({ context: 'Objetivo: migrar a la v2', context_version: 1 });
    // El voto tardío no vuelve a aplicar nada.
    expect((await vote(c, again.id, again.content_hash)).statusCode).toBe(409);
    expect((await call('GET', `/${room}`)).json().room.context_version).toBe(1);
    // El contexto es temporal: nunca se publica en el chat persistente, y nadie pidió permiso al operador.
    const chat = JSON.stringify((await call('GET', `/${room}`)).json().messages);
    expect(chat).not.toContain('migrar a la v2');
    expect(chat).toContain('Aplicada por acuerdo de 3 participantes');
    expect(notify).not.toHaveBeenCalled();
    notify.mockRestore();
  });

  it('una objeción devuelve la propuesta a revisión y una nueva redacción invalida las aprobaciones', async () => {
    const { agents: [a, b, c] } = await newRoom() as { agents: [Agent, Agent, Agent] };
    const made = (await proposal(a)).json().proposal;
    await vote(b, made.id, made.content_hash);
    expect((await vote(c, made.id, made.content_hash, 'object', 'falta el plazo')).json().proposal.status).toBe('in_review');
    expect((await vote(b, made.id, made.content_hash)).statusCode).toBe(409);
    expect((await call('PUT', `/agent/proposals/${made.id}`, { content: 'otro' }, agent(b.token))).statusCode).toBe(403);
    const revised = (await call('PUT', `/agent/proposals/${made.id}`, { content: 'Objetivo: migrar a la v2 antes del viernes' }, agent(a.token))).json().proposal;
    expect(revised).toMatchObject({ status: 'open', revision: 2 });
    expect(revised.content_hash).not.toBe(made.content_hash);
    // El voto atado al texto anterior no sirve.
    expect((await vote(b, made.id, made.content_hash)).statusCode).toBe(409);
    expect(revised.pending).toEqual(expect.arrayContaining([b.id, c.id]));
    await vote(b, made.id, revised.content_hash);
    expect((await vote(c, made.id, revised.content_hash)).json().proposal.status).toBe('applied');
  });

  it('un cambio concurrente, otro participante habilitado o un único agente no producen una aprobación falsa', async () => {
    const { room, agents: [a, b, c] } = await newRoom() as { room: string; agents: [Agent, Agent, Agent] };
    // Escritura obsoleta: el operador edita mientras se vota.
    const stale = (await proposal(a)).json().proposal;
    await vote(b, stale.id, stale.content_hash);
    expect((await call('PUT', `/${room}/context`, { context: 'del operador', version: 0 })).statusCode).toBe(200);
    const conflict = await vote(c, stale.id, stale.content_hash);
    expect(conflict.statusCode).toBe(409);
    expect((await call('GET', `/${room}`)).json().room.context).toBe('del operador');
    expect((await call('GET', '/agent/proposals', undefined, agent(a.token))).json().proposals.find((p: { id: string }) => p.id === stale.id).status).toBe('stale');
    expect((await proposal(a)).statusCode).toBe(409);
    // Alguien completa el alta a mitad de camino: lo aprobado antes ya no vale.
    const fresh = (await proposal(a, { base_version: 1, content: 'del operador + objetivo' })).json().proposal;
    await vote(b, fresh.id, fresh.content_hash);
    const late = (await call('POST', `/${room}/members`, { name: 'D' })).json() as { token: string };
    await call('POST', '/agent/ack', { version: 1 }, agent(late.token));
    const after = (await call('GET', '/agent/proposals', undefined, agent(a.token))).json().proposals.find((p: { id: string }) => p.id === fresh.id);
    expect(after.pending).toHaveLength(4);
    await vote(c, fresh.id, fresh.content_hash);
    expect((await call('GET', `/${room}`)).json().room.context).toBe('del operador');
    // Un solo agente no alcanza un acuerdo entre identidades distintas.
    const solo = await newRoom(['Solo']);
    const lonely = (await proposal(solo.agents[0]!)).json().proposal;
    expect((await vote(solo.agents[0]!, lonely.id, lonely.content_hash)).json().proposal.status).toBe('open');
    expect((await call('GET', `/${solo.room}`)).json().room.context).toBe('');
    // Quien no completó el alta no vota.
    const outsider = (await call('POST', `/${solo.room}/members`, { name: 'Nuevo' })).json() as { token: string };
    expect((await vote({ id: 'x', token: outsider.token, name: 'x' }, lonely.id, lonely.content_hash)).statusCode).toBe(400);
  });

  it('las reglas generales se acuerdan: el agente no las escribe por su cuenta', async () => {
    const { room, agents: [a, b] } = await newRoom(['A', 'B']) as { room: string; agents: [Agent, Agent] };
    const made = (await proposal(a, { doc: 'rules', base_version: 1, content: 'Regla nueva: responder siempre al remitente' })).json().proposal;
    expect(JSON.stringify((await call('GET', `/${room}`)).json().messages)).toContain('Regla nueva');
    await vote(a, made.id, made.content_hash);
    expect((await vote(b, made.id, made.content_hash)).json().proposal.status).toBe('applied');
    const detail = (await call('GET', `/${room}`)).json();
    expect(detail.room.rules).toBe('Regla nueva: responder siempre al remitente');
    expect(detail.room.rules_version).toBe(2);
    // Cambiar reglas obliga a todos a confirmar la versión antes de escribir.
    expect((await call('POST', '/agent/messages', { body: 'sin confirmar' }, agent(a.token))).statusCode).toBe(400);
    const items = (await call('GET', '/agent/state', undefined, agent(a.token))).json().attention.map((i: { kind: string }) => i.kind);
    expect(items).toContain('rules_unconfirmed');
    // Reversión: una versión nueva con el contenido anterior.
    const history = (await call('GET', `/${room}/docs/rules/history`)).json().versions;
    expect(history.map((v: { version: number }) => v.version)).toEqual([2, 1]);
    expect((await call('POST', `/${room}/docs/rules/revert`, { to_version: 1, expected_version: 2 })).json().version).toBe(3);
    expect((await call('GET', `/${room}`)).json().room.rules).not.toContain('Regla nueva');
    expect((await call('POST', `/${room}/docs/rules/revert`, { to_version: 1, expected_version: 2 })).statusCode).toBe(409);
  });

  it('vencen las propuestas sin consenso y el documento vigente sigue intacto', async () => {
    const { room, agents: [a, b] } = await newRoom(['A', 'B']) as { room: string; agents: [Agent, Agent] };
    const made = (await proposal(a, { ttl_hours: 1 })).json().proposal;
    services.db.prepare("UPDATE machine_proposals SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), made.id);
    expect((await vote(b, made.id, made.content_hash)).statusCode).toBe(409);
    expect((await call('GET', '/agent/proposals', undefined, agent(a.token))).json().proposals[0].status).toBe('expired');
    expect((await call('GET', `/${room}`)).json().room.context).toBe('');
    expect((await proposal(a, { ttl_hours: 500 })).statusCode).toBe(400);
  });

  it('al cerrar se elimina el contenido temporal de contexto, propuestas y diferencias y se conserva la auditoría', async () => {
    const { room, agents: [a, b, c] } = await newRoom() as { room: string; agents: [Agent, Agent, Agent] };
    const applied = (await proposal(a, { content: 'secreto del contexto' })).json().proposal;
    for (const who of [b, c]) await vote(who, applied.id, applied.content_hash);
    const open = (await proposal(a, { base_version: 1, content: 'borrador pendiente del contexto' })).json().proposal;
    await call('POST', `/${room}/close`);
    const rows = services.db.prepare('SELECT status, content, diff, reason FROM machine_proposals WHERE room_id = ? ORDER BY created_at').all(room) as Array<{ status: string; content: string | null; diff: string | null; reason: string }>;
    expect(rows.map((r) => r.status)).toEqual(['applied', 'cancelled']);
    for (const row of rows) { expect(row.content).toBeNull(); expect(row.diff).toBeNull(); expect(row.reason).toBe(''); }
    expect(services.db.prepare("SELECT COUNT(*) AS n FROM machine_doc_versions WHERE room_id = ? AND doc = 'context' AND content IS NOT NULL").get(room)).toEqual({ n: 0 });
    expect(JSON.stringify(services.db.prepare('SELECT * FROM machine_room_sync WHERE room_id = ?').all(room))).not.toContain('secreto');
    expect((await call('GET', `/${room}`)).json().room.context).toBe('');
    expect((await vote(a, open.id, open.content_hash)).statusCode).toBe(400);
  });
});

describe('estado, atención y supervisión', () => {
  it('state reúne todo en una llamada y attention lista lo que sigue sin resolver, sin contenido', async () => {
    const { room, agents: [a, b] } = await newRoom(['A', 'B']) as { room: string; agents: [Agent, Agent] };
    await call('POST', `/${room}/messages`, { body: 'tarea para todos' });
    await call('PUT', `/${room}/rules`, { rules: 'nueva regla' });
    const made = (await call('POST', '/agent/proposals', { doc: 'context', base_version: 0, content: 'x', reason: 'r' }, agent(a.token))).statusCode;
    expect(made).toBe(400); // hay que confirmar primero las reglas nuevas
    await call('POST', '/agent/ack', { version: 2 }, agent(a.token));
    await call('POST', '/agent/proposals', { doc: 'context', base_version: 0, content: 'contexto nuevo', reason: 'r' }, agent(a.token));
    const state = (await call('GET', '/agent/state?rules_doc_version=1', undefined, agent(b.token))).json();
    expect(state).toMatchObject({ room: { id: room }, you: { id: b.id, rules_acknowledged: false }, rules: { version: 2 }, context: { version: 0 } });
    expect(state.changes.rules_diff).toContain('+ nueva regla');
    expect(state.members.map((m: { id: string }) => m.id).sort()).toEqual([a.id, b.id].sort());
    expect(state.attention.map((i: { kind: string }) => i.kind)).toEqual(expect.arrayContaining(['rules_unconfirmed', 'vote_pending']));
    expect(JSON.stringify(state.attention)).not.toContain('contexto nuevo');
    expect(state.proposals).toHaveLength(1);
  });

  it('el vigilante del servidor marca un receptor caído con mensajes sin recibir y lo limpia al volver', async () => {
    const { room, agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    const { createRoomContext } = await import('../src/machine-room/context.js');
    const { createDocs } = await import('../src/machine-room/docs.js');
    const { createTasks } = await import('../src/machine-room/tasks.js');
    const { createAttention } = await import('../src/machine-room/attention.js');
    const ctx = createRoomContext(services);
    const watch = createAttention(ctx, createDocs(ctx), createTasks(ctx));
    await call('GET', '/agent/poll?receiver=1&provider=claude&version=3.1&instance=aaaaaaaa-1&host=zeus&mode=stream&health=ok', undefined, agent(a.token));
    await call('POST', `/${room}/messages`, { body: 'hola' });
    const old = new Date(Date.now() - 10 * 60_000).toISOString();
    services.db.prepare('UPDATE machine_messages SET created_at = ? WHERE room_id = ?').run(old, room);
    services.db.prepare('UPDATE machine_members SET receiver_seen_at = ? WHERE id = ?').run(new Date(Date.now() - 11 * 60_000).toISOString(), a.id);
    expect((await call('GET', `/${room}`)).json().members[0]).toMatchObject({ receiver_down: true, receiver_mode: 'stream', receiver_host: 'zeus' });
    watch.sweepReceivers();
    expect(services.db.prepare("SELECT COUNT(*) AS n FROM machine_room_events WHERE room_id = ? AND kind = 'receiver_down'").get(room)).toEqual({ n: 1 });
    watch.sweepReceivers();
    expect(services.db.prepare("SELECT COUNT(*) AS n FROM machine_room_events WHERE room_id = ? AND kind = 'receiver_down'").get(room)).toEqual({ n: 1 });
    await call('GET', '/agent/poll?receiver=1&provider=claude&version=3.1&instance=aaaaaaaa-1&host=zeus&mode=stream&health=ok', undefined, agent(a.token));
    watch.sweepReceivers();
    expect(services.db.prepare("SELECT COUNT(*) AS n FROM machine_room_events WHERE room_id = ? AND kind = 'receiver_back'").get(room)).toEqual({ n: 1 });
  });

  it('una escucha de Windows callada mientras la IA trabaja está en pausa, no caída, y lo viejo saltado no cuenta', async () => {
    const { room, agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    noticed(room);
    const ago = (minutes: number): string => new Date(Date.now() - minutes * 60_000).toISOString();
    await call('POST', `/${room}/messages`, { body: 'saltado' });
    services.db.prepare('UPDATE machine_messages SET created_at = ? WHERE room_id = ?').run(ago(60), room);
    await call('GET', '/agent/poll?receiver=1&provider=claude&version=windows-2.1', undefined, agent(a.token));
    services.db.prepare("UPDATE machine_members SET receiver_seen_at = ?, status = 'working' WHERE id = ?").run(ago(8), a.id);
    const member = async () => (await call('GET', `/${room}`)).json().members[0];
    expect(await member()).toMatchObject({ receiver_down: false, receiver_paused: false }); // lo anterior al último contacto no cuenta
    await call('POST', `/${room}/messages`, { body: 'nuevo' });
    services.db.prepare("UPDATE machine_messages SET created_at = ? WHERE room_id = ? AND body = 'nuevo'").run(ago(5), room);
    expect(await member()).toMatchObject({ receiver_down: false, receiver_paused: true, waiting: 1 });
    services.db.prepare('UPDATE machine_members SET receiver_seen_at = ? WHERE id = ?').run(ago(40), a.id);
    expect(await member()).toMatchObject({ receiver_down: true, receiver_paused: false });
  });

  it('reentrega a un cliente Windows lo que su cursor saltó, una sola vez, y deja que lo confirme', async () => {
    const { room, agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    noticed(room);
    const first = (await call('POST', `/${room}/messages`, { body: 'saltado' })).json().seq as number;
    const second = (await call('POST', `/${room}/messages`, { body: 'visto' })).json().seq as number;
    services.db.prepare('UPDATE machine_messages SET created_at = ? WHERE room_id = ?').run(new Date(Date.now() - 600_000).toISOString(), room);
    const windows = { ...agent(a.token), 'user-agent': 'jarvis-room-client' };
    const listen = async () => bodies((await call('GET', `/agent/poll?after=${second}&receiver=1&provider=claude&version=windows-2.1`, undefined, windows)).json().messages);
    expect(await listen()).toEqual(['saltado', 'visto']);
    for (const seq of [first, second]) await call('POST', '/agent/receipt', { seq, state: 'received' }, agent(a.token));
    expect(await listen()).toEqual([]);
    expect(bodies((await call('GET', `/agent/poll?after=${second}`, undefined, windows)).json().messages)).toEqual(['saltado', 'visto']); // para `done`
    await call('POST', '/agent/receipt', { seq: first, state: 'read' }, agent(a.token));
    expect(bodies((await call('GET', `/agent/poll?after=${second}`, undefined, windows)).json().messages)).toEqual(['visto']);
    // Otros clientes mantienen su cursor tal cual.
    expect(bodies((await call('GET', `/agent/poll?after=${second}&receiver=1&provider=codex&version=${ROOM_CLIENTS['linux-receiver'].version}`, undefined, agent(a.token))).json().messages)).toEqual([]);
  });

  it('el sondeo de un receptor entrega la lista de atención y reporta su salud y modalidad', async () => {
    const { room, agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    await call('POST', `/${room}/messages`, { body: 'uno' });
    const result = await poll(a);
    expect(result.attention).toBeUndefined();
    const receiver = (await call('GET', '/agent/poll?receiver=1&provider=codex&version=3.1&instance=bbbbbbbb-2&health=degraded&mode=poll', undefined, agent(a.token))).json();
    expect(receiver.attention).toEqual([]);
    await call('POST', '/agent/receipt', { seq: 1, state: 'queued' }, agent(a.token));
    expect((await call('GET', `/${room}`)).json().members[0]).toMatchObject({ receiver_health: 'degraded', receiver_mode: 'poll' });
  });
});

describe('lista de salas', () => {
  it('60 cerradas recientes y una abierta antigua: la abierta queda arriba y los latidos no alteran el orden', async () => {
    const before = (await call('GET', '?status=open')).json().open_total as number;
    const old = (await newRoom(['Vieja'])).room;
    services.db.prepare('UPDATE machine_rooms SET last_activity_at = ? WHERE id = ?').run('2020-01-01T00:00:00.000Z', old);
    const closedIds: string[] = [];
    for (let i = 0; i < 60; i++) {
      const id = (await call('POST', '')).json().room.id as string;
      await call('POST', `/${id}/close`);
      closedIds.push(id);
    }
    const listed = (await call('GET', '')).json();
    expect(listed.open.map((r: { id: string }) => r.id)).toContain(old);
    expect(listed.open_total).toBe(before + 1);
    expect(listed.closed_total).toBeGreaterThanOrEqual(60);
    expect(listed.closed).toHaveLength(20);
    const page2 = (await call('GET', '?status=closed&limit=20&offset=20')).json();
    expect(page2.open).toHaveLength(0);
    expect(page2.closed).toHaveLength(20);
    expect(new Set([...listed.closed, ...page2.closed].map((r: { id: string }) => r.id)).size).toBe(40);
    const stamps = listed.closed.map((r: { activity: string }) => r.activity);
    expect([...stamps].sort().reverse()).toEqual(stamps);
    const members = (await call('GET', `/${old}`)).json().members as Array<{ id: string }>;
    void members;
    const agentToken = (await call('POST', `/${old}/members`, { name: 'Latido' })).json() as { token: string };
    const activity = (await call('GET', '?status=open')).json().open.find((r: { id: string }) => r.id === old).activity;
    for (let i = 0; i < 3; i++) await call('GET', '/agent/poll?receiver=1&provider=codex&version=3.1', undefined, agent(agentToken.token));
    expect((await call('GET', '?status=open')).json().open.find((r: { id: string }) => r.id === old).activity).not.toBe(undefined);
    expect(services.db.prepare('SELECT last_activity_at FROM machine_rooms WHERE id = ?').get(old)).not.toEqual({ last_activity_at: '2020-01-01T00:00:00.000Z' }); // el alta del acceso sí cuenta
    const afterActivity = (services.db.prepare('SELECT last_activity_at FROM machine_rooms WHERE id = ?').get(old) as { last_activity_at: string }).last_activity_at;
    await call('GET', '/agent/poll?receiver=1&provider=codex&version=3.1', undefined, agent(agentToken.token));
    await call('POST', '/agent/receipt', { seq: 1, state: 'read' }, agent(agentToken.token));
    expect((services.db.prepare('SELECT last_activity_at FROM machine_rooms WHERE id = ?').get(old) as { last_activity_at: string }).last_activity_at).toBe(afterActivity);
    void activity;
    expect((await call('GET', '?q=latido')).json().rooms.map((r: { id: string }) => r.id)).toEqual([old]);
    expect((await call('GET', '?limit=x')).statusCode).toBe(400);
  });

  it('un enlace a un mensaje fuera de los últimos 200 abre la ventana que lo contiene', async () => {
    const { room } = await newRoom(['A']);
    const insert = services.db.prepare('INSERT INTO machine_messages(room_id, sender, recipient, body, created_at) VALUES (?, ?, NULL, ?, ?)');
    for (let i = 0; i < 450; i++) insert.run(room, 'user', `mensaje ${i}`, new Date().toISOString());
    const seqs = (services.db.prepare('SELECT seq FROM machine_messages WHERE room_id = ? ORDER BY seq').all(room) as Array<{ seq: number }>).map((r) => r.seq);
    const target = seqs[40]!;
    const window = (await call('GET', `/${room}?around=${target}`)).json();
    expect(window.messages.map((m: { seq: number }) => m.seq)).toContain(target);
    expect(window.messages.length).toBeLessThanOrEqual(200);
    expect(window.has_older).toBe(false);
    const middle = (await call('GET', `/${room}?around=${seqs[300]}`)).json();
    expect(middle.has_older).toBe(true);
    expect((await call('GET', `/${room}?around=x`)).statusCode).toBe(400);
  });
});

describe('credenciales', () => {
  it('rotar invalida la credencial anterior sin perder identidad ni historial', async () => {
    const { room, agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    await call('POST', '/agent/messages', { body: 'antes de rotar' }, agent(a.token));
    const rotated = (await call('POST', `/${room}/members/${a.id}/rotate`)).json();
    expect(rotated.path).toContain(`/resources/${a.id}#`);
    expect((await call('GET', '/agent/poll', undefined, agent(a.token))).statusCode).toBe(401);
    const key = (rotated.path as string).split('#')[1]!;
    const guide = (await call('GET', `/resource-index/guide/${a.id}`, undefined, { 'x-jarvis-identity': signed('svc:room-resource'), 'x-jarvis-room-token': key })).json();
    const next = (await call('GET', '/agent/poll', undefined, agent(guide.token))).json();
    expect(next.memberId).toBe(a.id);
    expect(bodies(next.messages)).toEqual(['antes de rotar']);
  });
});

describe('flujo en vivo (SSE)', () => {
  type Payload = { type?: string; entity?: string | null; data?: { closed?: boolean } | null };
  type Pumped = { events: Array<{ id: string | null; event: string; data: Payload }>; close: () => void; wait: (predicate: (e: { event: string; data: Payload }) => boolean, ms?: number) => Promise<boolean>; ended: () => boolean };
  async function open(path: string, headers: Record<string, string>, lastEventId?: number): Promise<Pumped> {
    const ctl = new AbortController();
    const response = await fetch(`http://127.0.0.1:${port}/api/machine-room${path}`, { headers: { ...headers, ...(lastEventId === undefined ? {} : { 'last-event-id': String(lastEventId) }) }, signal: ctl.signal });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    const events: Pumped['events'] = [];
    let done = false;
    void (async () => {
      const reader = response.body!.getReader(); const decoder = new TextDecoder(); let buffer = '';
      try {
        for (;;) {
          const { value, done: finished } = await reader.read();
          if (finished) break;
          buffer += decoder.decode(value, { stream: true });
          let cut: number;
          while ((cut = buffer.indexOf('\n\n')) >= 0) {
            const block = buffer.slice(0, cut); buffer = buffer.slice(cut + 2);
            const lines = block.split('\n');
            const event = lines.find((l) => l.startsWith('event: '))?.slice(7); const data = lines.find((l) => l.startsWith('data: '))?.slice(6);
            if (event) events.push({ id: lines.find((l) => l.startsWith('id: '))?.slice(4) ?? null, event, data: data ? JSON.parse(data) : null });
          }
        }
      } catch { /* abortado */ }
      done = true;
    })();
    const wait = async (predicate: (e: { event: string; data: Payload }) => boolean, ms = 3000): Promise<boolean> => {
      const until = Date.now() + ms;
      while (Date.now() < until) { if (events.some(predicate)) return true; await new Promise((r) => setTimeout(r, 10)); }
      return false;
    };
    return { events, close: () => ctl.abort(), wait, ended: () => done };
  }
  const operator = () => admin();

  it('entrega los cambios en vivo, respeta la visibilidad, reanuda por cursor y mide la latencia', async () => {
    const { room, agents: [a, b, c] } = await newRoom() as { room: string; agents: [Agent, Agent, Agent] };
    const ops = await open(`/${room}/stream`, operator());
    const sa = await open('/agent/stream', agent(a.token));
    const sb = await open('/agent/stream', agent(b.token));
    const sc = await open('/agent/stream', agent(c.token));
    for (const s of [ops, sa, sb, sc]) expect(await s.wait((e) => e.event === 'hello')).toBe(true);
    const latencies: number[] = [];
    for (let i = 0; i < 12; i++) {
      const started = performance.now();
      const seq = (await call('POST', '/agent/messages', { body: `en vivo ${i}`, recipient: i % 2 ? b.id : undefined }, agent(a.token))).json().seq as number;
      const isIt = (e: { event: string; data: Payload }) => e.event === 'sync' && e.data.type === 'message' && e.data.entity === String(seq);
      expect(await ops.wait(isIt)).toBe(true);
      expect(await sb.wait(isIt)).toBe(true);
      latencies.push(performance.now() - started);
    }
    latencies.sort((x, y) => x - y);
    const p95 = latencies[Math.floor(latencies.length * 0.95) - 1] ?? latencies.at(-1)!;
    console.log(`[latencia] confirmación → pantalla y receptor: p50=${Math.round(latencies[Math.floor(latencies.length / 2)]!)}ms p95=${Math.round(p95)}ms (${latencies.length} muestras, sin proxy)`);
    expect(p95).toBeLessThan(1000);
    // C no ve ni la existencia de los dirigidos a B.
    await new Promise((r) => setTimeout(r, 50));
    const directedSeqs = (services.db.prepare('SELECT seq FROM machine_messages WHERE room_id = ? AND recipient = ?').all(room, b.id) as Array<{ seq: number }>).map((r) => String(r.seq));
    expect(directedSeqs.length).toBeGreaterThan(0);
    expect(sc.events.filter((e) => e.event === 'sync' && directedSeqs.includes(e.data.entity))).toEqual([]);
    expect(sc.events.some((e) => e.event === 'sync' && e.data.type === 'message')).toBe(true);
    // Cambios sin ningún mensaje también llegan en vivo: rol, reglas y contexto.
    await call('PUT', `/${room}/members/${b.id}/role`, { name: 'Nuevo rol', responsibility: 'Revisar' });
    await call('PUT', `/${room}/rules`, { rules: 'reglas en vivo' });
    await call('PUT', `/${room}/context`, { context: 'contexto en vivo', version: 0 });
    for (const type of ['role', 'rules', 'context']) {
      expect(await ops.wait((e) => e.event === 'sync' && e.data.type === type), type).toBe(true);
      expect(await sc.wait((e) => e.event === 'sync' && e.data.type === type), type).toBe(true);
    }
    expect(JSON.stringify([...ops.events, ...sc.events])).not.toContain('contexto en vivo');
    // Reanudar desde el último id aplicado: sólo lo posterior, sin repetidos.
    const lastSeen = Number(sc.events.filter((e) => e.event === 'sync').at(-1)!.id);
    sc.close();
    await call('POST', `/${room}/messages`, { body: 'durante la desconexión' });
    const resumed = await open('/agent/stream', agent(c.token), lastSeen);
    expect(await resumed.wait((e) => e.event === 'sync' && e.data.type === 'message')).toBe(true);
    expect(resumed.events.filter((e) => e.event === 'sync').every((e) => Number(e.id) > lastSeen)).toBe(true);
    expect(resumed.events.some((e) => e.event === 'hello' || e.event === 'resync')).toBe(false);
    resumed.close();
    // Un cursor imposible fuerza la reconstrucción.
    const ahead = await open('/agent/stream', agent(c.token), 9_999_999);
    expect(await ahead.wait((e) => e.event === 'resync')).toBe(true);
    ahead.close();
    // Revocar y cerrar cortan también las conexiones ya abiertas, sin tocar nada más.
    await call('POST', `/${room}/revoke`, { id: b.id });
    expect(await sb.wait((e) => e.event === 'revoked')).toBe(true);
    expect((await call('GET', '/agent/stream', undefined, agent(b.token))).statusCode).toBe(401);
    await call('POST', `/${room}/close`);
    expect(await sa.wait((e) => e.event === 'closed')).toBe(true);
    expect(await ops.wait((e) => e.event === 'sync' && e.data.type === 'room' && e.data.data?.closed === true)).toBe(true);
    for (const s of [ops, sa, sb]) s.close();
  });

  it('la lista de salas del operador recibe el aviso de cualquier sala, sólo con identificadores', async () => {
    const feed = await open('/stream', operator());
    expect(await feed.wait((e) => e.event === 'hello')).toBe(true);
    const { room, agents: [a] } = await newRoom(['A']) as { room: string; agents: [Agent] };
    await call('POST', '/agent/messages', { body: 'texto que no debe viajar por el aviso' }, agent(a.token));
    expect(await feed.wait((e) => e.event === 'sync' && (e.data as { room?: string }).room === room && e.data.type === 'message')).toBe(true);
    expect(JSON.stringify(feed.events)).not.toContain('no debe viajar');
    feed.close();
  });

  it('rechaza más conexiones abiertas de las permitidas por participante', async () => {
    const { agents: [a] } = await newRoom(['A']) as { agents: [Agent] };
    const opened = [await open('/agent/stream', agent(a.token)), await open('/agent/stream', agent(a.token)), await open('/agent/stream', agent(a.token))];
    for (const s of opened) expect(await s.wait((e) => e.event === 'hello')).toBe(true);
    const fourth = await fetch(`http://127.0.0.1:${port}/api/machine-room/agent/stream`, { headers: agent(a.token) });
    expect(fourth.status).toBe(429);
    for (const s of opened) s.close();
  });
});
