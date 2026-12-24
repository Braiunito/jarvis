/** Lo que se manda a cada CLI y lo que se acepta de vuelta, sin preguntarle a nadie. */
import { describe, expect, it } from 'vitest';
import { NoAnswer, oneShot, readAnswer, readJson } from '../src/ai/engines.js';
import { keywords, readMatches } from '../src/ai/finder.js';
import { inParallel, readNames } from '../src/ai/names.js';

describe('una pregunta que no deja rastro', () => {
  it('Claude y Codex no guardan la sesión y ninguno tiene herramientas', () => {
    const claude = oneShot('claude', 'haiku').argv;
    expect(claude).toEqual(expect.arrayContaining(['--print', '--no-session-persistence', '--strict-mcp-config']));
    expect(claude[claude.indexOf('--tools') + 1]).toBe('');
    expect(claude[claude.indexOf('--setting-sources') + 1]).toBe('');
    expect(claude.slice(-2)).toEqual(['--model', 'haiku']);
    const codex = oneShot('codex').argv;
    expect(codex).toEqual(expect.arrayContaining(['--ephemeral', '--ignore-user-config', 'read-only', 'shell_tool']));
    expect(codex).not.toContain('--model');
  });

  it('OpenCode la guarda siempre: se borra la misma que se creó, también si falla', () => {
    const { argv, env } = oneShot('opencode', 'casa/modelo; rm -rf x');
    const script = argv[2]!;
    const id = /--session (ses_\w+)/.exec(script)![1]!;
    expect(script).toContain(`trap 'opencode session delete --standalone ${id}`);
    expect(oneShot('opencode').argv[2]).not.toContain(id);
    // El modelo viaja como argumento, nunca dentro del guion.
    expect(script).not.toContain('rm -rf');
    expect(argv.at(-1)).toBe('casa/modelo; rm -rf x');
    expect(JSON.parse(env['OPENCODE_CONFIG_CONTENT']!)).toEqual({ permission: { '*': 'deny' } });
  });

  it('distingue una respuesta, un motivo y un silencio', () => {
    expect(readAnswer('claude', '{"result":"Hola","is_error":false}')).toBe('Hola');
    expect(() => readAnswer('claude', '{"result":"límite","is_error":true}')).toThrow('límite');
    expect(() => readAnswer('claude', 'ssh: nada')).toThrow(NoAnswer);
    expect(readAnswer('codex', 'aviso\n{"type":"item.completed","item":{"type":"agent_message","text":"Hola"}}')).toBe('Hola');
    expect(() => readAnswer('codex', '{"type":"turn.failed","error":{"message":"sin cuota"}}')).toThrow('sin cuota');
    expect(readAnswer('opencode', '{"type":"text","part":{"text":"Ho"}}\n{"type":"text","part":{"text":"la"}}')).toBe('Hola');
    expect(() => readAnswer('opencode', '{"type":"error","error":{"message":"429"}}')).toThrow('429');
  });
});

describe('lo que se acepta de vuelta', () => {
  it('JSON aunque venga envuelto', () => {
    expect(readJson('Claro:\n```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(() => readJson('no puedo')).toThrow('formato');
  });

  it('nombres válidos, y sólo de lo que se preguntó', () => {
    const answer = JSON.stringify({ nombres: [{ n: 1, nombre: '«Login con huella.»' }, { n: 2, nombre: '' }, { n: 3, nombre: '<b>x</b>' }, { n: 9, nombre: 'Fuera de rango' }, null, { n: 4, nombre: 7 }] });
    expect([...readNames(answer, 4)]).toEqual([[1, 'Login con huella']]);
    expect(() => readNames('{"titulos":[]}', 1)).toThrow('formato');
  });

  it('coincidencias sin repetir ni inventar', () => {
    const answer = JSON.stringify({ encontradas: [{ n: 2, por: ' habla  de\nesto ' }, { n: 2, por: 'otra vez' }, { n: 0 }, { n: 8 }, { n: '1' }] });
    expect(readMatches(answer, 3)).toEqual([{ index: 1, why: 'habla de esto' }, { index: 0, why: '' }]);
  });

  it('se buscan tal cual las palabras que dicen algo', () => {
    expect(keywords('la sesión donde arreglé el login del gimnasio la semana pasada')).toEqual(['donde', 'arregle', 'login', 'gimnasio'].filter((word) => word !== 'donde'));
  });

  it('no pasa del tope a la vez y conserva el orden', async () => {
    let now = 0;
    let most = 0;
    const out = await inParallel([5, 1, 3, 2], 2, async (ms) => { now += 1; most = Math.max(most, now); await new Promise((done) => { setTimeout(done, ms); }); now -= 1; return ms * 2; });
    expect(out).toEqual([10, 2, 6, 4]);
    expect(most).toBe(2);
  });
});
