/**
 * Contratos ADAPT-*: cómo se invoca cada CLI y cómo se normaliza su salida.
 *
 * Los transcripts vienen de las CLIs instaladas, no de la imaginación: si un proveedor cambia su
 * formato, esto falla en CI antes de que el normalizador empiece a producir basura.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { getAdapter } from '@jarvis/agent-adapters';
import type { AgentEvent, PermissionProfile, Provider } from '@jarvis/contracts';
import { PERMISSION_PROFILES } from '@jarvis/contracts';

const fixture = <T>(name: string): T =>
  JSON.parse(readFileSync(join(import.meta.dirname, '..', 'fixtures', name), 'utf8')) as T;

interface InvocationFixture {
  cases: Array<{ id: string; provider: Provider; options: Record<string, unknown>; argv: string[]; env: Record<string, string> }>;
  attach: Array<{ id: string; provider: Provider; options: Record<string, unknown>; argv: string[]; env?: Record<string, string> }>;
  permissionModes: Record<Provider, Record<PermissionProfile, string>>;
}

const invocations = fixture<InvocationFixture>('adapters/invocations.json');

describe('ADAPT-*: invocación', () => {
  for (const item of invocations.cases) {
    it(`${item.id} produce exactamente el argv esperado`, () => {
      const adapter = getAdapter(item.provider);
      const built = adapter.buildRun(item.options as never);
      expect(built.argv).toEqual(item.argv);
      expect(built.env).toEqual(item.env);
    });
  }

  for (const item of invocations.attach) {
    it(`${item.id} conserva el perfil de permiso en modo interactivo`, () => {
      const adapter = getAdapter(item.provider);
      const built = adapter.buildAttach(item.options as never);
      expect(built.argv).toEqual(item.argv);
      if (item.env) expect(built.env).toEqual(item.env);
    });
  }

  it('ADAPT-PERM-01: el mapa de permisos no cambia y nunca se eleva por defecto', () => {
    for (const [provider, modes] of Object.entries(invocations.permissionModes)) {
      const adapter = getAdapter(provider as Provider);
      for (const profile of PERMISSION_PROFILES) {
        expect(adapter.permissionMode(profile)).toBe(modes[profile]);
      }
      // Un perfil desconocido cae en `safe`, no en el permisivo.
      expect(adapter.permissionMode('inventado' as PermissionProfile)).toBe(modes.safe);
    }
  });
});

interface TranscriptFixture {
  records: unknown[];
  expected: Array<Record<string, unknown>>;
}

const flatten = (value: AgentEvent | AgentEvent[] | null): AgentEvent[] =>
  value === null ? [] : Array.isArray(value) ? value : [value];

describe.each([
  ['claude', 'adapters/claude.transcript.json'],
  ['codex', 'adapters/codex.transcript.json'],
  ['opencode', 'adapters/opencode.transcript.json'],
] as const)('%s: normalización', (provider, path) => {
  const data = fixture<TranscriptFixture>(path);
  const adapter = getAdapter(provider);

  it('convierte el transcript capturado en los eventos esperados', () => {
    const events = data.records.flatMap((record) => flatten(adapter.normalize(record)));
    expect(events.length).toBe(data.expected.length);
    data.expected.forEach((expectation, index) => {
      const actual = events[index] as Record<string, unknown>;
      for (const [key, value] of Object.entries(expectation)) {
        if (key === 'tool') {
          expect(actual['tool']).toMatchObject(value as object);
        } else {
          expect(actual[key]).toEqual(value);
        }
      }
    });
  });

  it('un registro desconocido degrada a raw en vez de romper el run', () => {
    expect(flatten(adapter.normalize({ type: 'nunca-visto', a: 1 }))[0]?.type).toBe('raw');
    expect(flatten(adapter.normalize(null))[0]?.type).toBe('raw');
    expect(() => adapter.normalize('no es un objeto')).not.toThrow();
  });

  it('cada evento de tool es un objeto propio: no comparte referencia con el anterior', () => {
    const events = data.records.flatMap((record) => flatten(adapter.normalize(record)));
    const tools = events.filter((event) => event.type === 'tool');
    const seen = new Set<unknown>();
    for (const event of tools) {
      expect(seen.has((event as { tool: unknown }).tool)).toBe(false);
      seen.add((event as { tool: unknown }).tool);
    }
  });
});

describe('codex: herramientas con principio y final', () => {
  const adapter = getAdapter('codex');
  const tool = (record: unknown): unknown => (flatten(adapter.normalize(record))[0] as { tool?: unknown } | undefined)?.tool;

  it('una orden empieza y acaba con el mismo id, y rechazada cuenta como fallo', () => {
    expect(tool({ type: 'item.started', item: { id: 'c1', type: 'command_execution', command: 'npm test' } })).toEqual({ id: 'c1', name: 'shell', input: 'npm test', status: 'started' });
    expect(tool({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'npm test', aggregated_output: 'ok', exit_code: 0 } }))
      .toEqual({ id: 'c1', name: 'shell', input: 'npm test', output: 'ok', status: 'completed' });
    expect(tool({ type: 'item.completed', item: { id: 'c2', type: 'command_execution', command: 'rm x', status: 'declined' } })).toMatchObject({ status: 'error' });
  });

  it('lo que no es una orden también tiene nombre: web, MCP, otro agente', () => {
    expect(tool({ type: 'item.completed', item: { id: 'w', type: 'webSearch', query: 'sse retry' } })).toMatchObject({ name: 'WebSearch', input: { query: 'sse retry' }, status: 'completed' });
    expect(tool({ type: 'item.started', item: { id: 'm', type: 'mcpToolCall', server: 'context7', tool: 'query-docs', arguments: { q: 'x' }, status: 'inProgress' } })).toEqual({ id: 'm', name: 'mcp__context7__query-docs', input: { q: 'x' }, status: 'started' });
    expect(tool({ type: 'item.completed', item: { id: 'm', type: 'mcpToolCall', server: 'context7', tool: 'query-docs', error: { message: 'sin red' }, status: 'failed' } })).toMatchObject({ output: 'sin red', status: 'error' });
    expect(tool({ type: 'item.completed', item: { id: 'a', type: 'collabAgentToolCall', prompt: 'revisa el diff', status: 'completed' } })).toMatchObject({ name: 'Agent', input: { description: 'revisa el diff' } });
  });

  it('un mensaje que empieza no se cuenta hasta que está entero', () => {
    expect(adapter.normalize({ type: 'item.started', item: { id: 't', type: 'agent_message', text: '' } })).toBeNull();
  });
});
