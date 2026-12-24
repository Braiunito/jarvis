/** Una conversación ya leída se enseña al momento, y nunca haciéndose pasar por la de ahora. */
import { JarvisError } from '@jarvis/contracts';
import { describe, expect, it } from 'vitest';
import { rowToSummary } from '../src/sessions/index-client.js';
import { SessionService } from '../src/sessions/service.js';
import { TranscriptCache } from '../src/sessions/transcript-cache.js';

const said = (text: string) => ({ messages: [{ text }] });
const ref = { host: 'otra', provider: 'claude' as const, sessionId: 's1' };

function service(read: () => Promise<string>) {
  let asked = 0;
  let minute = 0;
  const sessions = new SessionService({
    index: { transcript: async () => { asked += 1; return { messages: [{ role: 'user', at: null, text: await read() }], truncated: false, messageCount: 1, preview: null, empty: false, model: null, effort: null }; } },
    workspaces: { findByRef: () => null },
    clock: { nowIso: () => `2026-01-01T00:0${minute++}:00.000Z`, nowMs: () => 0 },
    bastionHost: 'bastion',
  } as unknown as ConstructorParameters<typeof SessionService>[0]);
  return { sessions, asked: () => asked };
}

describe('TranscriptCache', () => {
  it('guarda lo último leído y echa lo que hace más que no se usa', async () => {
    const cache = new TranscriptCache<ReturnType<typeof said>>({ max: 4000, now: () => 'ahora' });
    for (const key of ['a', 'b', 'c']) await cache.read(key, async () => said(key.repeat(700)));
    cache.get('a');
    for (const key of ['d', 'e']) await cache.read(key, async () => said(key.repeat(700)));
    expect(['a', 'b', 'c', 'd', 'e'].filter((key) => cache.get(key))).toEqual(['a', 'c', 'd', 'e']);
    // Una enorme no entra: echaría a las demás.
    await cache.read('f', async () => said('f'.repeat(3000)));
    expect(cache.get('f')).toBeNull();
    expect(cache.get('a')).toMatchObject({ at: 'ahora' });
  });

  it('dos pantallas a la vez leen una sola vez, y un fallo no se guarda', async () => {
    const cache = new TranscriptCache<ReturnType<typeof said>>({ now: () => 'ahora' });
    let reads = 0;
    const load = async () => { reads += 1; await Promise.resolve(); return said('x'); };
    await Promise.all([cache.read('a', load), cache.read('a', load)]);
    expect(reads).toBe(1);
    await expect(cache.read('b', async () => { throw new Error('sin red'); })).rejects.toThrow('sin red');
    expect(cache.get('b')).toBeNull();
    await cache.read('b', load);
    expect(cache.get('b')).not.toBeNull();
  });
});

describe('la conversación de una sesión', () => {
  it('sin pedirlo, siempre se lee; pidiéndolo, sale la última y dice de cuándo es', async () => {
    let now = 'primera';
    const { sessions, asked } = service(async () => now);
    expect((await sessions.transcript(ref, { last: 40, cached: true })).cachedAt).toBeUndefined();
    now = 'segunda';
    expect(await sessions.transcript(ref, { last: 40, cached: true })).toMatchObject({ messages: [{ text: 'primera' }], cachedAt: '2026-01-01T00:00:00.000Z' });
    expect(asked()).toBe(1);
    const fresh = await sessions.transcript(ref, { last: 40 });
    expect(fresh.messages[0]!.text).toBe('segunda');
    expect(fresh).not.toHaveProperty('cachedAt');
    expect((await sessions.transcript(ref, { last: 40, cached: true })).messages[0]!.text).toBe('segunda');
    // Pedir más historia es otra lectura.
    expect((await sessions.transcript(ref, { last: 160, cached: true })).cachedAt).toBeUndefined();
  });

  it('si su máquina no contesta se conserva; si ya no existe, se olvida', async () => {
    let fail: Error | null = null;
    const { sessions } = service(async () => { if (fail) throw fail; return 'hola'; });
    await sessions.transcript(ref, { last: 40 });
    fail = new Error('ssh: timeout');
    await expect(sessions.transcript(ref, { last: 40 })).rejects.toThrow();
    expect((await sessions.transcript(ref, { last: 40, cached: true })).messages[0]!.text).toBe('hola');
    fail = new JarvisError('NOT_FOUND', 'the index does not know session s1');
    await expect(sessions.transcript(ref, { last: 40 })).rejects.toThrow();
    await expect(sessions.transcript(ref, { last: 40, cached: true })).rejects.toThrow();
  });

  it('dejarla leída de antemano nunca lanza', async () => {
    const { sessions } = service(async () => { throw new Error('caída'); });
    sessions.warm(ref);
    await new Promise((resolve) => { setTimeout(resolve, 5); });
  });
});

describe('la fila de una sesión', () => {
  const row = { host: 'otra', provider: 'codex', session_id: 's1', title: '', preview: '', user_messages: 1, assistant_messages: 1, user_text_messages: 1, model: '' };

  it('no lleva lo que la herramienta puso delante, ni entero ni cortado', () => {
    const summary = rowToSummary({ ...row, title: '<environment_context> <cwd>/srv/app</cwd> <file', preview: 'arregla el pool <jarvis_canvas_instruct' } as unknown as Parameters<typeof rowToSummary>[0], 'bastion');
    expect(summary.title).toBeNull();
    expect(summary.preview).toBe('arregla el pool');
  });
});
