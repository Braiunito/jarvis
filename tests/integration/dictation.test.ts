/** El dictado de punta a punta en el core: entra audio, sale texto, y sin servicio no se ofrece. */
import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeSessionIndex, fakeSshPath, startFakeDictation, type FakeDictation } from '@jarvis/testkit';
import { buildApp } from '../../apps/core/src/app.js';
import { openDatabase } from '../../apps/core/src/platform/db.js';
import { buildServices, type CoreServices } from '../../apps/core/src/services.js';

let fake: FakeDictation;
let services: CoreServices;
let app: FastifyInstance;

async function boot(dictationUrl: string): Promise<void> {
  services = buildServices({ db: openDatabase({ path: ':memory:' }), index: new FakeSessionIndex([]) as never, config: { hosts: ['bastion'], bastionHost: 'bastion', sshCommand: fakeSshPath(), knownHostsFile: '', dictationUrl } });
  app = buildApp({ services, trustAllIdentities: true });
  await app.ready();
}
const tone = (hz: number, seconds: number): Buffer => {
  const pcm = Buffer.alloc(Math.round(seconds * 16_000) * 2);
  for (let at = 0; at < pcm.length / 2; at += 1) pcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * hz * at) / 16_000) * 9000), at * 2);
  return pcm;
};
const say = (payload: Buffer, type = 'application/octet-stream') => app.inject({ method: 'POST', url: '/api/dictation', headers: { 'content-type': type }, payload });

beforeEach(async () => { fake = await startFakeDictation(); });
afterEach(async () => { await app.close(); services.close(); await fake.close(); });

describe('dictado', () => {
  it('se ofrece, se calienta y devuelve lo que oye, byte a byte', async () => {
    await boot(`${fake.url}/`);
    expect((await app.inject('/api/dictation')).json()).toEqual({ available: true });
    expect((await app.inject({ method: 'POST', url: '/api/dictation/warm' })).statusCode).toBe(202);
    expect(fake.warmed()).toBe(1);
    const answer = await say(tone(700, 1.25));
    expect(answer.statusCode).toBe(200);
    expect(answer.json()).toEqual({ text: 'tono de 700' });
    expect(fake.heard).toEqual([1.25]);
    expect((await say(Buffer.alloc(16_000))).json()).toEqual({ text: '' });
  });

  it('rechaza lo que no es una frase sin molestar al modelo', async () => {
    await boot(fake.url);
    expect((await say(Buffer.alloc(0))).statusCode).toBe(400);
    expect((await say(Buffer.alloc(1001))).statusCode).toBe(400);
    expect((await say(Buffer.from('{}'), 'application/json')).statusCode).toBe(400);
    const long = await say(Buffer.alloc(31 * 32_000));
    expect([long.statusCode, long.json().error.code, long.json().error.retryable]).toEqual([413, 'PAYLOAD_TOO_LARGE', false]);
    expect(fake.heard).toEqual([]);
  });

  it('si el servicio falla o no está, lo dice y se puede repetir', async () => {
    await boot(fake.url);
    fake.fail(1);
    const failed = await say(tone(500, 1));
    expect([failed.statusCode, failed.json().error.retryable]).toEqual([502, true]);
    expect((await say(tone(500, 1))).json()).toEqual({ text: 'tono de 500' });
    await fake.close();
    const gone = await say(tone(500, 1));
    expect(gone.json().error).toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', message: 'El dictado no contesta.', retryable: true });
  });

  it('sin configurar no se ofrece', async () => {
    await boot('');
    expect((await app.inject('/api/dictation')).json()).toEqual({ available: false });
    expect((await say(tone(500, 1))).json().error).toMatchObject({ code: 'UPSTREAM_UNAVAILABLE', retryable: false });
  });
});
