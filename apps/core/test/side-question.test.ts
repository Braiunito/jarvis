import { describe, expect, it, vi } from 'vitest';
import type { CoreServices } from '../src/services.js';
import type { Workspace } from '@jarvis/contracts';
import { SideQuestions, sideAnswer, sideContext, sideInvocation } from '../src/sessions/side-question.js';
import Fastify from 'fastify';
import { registerWorkspaceRoutes } from '../src/workspaces/routes.js';

vi.mock('@jarvis/agent-adapters', async (original) => ({
  ...await original<typeof import('@jarvis/agent-adapters')>(),
  sshExec: vi.fn(async (options: { command: string }) => ({ code: 0, stdout: options.command.includes('claude') ? '{"result":"Respuesta Claude"}' : '{"type":"item.completed","item":{"type":"agent_message","text":"Respuesta lateral"}}', stderr: '' })),
}));

describe('preguntas laterales efímeras', () => {
  it('usa los modos sin persistencia y valida la respuesta de ambos proveedores', () => {
    expect(sideInvocation('codex')).toContain('--ephemeral');
    expect(sideInvocation('claude')).toContain('--no-session-persistence');
    expect(sideInvocation('claude')).toContain('--tools');
    expect(sideAnswer('codex', '{"type":"item.completed","item":{"type":"agent_message","text":"Hola"}}')).toBe('Hola');
    expect(sideAnswer('claude', '{"result":"Hola","is_error":false}')).toBe('Hola');
    expect(() => sideAnswer('claude', '{"result":"límite","is_error":true}')).toThrow('límite');
  });

  it('incluye el contexto reciente y omite las instrucciones internas del canvas', () => {
    const messages = [{ role: 'user', kind: 'text', text: 'Pregunta<jarvis_canvas_instructions>oculto</jarvis_canvas_instructions>' }] as Parameters<typeof sideContext>[0];
    expect(sideContext(messages, [])).toBe('Usuario: Pregunta');
  });

  it('responde sin crear un trabajo ni modificar la conversación y restringe el acceso al dueño', async () => {
    const services = {
      sessions: { transcript: vi.fn(async () => ({ messages: [], truncated: false })) },
      runs: { listByWorkspace: vi.fn(() => []), planTarget: vi.fn(async () => ({ executionHost: 'bastion' })) },
      sshConfig: { remotePath: '$HOME/.local/bin', hosts: ['bastion'] },
    } as unknown as CoreServices;
    const workspace = { id: 'w1', ref: { host: 'bastion', provider: 'codex', sessionId: 's1' }, sourceRoot: null } as Workspace;
    const side = new SideQuestions(services);
    const id = side.start(workspace, 'ana', '¿Qué pasó?', undefined);
    await vi.waitFor(() => expect(side.get(id, 'w1', 'ana').status).toBe('completed'));
    expect(side.get(id, 'w1', 'ana').answer).toBe('Respuesta lateral');
    expect(() => side.get(id, 'w1', 'otro')).toThrow();
    expect(() => side.get(id, 'w2', 'ana')).toThrow();
  });

  it('expone el inicio y resultado por la API sin escribir un run', async () => {
    const workspace = { id: 'w1', ref: { host: 'bastion', provider: 'claude', sessionId: 's1' }, sourceRoot: null } as Workspace;
    const services = {
      workspaces: { require: vi.fn(() => workspace) },
      sessions: { transcript: vi.fn(async () => ({ messages: [], truncated: false })) },
      runs: { listByWorkspace: vi.fn(() => []), planTarget: vi.fn(async () => ({ executionHost: 'bastion' })) },
      sshConfig: { remotePath: '$HOME/.local/bin', hosts: ['bastion'] },
    } as unknown as CoreServices;
    const app = Fastify();
    app.addHook('onRequest', async (request) => { request.identity = { userId: 'ana', username: 'ana' }; });
    registerWorkspaceRoutes(app, services);
    try {
      const created = await app.inject({ method: 'POST', url: '/api/workspaces/w1/side-questions', payload: { question: '¿Qué pasó?' } });
      expect(created.statusCode).toBe(202);
      const id = created.json().id as string;
      await vi.waitFor(async () => {
        const response = await app.inject(`/api/workspaces/w1/side-questions/${id}`);
        expect(response.json()).toMatchObject({ status: 'completed', answer: 'Respuesta Claude' });
      });
    } finally { await app.close(); }
  });
});
