/** El modo efímero: qué se manda a cada CLI, qué se acepta del navegador y cuánto dura la respuesta. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QUICK_MAX_CHARS } from '@jarvis/contracts';
import { oneShot, withChat } from '../src/ai/engines.js';
import { nowIn, QUICK_TTL, quickPrompt, readQuick, startQuick } from '../src/ai/quick.js';
import { AiService, type AiServiceDeps } from '../src/ai/service.js';

afterEach(() => { vi.useRealTimers(); });

describe('una charla sin rastro', () => {
  it('sigue sin guardar la sesión, y sólo gana buscar en internet', () => {
    const claude = oneShot('claude', 'haiku', 'Sé breve').argv;
    expect(claude).toEqual(expect.arrayContaining(['--no-session-persistence', '--strict-mcp-config']));
    expect(claude[claude.indexOf('--tools') + 1]).toBe('WebSearch');
    expect(claude[claude.indexOf('--allowedTools') + 1]).toBe('WebSearch');
    expect(claude[claude.indexOf('--system-prompt') + 1]).toBe('Sé breve');
    const codex = oneShot('codex', '', 'Sé breve').argv;
    expect(codex).toEqual(expect.arrayContaining(['--ephemeral', 'read-only', 'shell_tool', 'web_search="live"']));
    expect(oneShot('codex').argv).toContain('web_search="disabled"');
  });

  it('OpenCode trabaja sobre una copia en memoria que se tira, y su base no se entera', () => {
    const { argv, env } = oneShot('opencode', 'casa/modelo; rm -rf x', 'Sé breve');
    expect(argv[2]).toContain('mktemp -d /dev/shm/');
    expect(argv[2]).toContain(`trap 'rm -rf "$box"' EXIT`);
    expect(argv[2]).toContain('OPENCODE_DB="$box/opencode.db"');
    expect(argv[2]).not.toContain('casa/modelo');
    expect(argv[5]).toContain('mode=ro');
    expect(JSON.parse(env['OPENCODE_CONFIG_CONTENT']!)).toEqual({ permission: { '*': 'deny' } });
  });

  it('las instrucciones van con el mensaje donde la CLI no tiene dónde ponerlas', () => {
    expect(withChat('claude', 'hola', 'Sé breve')).toBe('hola');
    expect(withChat('codex', 'hola', 'Sé breve')).toContain('Sé breve');
    expect(withChat('opencode', 'hola')).toBe('hola');
  });

  it('manda lo hablado, y de una charla larga olvida el principio', () => {
    expect(quickPrompt([{ role: 'user', text: 'hola' }])).toBe('hola');
    const prompt = quickPrompt([{ role: 'user', text: `viejo ${'x'.repeat(39_000)}` }, { role: 'assistant', text: `medio ${'y'.repeat(2_000)}` }, { role: 'user', text: '¿y ahora?' }]);
    expect(prompt).not.toContain('viejo');
    expect(prompt).toContain('Tú: medio');
    expect(prompt.endsWith('¿y ahora?')).toBe(true);
  });

  it('no acepta cualquier cosa', () => {
    for (const bad of [undefined, [], [{ role: 'user', text: ' ' }], [{ role: 'system', text: 'x' }], [null], [{ role: 'assistant', text: 'x' }], [{ role: 'user', text: 'x'.repeat(QUICK_MAX_CHARS + 1) }]]) {
      expect(() => readQuick(bad)).toThrow();
    }
  });

  it('la hora es la de quien pregunta, y una zona inventada no rompe nada', () => {
    const date = new Date('2026-12-25T01:30:00Z');
    expect(nowIn('America/Argentina/Buenos_Aires', date)).toContain('24 de diciembre');
    expect(nowIn('Europe/Madrid', date)).toContain('25 de diciembre');
    expect(nowIn('No/Existe', date)).toContain('2026');
  });

  it('la respuesta caduca sola, y sólo su dueño la olvida antes', () => {
    vi.useFakeTimers();
    const ai = new AiService({ clock: { nowMs: () => Date.now() } } as unknown as AiServiceDeps);
    ai.ask = () => new Promise(() => {});
    const start = (): string => startQuick(ai, 'ana', { engine: 'auto', messages: [{ role: 'user', text: 'hola' }], timeZone: undefined });
    const first = start();
    ai.forget(first, 'otra');
    expect(() => ai.job(first, 'otra')).toThrow();
    expect(ai.job(first, 'ana').kind).toBe('quick');
    ai.forget(first, 'ana');
    expect(() => ai.job(first, 'ana')).toThrow();
    const second = start();
    vi.advanceTimersByTime(QUICK_TTL + 1);
    expect(() => ai.job(second, 'ana')).toThrow();
  });
});
