/**
 * Las alertas: la bandeja, a quién suenan y lo que Jarvis cuenta por su cuenta.
 *
 * Lo que más importa fijar no es que se guarden, que es lo fácil, sino las decisiones que no se
 * ven cuando funcionan: que `low` no suene nunca, que un dispositivo dado de baja se olvide, que
 * por la API no se pueda firmar como `jarvis`, que un enlace no pueda ser `javascript:` y que la
 * salud avise de los **cambios** y no cada vez que mira.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { Health, Run } from '@jarvis/contracts';
import { migrate, openDatabase } from '../src/platform/db.js';
import { fixedClock } from '../src/platform/clock.js';
import { AlertService, deviceId } from '../src/alerts/service.js';
import { HealthWatch, runAlert } from '../src/alerts/watch.js';
import type { PushResult, PushTarget } from '../src/alerts/webpush.js';
import { buildServices } from '../src/services.js';
import { buildApp } from '../src/app.js';

const NOW = '2026-11-10T12:00:00.000Z';

function setup({ results = [] as Array<Partial<PushResult>>, apiPerMinute = 30 } = {}) {
  const db = openDatabase({ path: ':memory:', skipVersionCheck: true });
  migrate(db);
  const clock = fixedClock(NOW);
  const sent: Array<{ target: PushTarget; payload: Record<string, unknown>; urgency?: string }> = [];
  let call = 0;
  const alerts = new AlertService({
    db, clock, pushSubject: 'mailto:test@example.com', apiPerMinute, retentionDays: 30, maxStored: 5,
    sendPush: async (target, payload, options) => {
      sent.push({ target, payload: JSON.parse(payload.toString()) as Record<string, unknown>, ...(options.urgency ? { urgency: options.urgency } : {}) });
      const result = results[call] ?? {};
      call += 1;
      return { ok: true, status: 201, gone: false, error: null, ...result };
    },
  });
  return { db, clock, alerts, sent };
}

const subscription = (n: number, minImportance?: string) => ({
  endpoint: `https://push.example/device-${n}`,
  keys: { p256dh: 'B'.padEnd(87, 'A'), auth: 'abcdefghijklmnopqrstuv' },
  ...(minImportance ? { minImportance } : {}),
  label: `dispositivo ${n}`,
});

const api = { kind: 'api' as const, host: 'braian', app: 'claude-code' };

describe('la bandeja', () => {
  it('guarda, lista de lo más nuevo a lo más viejo y cuenta las no leídas con la más grave', () => {
    const { alerts, clock } = setup();
    alerts.record({ title: 'uno', importance: 'low', origin: api });
    clock.advance(1000);
    alerts.record({ title: 'dos', importance: 'high', origin: { kind: 'jarvis', host: 'zeus', app: 'salud' } });
    clock.advance(1000);
    alerts.record({ title: 'tres', origin: api });

    const list = alerts.list();
    expect(list.alerts.map((alert) => alert.title)).toEqual(['tres', 'dos', 'uno']);
    expect(list.alerts[0]?.importance).toBe('normal');
    expect(list.unread).toBe(3);
    expect(list.unreadTop).toBe('high');
    expect(list.hosts).toEqual(['braian', 'zeus']);
  });

  it('filtra por importancia, origen, máquina y no leídas, y pagina con before', () => {
    const { alerts, clock } = setup();
    const a = alerts.record({ title: 'a', importance: 'critical', origin: api });
    clock.advance(1000);
    alerts.record({ title: 'b', importance: 'normal', origin: { kind: 'jarvis', host: 'goro2', app: null } });
    clock.advance(1000);
    const c = alerts.record({ title: 'c', importance: 'high', origin: api });

    expect(alerts.list({ importance: ['high', 'critical'] }).alerts.map((x) => x.title)).toEqual(['c', 'a']);
    expect(alerts.list({ kind: 'jarvis' }).alerts.map((x) => x.title)).toEqual(['b']);
    expect(alerts.list({ host: 'braian' }).alerts.map((x) => x.title)).toEqual(['c', 'a']);
    expect(alerts.list({ before: c.createdAt }).alerts.map((x) => x.title)).toEqual(['b', 'a']);

    expect(alerts.markRead({ ids: [a.id] })).toBe(1);
    expect(alerts.list({ unreadOnly: true }).alerts.map((x) => x.title)).toEqual(['c', 'b']);
    expect(alerts.list().unreadTop).toBe('high');
    expect(alerts.markRead({ all: true })).toBe(2);
    expect(alerts.list()).toMatchObject({ unread: 0, unreadTop: null });
  });

  it('un enlace sólo puede ir a la consola o a una web', () => {
    const { alerts } = setup();
    expect(alerts.record({ title: 'x', link: '/runs/r1', origin: api }).link).toBe('/runs/r1');
    expect(alerts.record({ title: 'x', link: 'https://example.com/a', origin: api }).link).toBe('https://example.com/a');
    expect(() => alerts.record({ title: 'x', link: 'javascript:alert(1)', origin: api })).toThrow(/link/);
    expect(() => alerts.record({ title: 'x', link: '//evil.example/x', origin: api })).toThrow(/link/);
  });

  it('se queda con las más nuevas hasta el tope, y lo de hace más de 30 días se va', () => {
    const { alerts, clock } = setup();
    alerts.record({ title: 'vieja', origin: api });
    clock.advance(31 * 86_400_000);
    for (let i = 0; i < 6; i += 1) {
      alerts.record({ title: `n${i}`, origin: api });
      clock.advance(1000);
    }
    expect(alerts.list().alerts.map((x) => x.title)).toEqual(['n5', 'n4', 'n3', 'n2', 'n1']);
  });

  it('la API tiene tope por minuto', () => {
    const { alerts, clock } = setup({ apiPerMinute: 2 });
    alerts.takeApiSlot();
    alerts.takeApiSlot();
    expect(() => alerts.takeApiSlot()).toThrow(/more than 2/);
    clock.advance(61_000);
    expect(() => alerts.takeApiSlot()).not.toThrow();
  });
});

describe('a quién suena', () => {
  it('low no suena; el resto va a quien lo quiere según su mínimo, con la urgencia adecuada', async () => {
    const { alerts, sent } = setup();
    alerts.subscribe('u1', subscription(1));
    alerts.subscribe('u1', subscription(2, 'high'));

    expect((await alerts.create({ title: 'baja', importance: 'low', origin: api })).pushedTo).toBe(0);
    expect(sent).toHaveLength(0);

    expect((await alerts.create({ title: 'normal', origin: api })).pushedTo).toBe(1);
    expect(sent.map((s) => s.target.endpoint)).toEqual(['https://push.example/device-1']);

    const critical = await alerts.create({ title: 'grave', importance: 'critical', link: '/health', origin: api });
    expect(critical.pushedTo).toBe(2);
    expect(sent.at(-1)?.urgency).toBe('high');
    expect(sent.at(-1)?.payload).toMatchObject({ id: critical.id, title: 'grave', importance: 'critical', link: '/health', origin: api });
    expect(alerts.list().alerts[0]?.pushedTo).toBe(2);
  });

  it('un dispositivo dado de baja (410) se olvida; uno que falla se queda con el error', async () => {
    const { alerts } = setup({ results: [{ ok: false, status: 410, gone: true, error: '410' }, { ok: false, status: 500, error: '500 boom' }] });
    alerts.subscribe('u1', subscription(1));
    alerts.subscribe('u1', subscription(2));

    expect((await alerts.create({ title: 'x', origin: api })).pushedTo).toBe(0);
    const devices = alerts.pushStatus().devices;
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({ id: deviceId('https://push.example/device-2'), lastError: '500 boom', service: 'push.example' });
  });

  it('suscribirse otra vez actualiza el mínimo sin duplicar, y se puede quitar por id', () => {
    const { alerts } = setup();
    alerts.subscribe('u1', subscription(1));
    const again = alerts.subscribe('u1', subscription(1, 'critical'));
    expect(alerts.pushStatus().devices).toHaveLength(1);
    expect(again.minImportance).toBe('critical');
    expect(alerts.unsubscribe({ id: again.id })).toBe(true);
    expect(alerts.pushStatus().devices).toHaveLength(0);
  });

  it('genera el par VAPID una vez y lo conserva', () => {
    const { alerts, db } = setup();
    const first = alerts.pushStatus().publicKey;
    const again = new AlertService({ db, clock: fixedClock(NOW), pushSubject: 'mailto:x@y.es', apiPerMinute: 1, retentionDays: 1, maxStored: 1 });
    expect(again.pushStatus().publicKey).toBe(first);
    expect(Buffer.from(first, 'base64url')).toHaveLength(65);
  });
});

describe('lo que cuenta Jarvis', () => {
  const run = (patch: Partial<Run>): Run => ({
    id: 'r1', workspaceId: 'w1', provider: 'claude', executionHost: 'goro2', status: 'completed',
    promptPreview: 'arregla el login', resultSummary: 'Hecho: 3 ficheros', errorMessage: null, errorCode: null,
    ...patch,
  }) as Run;

  it('un trabajo avisa con lo que se pidió en ese turno, dónde y cuánto tardó, y lleva a la conversación', async () => {
    const { alerts } = setup();
    runAlert(run({ startedAt: '2026-11-10T11:48:00.000Z', finishedAt: '2026-11-10T12:00:00.000Z', model: 'opus' }), 'Login roto', alerts);
    runAlert(run({ id: 'r2', status: 'failed', errorMessage: 'exit 1' }), null, alerts);
    runAlert(run({ id: 'r3', status: 'cancelled' }), null, alerts);
    await alerts.settle();

    const [cancelled, failed, done] = alerts.list().alerts;
    expect(done).toMatchObject({ title: 'Terminó: arregla el login', importance: 'normal', link: '/w/w1', key: 'run:r1',
      origin: { kind: 'jarvis', host: 'goro2', app: 'runs/claude' },
      actions: [{ label: 'Abrir conversación', href: '/w/w1' }, { label: 'Detalle del trabajo', href: '/runs/r1' }] });
    expect(done?.body).toBe('Hecho: 3 ficheros\ngoro2 · claude (opus) · 12 min');
    expect(done?.detail).toContain('**Conversación:** Login roto');
    expect(done?.detail).toContain('Hecho: 3 ficheros');
    expect(failed).toMatchObject({ title: 'Falló: arregla el login', importance: 'high' });
    expect(failed?.body).toContain('exit 1');
    expect(cancelled).toMatchObject({ importance: 'low' });
  });

  it('un trabajo que espera tu respuesta avisa en alto, y al terminar la misma alerta pasa a «terminó»', async () => {
    const { alerts } = setup();
    runAlert(run({ status: 'waiting' }), null, alerts, undefined, '<system-reminder>x</system-reminder>arregla el login', 'waiting');
    await alerts.settle();
    expect(alerts.list().alerts).toEqual([expect.objectContaining({ title: 'Espera tu respuesta: arregla el login', importance: 'high' })]);
    runAlert(run({}), null, alerts);
    await alerts.settle();
    const [only] = alerts.list().alerts;
    expect(alerts.list().alerts).toHaveLength(1);
    expect(only).toMatchObject({ title: 'Terminó: arregla el login', importance: 'normal', revision: 2 });
  });

  it('la salud avisa al confirmar un cambio, no en la primera vuelta ni por un fallo suelto', async () => {
    const { alerts } = setup();
    let hostStatus: 'ok' | 'failed' = 'failed';
    const health = (): Promise<Health> => Promise.resolve({
      status: 'ok', service: 'jarvis-core', version: 't', at: NOW,
      checks: { 'ssh:goro2': { status: hostStatus, message: 'timeout' }, database: { status: 'ok' } },
    });
    const watch = new HealthWatch({ snapshot: health, alerts, host: 'zeus', intervalMs: 0 });

    await watch.tick(); // aprende: goro2 ya estaba caído al arrancar
    await watch.tick();
    expect(alerts.list().alerts).toHaveLength(0);

    hostStatus = 'ok';
    await watch.tick(); // una vez bien: todavía no
    expect(alerts.list().alerts).toHaveLength(0);
    await watch.tick();
    expect(alerts.list().alerts[0]).toMatchObject({ title: 'goro2 vuelve a responder', importance: 'low' });

    hostStatus = 'failed';
    await watch.tick();
    await watch.tick();
    await watch.tick();
    await alerts.settle();
    // Una sola alerta por comprobación: la caída y la vuelta son la misma, que va cambiando.
    const titles = alerts.list().alerts.map((a) => `${a.importance}:${a.title}`);
    expect(titles).toEqual(['high:goro2 no responde']);
    expect(alerts.list().alerts[0]).toMatchObject({ origin: { kind: 'jarvis', host: 'zeus', app: 'salud' }, key: 'health:ssh:goro2', count: 2,
      actions: [{ label: 'Ver salud', href: '/health' }] });
    expect(alerts.list().alerts[0]?.detail).toContain('timeout');
    hostStatus = 'ok';
    await watch.tick();
    await watch.tick();
    await alerts.settle();
    expect(alerts.list().alerts.map((a) => `${a.importance}:${a.title}`)).toEqual([expect.stringMatching(/^low:goro2 vuelve a responder \(estuvo mal \d+ s\)$/)]);
  });
});

describe('las rutas', () => {
  let close: (() => void) | null = null;
  afterEach(() => { close?.(); close = null; });

  function app() {
    const db = openDatabase({ path: ':memory:', skipVersionCheck: true });
    const services = buildServices({ db, config: { alertsHealthWatchMs: 0 } });
    close = () => services.close();
    return buildApp({ services, trustAllIdentities: true });
  }

  it('por la API el origen es siempre api, con la máquina declarada y la IP que vio el gateway', async () => {
    const server = app();
    const created = await server.inject({
      method: 'POST', url: '/api/alerts',
      headers: { 'x-jarvis-client-ip': '192.168.1.42' },
      payload: { title: 'Backup hecho', importance: 'high', host: 'braian', app: 'backup', link: '/health' },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ title: 'Backup hecho', importance: 'high', origin: { kind: 'api', host: 'braian', app: 'backup' }, pushedTo: 0 });

    // Sin máquina declarada, la IP la sustituye; y `kind` no se puede declarar.
    const anonymous = await server.inject({ method: 'POST', url: '/api/alerts', headers: { 'x-jarvis-client-ip': '10.0.0.9' }, payload: { title: 'x' } });
    expect(anonymous.json()).toMatchObject({ origin: { kind: 'api', host: '10.0.0.9', app: null } });
    const forged = await server.inject({ method: 'POST', url: '/api/alerts', payload: { title: 'x', kind: 'jarvis' } });
    expect(forged.statusCode).toBe(400);
    const empty = await server.inject({ method: 'POST', url: '/api/alerts', payload: { title: '' } });
    expect(empty.statusCode).toBe(400);
    const badLevel = await server.inject({ method: 'POST', url: '/api/alerts', payload: { title: 'x', importance: 'urgente' } });
    expect(badLevel.statusCode).toBe(400);

    const list = await server.inject({ method: 'GET', url: '/api/alerts?importance=high' });
    expect(list.json<{ alerts: Array<{ title: string }>; unread: number }>()).toMatchObject({ unread: 2, alerts: [{ title: 'Backup hecho' }] });
    const id = (created.json() as { id: string }).id;
    expect((await server.inject({ method: 'POST', url: '/api/alerts/read', payload: { ids: [id] } })).json()).toEqual({ updated: 1 });
    expect((await server.inject({ method: 'DELETE', url: `/api/alerts/${id}` })).statusCode).toBe(204);
    expect((await server.inject({ method: 'DELETE', url: `/api/alerts/${id}` })).statusCode).toBe(404);
  });

  it('expone la clave pública y registra dispositivos', async () => {
    const server = app();
    const status = await server.inject({ method: 'GET', url: '/api/alerts/push' });
    expect(status.json<{ publicKey: string }>().publicKey).toMatch(/^[A-Za-z0-9_-]{87}$/);
    const device = await server.inject({ method: 'POST', url: '/api/alerts/push/subscriptions', payload: subscription(1) });
    expect(device.statusCode).toBe(201);
    const bad = await server.inject({ method: 'POST', url: '/api/alerts/push/subscriptions', payload: { endpoint: 'http://no-https', keys: {} } });
    expect(bad.statusCode).toBe(400);
    expect((await server.inject({ method: 'POST', url: '/api/alerts/push/unsubscribe', payload: { endpoint: subscription(1).endpoint } })).statusCode).toBe(204);
    expect((await server.inject({ method: 'GET', url: '/api/alerts/push' })).json<{ devices: unknown[] }>().devices).toEqual([]);
  });
});

describe('alertas más ricas y vivas', () => {
  it('detalle, acciones y destino con cualquiera de sus tres nombres; nada que no sea la consola o http(s)', () => {
    const { alerts } = setup();
    const made = alerts.record({ title: 'Despliegue', detail: '## Cambios\n- uno', actions: [{ label: 'Ver', href: '/health' }, { label: 'Docs', href: 'https://example.com/x' }], origin: api });
    expect(alerts.get(made.id)).toMatchObject({ detail: '## Cambios\n- uno', actions: [{ label: 'Ver', href: '/health' }, { label: 'Docs', href: 'https://example.com/x' }], revision: 1, count: 1 });
    expect(() => alerts.record({ title: 'x', actions: [{ label: 'mal', href: 'javascript:alert(1)' }], origin: api })).toThrow();
  });

  it('la misma clave actualiza la misma alerta y la vuelve a dejar sin leer; sin clave, lo repetido se agrupa', () => {
    const { alerts } = setup();
    const first = alerts.save({ title: 'Migración 1/3', key: 'deploy:42', detail: 'paso 1', origin: api });
    alerts.markRead({ ids: [first.alert.id] });
    const second = alerts.save({ title: 'Migración 2/3', key: 'deploy:42', origin: api });
    expect(second).toMatchObject({ mode: 'updated', alert: { id: first.alert.id, title: 'Migración 2/3', detail: 'paso 1', revision: 2, readAt: null } });
    // Una clave de la API no puede apoderarse de una alerta de Jarvis.
    alerts.save({ title: 'de jarvis', key: 'shared', origin: { kind: 'jarvis', host: 'zeus', app: 'core' } });
    expect(alerts.save({ title: 'de la api', key: 'shared', origin: api }).mode).toBe('created');

    const a = alerts.save({ title: 'Disco casi lleno', body: '91%', importance: 'normal', origin: api });
    const b = alerts.save({ title: 'Disco casi lleno', body: '93%', importance: 'high', origin: api });
    expect(b).toMatchObject({ mode: 'coalesced', alert: { id: a.alert.id, body: '93%', count: 2, importance: 'high' } });
    alerts.markRead({ ids: [a.alert.id] });
    expect(alerts.save({ title: 'Disco casi lleno', origin: api }).mode).toBe('created'); // leída: empieza otra
    expect(alerts.save({ title: 'Disco casi lleno', origin: api, coalesce: false }).mode).toBe('created');
  });

  it('una actualización reemplaza la notificación; sólo vuelve a sonar si es un hecho nuevo o sube de importancia', async () => {
    const { alerts, sent } = setup();
    alerts.subscribe('braian', subscription(1));
    await alerts.create({ title: 'Build', key: 'b1', importance: 'high', origin: api });
    await alerts.create({ title: 'Build verde', key: 'b1', importance: 'low', origin: api, quiet: true });
    await alerts.create({ title: 'Repetido', importance: 'normal', origin: api });
    await alerts.create({ title: 'Repetido', importance: 'normal', origin: api });
    await alerts.create({ title: 'Callada', origin: api, notify: false });
    expect(sent.map((s) => [s.payload['title'], s.payload['replace'] ?? false, s.payload['renotify'] ?? null])).toEqual([
      ['Build', false, null],
      ['Build verde', true, false], // baja a low pero llega igual, para reemplazar la anterior en silencio
      ['Repetido', false, null],
      ['Repetido', true, false],
    ]);
    expect(sent[3]?.payload['count']).toBe(2);
  });

  it('editar: por la API sólo lo suyo; añadir al detalle conserva lo último; buscar y ordenar por el último movimiento', async () => {
    const { alerts, clock } = setup();
    const mine = alerts.record({ title: 'Tarea larga', detail: 'inicio', origin: api });
    const jarvis = alerts.record({ title: 'De Jarvis', origin: { kind: 'jarvis', host: 'zeus', app: 'core' } });
    await expect(alerts.update(jarvis.id, { title: 'x' }, { api: true })).rejects.toThrow(/only edit/);
    clock.advance(5 * 60_000);
    const edited = await alerts.update(mine.id, { appendDetail: 'paso 2', href: '/runs/r9' }, { api: true });
    expect(edited).toMatchObject({ detail: 'inicio\n\npaso 2', link: '/runs/r9', revision: 2 });
    await expect(alerts.update(mine.id, { link: '/a', href: '/b' }, { api: true })).rejects.toThrow(/different places/);
    expect(alerts.list({ q: 'paso 2' }).alerts.map((a) => a.id)).toEqual([mine.id]);
    expect(alerts.list({ q: '100%_' }).alerts).toEqual([]);
    alerts.markRead({ ids: [jarvis.id] });
    expect(alerts.clearRead()).toBe(1);
    expect(alerts.get(jarvis.id)).toBeNull();
  });
});

describe('las rutas nuevas', () => {
  let close: (() => void) | null = null;
  afterEach(() => { close?.(); close = null; });
  it('201 al crear, 200 al actualizar por clave; PATCH, GET por id y borrar las leídas', async () => {
    const db = openDatabase({ path: ':memory:', skipVersionCheck: true });
    const services = buildServices({ db, config: { alertsHealthWatchMs: 0 } });
    close = () => services.close();
    const server = buildApp({ services, trustAllIdentities: true });
    const created = await server.inject({ method: 'POST', url: '/api/alerts', payload: { title: 'Progreso', key: 'job:1', redirect: 'https://example.com', detail: 'a' } });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ link: 'https://example.com/', mode: 'created' });
    const again = await server.inject({ method: 'POST', url: '/api/alerts', payload: { title: 'Progreso 2', key: 'job:1' } });
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ mode: 'updated', revision: 2, detail: 'a' });
    const id = (created.json() as { id: string }).id;
    const patched = await server.inject({ method: 'PATCH', url: `/api/alerts/${id}`, payload: { appendDetail: 'b', importance: 'high' } });
    expect(patched.json()).toMatchObject({ detail: 'a\n\nb', importance: 'high' });
    expect((await server.inject({ method: 'PATCH', url: `/api/alerts/${id}`, payload: { nope: 1 } })).statusCode).toBe(400);
    expect((await server.inject({ method: 'GET', url: `/api/alerts/${id}` })).json()).toMatchObject({ id, title: 'Progreso 2' });
    expect((await server.inject({ method: 'GET', url: '/api/alerts/alnope' })).statusCode).toBe(404);
    await server.inject({ method: 'POST', url: '/api/alerts/read', payload: { all: true } });
    expect((await server.inject({ method: 'POST', url: '/api/alerts/clear', payload: {} })).json()).toEqual({ removed: 1 });
  });
});
