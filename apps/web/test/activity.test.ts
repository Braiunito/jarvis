/** Lo que hizo el agente, contado. Los payloads imitan la forma real de Claude y de Codex, con datos inventados. */
import { describe, expect, it } from 'vitest';
import type { RunEvent } from '@jarvis/contracts';
import { agentState, clock, commandOf, countSteps, currentStep, failures, MAX_SEGMENTS, readActivity, segmentsOf, settle, stepLabel, tellTool } from '../src/ui/activity.js';

const T0 = Date.parse('2026-12-01T10:00:00.000Z');
let seq = 0;
const ev = (second: number, type: string, payload: unknown): RunEvent =>
  ({ runId: 'r', seq: seq++, at: new Date(T0 + second * 1000).toISOString(), type, payload } as unknown as RunEvent);
const start = (second: number, id: string, name: string, input: unknown): RunEvent => ev(second, 'agent.tool', { tool: { id, name, input, status: 'started' } });
const end = (second: number, id: string, status = 'completed', output = 'ok'): RunEvent => ev(second, 'agent.tool', { tool: { id, output, status } });

describe('readActivity', () => {
  it('empareja el principio y el final de una herramienta de Claude, que sólo comparten el id', () => {
    const { steps } = readActivity([start(1, 'a', 'Read', { file_path: '/srv/app/src/main.ts' }), end(3, 'a'), start(4, 'b', 'Bash', { command: 'npm test', description: 'Pasar las pruebas' }), end(9, 'b', 'error', 'FAIL')]);
    expect(steps.map((step) => [step.cls, stepLabel(step), step.status, (step.to ?? 0) - step.from])).toEqual([
      ['read', 'Leyó src/main.ts', 'ok', 2000], ['run', 'Pasar las pruebas', 'error', 5000],
    ]);
    expect(steps[1]).toMatchObject({ input: 'npm test', output: 'FAIL' });
    expect(failures(steps)).toBe(1);
  });

  it('entiende el evento único de Codex y su orden como lista de argumentos', () => {
    const { steps } = readActivity([ev(1, 'agent.tool', { tool: { name: 'shell', input: ['bash', '-lc', 'cd /srv/app && rg -n pool src'], output: 'src/a.ts:1', status: 'completed' } })]);
    expect(steps).toHaveLength(1);
    expect(stepLabel(steps[0]!)).toBe('Consultó rg -n pool src');
    expect(steps[0]).toMatchObject({ cls: 'read', status: 'ok' });
  });

  it('un vídeo que mandó ver se cuenta por lo que pidió, y dice qué informe se abre', () => {
    const input = { ruta: '/srv/demo.mp4', que: 'dónde falla' };
    const running = readActivity([start(1, 'a', 'mcp__jarvis__ver_medio', input)]).steps[0]!;
    expect([running.cls, running.doing, running.target, running.media]).toEqual(['read', 'Viendo y escuchando', 'dónde falla', '']);
    const whole = readActivity([start(1, 'a', 'mcp__jarvis__ver_medio', input), end(60, 'a', 'completed', 'x\n\nCarpeta: /s/r1/media/0123456789abcdef\n- informe.md')]).steps[0]!;
    expect([stepLabel(whole), whole.media]).toEqual(['Vio y escuchó dónde falla', '0123456789abcdef']);
    const outlined = readActivity([start(1, 'a', 'jarvis_ver_medio', input), ev(60, 'agent.tool', { tool: { id: 'a', status: 'completed', media: '0123456789abcdef' } })]).steps[0]!;
    expect(outlined.media).toBe('0123456789abcdef');
    expect(readActivity([start(1, 'b', 'Read', { file_path: '/a' }), end(2, 'b', 'completed', '/s/media/0123456789abcdef')]).steps[0]!.media).toBeUndefined();
  });

  it('un trabajo compactado conserva qué herramientas usó', () => {
    const { steps } = readActivity([
      ev(1, 'agent.tool', { compacted: true, digest: 'sha256:x', originalBytes: 9000, summary: 'Edit: a.ts', tool: { id: 'a', name: 'Edit', status: 'started', hint: '/srv/app/src/a.ts' } }),
      ev(2, 'agent.tool', { compacted: true, digest: 'sha256:y', originalBytes: 9000, summary: 'completed', tool: { id: 'a', status: 'completed' } }),
    ]);
    expect(steps.map(stepLabel)).toEqual(['Editó src/a.ts']);
  });

  it('separa lo que dijo de lo que hizo, en orden, y no repite la última frase en el resultado', () => {
    const { items, outcome } = readActivity([
      ev(0, 'agent.text', { text: 'Miro el log.' }), start(1, 'a', 'Read', { file_path: '/x/log' }), end(2, 'a'), start(2, 'b', 'Read', { file_path: '/x/log2' }), end(3, 'b'),
      ev(4, 'agent.text', { text: 'Falta un índice.' }), ev(5, 'agent.result', { ok: true, text: 'Falta un índice.', turns: 3, costUsd: 0.2, durationMs: 5000 }),
    ]);
    expect(items.map((item) => (item.kind === 'say' ? item.text : item.kind === 'steps' ? item.steps.length : item.kind))).toEqual(['Miro el log.', 2, 'Falta un índice.']);
    expect(outcome).toEqual({ ok: true, turns: 3, costUsd: 0.2, durationMs: 5000 });
  });

  it('un mensaje enviado a mitad de turno sale limpio, sin las instrucciones de Jarvis', () => {
    const { items } = readActivity([ev(1, 'run.steer', { state: 'delivered', prompt: 'mira también el móvil\n\n<jarvis_canvas_instructions>x</jarvis_canvas_instructions>' })]);
    expect(items).toMatchObject([{ kind: 'steer', text: 'mira también el móvil' }]);
  });

  it('los reintentos de la API son un aviso que se actualiza, no uno por intento', () => {
    const retry = (n: number) => ev(n, 'agent.raw', { payload: { subtype: 'api_retry', attempt: n, max_retries: 10, error_status: 529, retry_delay_ms: 500 } });
    const { items } = readActivity([retry(1), retry(2), retry(3)]);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ kind: 'notice', text: 'La API del modelo no respondió (529); reintento 3 de 10' });
  });

  it('una tarea en segundo plano no «termina» al lanzarla, sino cuando avisa', () => {
    const launched = [start(1, 'b', 'Bash', { command: 'npm run build', description: 'Compilar', run_in_background: true }), end(1.2, 'b', 'completed', 'running in background')];
    const during = readActivity(launched);
    expect(during.steps[0]).toMatchObject({ background: true, status: 'running' });
    expect(currentStep(during).label).toBe('Pensando; sigue en marcha: Compilar');
    const after = readActivity([...launched, ev(30, 'agent.raw', { payload: { subtype: 'task_notification', task_id: 't', tool_use_id: 'b', status: 'completed', summary: 'done', duration_ms: 28800 } })]);
    expect(after.steps[0]).toMatchObject({ status: 'ok', to: T0 + 30_000 });
  });

  it('un límite de uso es un aviso y no una respuesta del agente', () => {
    const { items } = readActivity([ev(1, 'agent.text', { text: "You've hit your session limit · resets 7pm" })]);
    expect(items).toMatchObject([{ kind: 'notice', tone: 'warn', text: 'La cuenta llegó a su límite de uso; se renueva 7pm' }]);
  });

  it('aguanta un tipo nuevo, un payload vacío y un final sin principio', () => {
    expect(readActivity([ev(1, 'agent.nuevo', null), ev(2, 'agent.raw', {}), ev(3, 'agent.tool', {}), end(4, 'zz')])).toMatchObject({ items: [], steps: [] });
  });
});

describe('agentes', () => {
  const from = (second: number, parent: string, id: string, name: string, input: unknown): RunEvent => ev(second, 'agent.tool', { tool: { id, name, input, status: 'started', parent } });
  const raw = (second: number, payload: unknown): RunEvent => ev(second, 'agent.raw', { payload });
  const launch = (second: number, id: string, description: string, more = {}): RunEvent => start(second, id, 'Agent', { description, prompt: `${description}, entero`, subagent_type: 'Explore', ...more });

  it('cada uno es una fila con sus pasos, que no cuentan como del principal', () => {
    const working = [launch(1, 'a', 'Leer los tests'), launch(1, 'b', 'Buscar el pool'), from(2, 'a', 'a1', 'Read', { file_path: '/srv/a.ts' }), ev(3, 'agent.tool', { tool: { id: 'a1', status: 'completed', output: 'x', parent: 'a' } }), from(3, 'a', 'a2', 'Bash', { command: 'npm test' })];
    const during = readActivity(working);
    expect(during.items.map((item) => (item.kind === 'agents' ? item.steps.length : item.kind))).toEqual([2]);
    expect(during.steps).toHaveLength(2);
    expect(countSteps(during.steps).map((entry) => entry.text)).toEqual(['2 agentes']);
    expect(during.steps[0]!.agent).toMatchObject({ type: 'Explore', brief: 'Leer los tests, entero' });
    expect(during.steps.map(agentState)).toEqual(['Ejecutando npm test', 'Empezando']);
    expect(currentStep(during)).toEqual({ label: '2 agentes trabajando', since: T0 + 1000, cls: 'agent' });

    const report = JSON.stringify([{ type: 'text', text: '  <x>Read</x>\n[Subagent hand-back] The text below… The report follows:\n  Pasan **todos**.\n  - 12 tests' }]);
    const after = readActivity([...working, ev(4, 'agent.tool', { tool: { id: 'a2', status: 'completed', parent: 'a' } }), end(5, 'a', 'completed', report), end(6, 'b', 'error', 'sin acceso')]);
    expect(after.steps.map(agentState)).toEqual(['Terminó en 2 pasos', 'Falló']);
    expect(after.steps[0]!.agent!.report).toBe('Pasan **todos**.\n- 12 tests');
    expect(failures(after.steps)).toBe(1);
  });

  it('en segundo plano acaba cuando avisa, vuelve si le escriben, y ese rato es suyo en la cinta', () => {
    const events = [launch(1, 'a', 'revisor', { run_in_background: true }), from(2, 'a', 'a1', 'shell', 'ls'), raw(4, { subtype: 'subagent_text', tool_use_id: 'a', text: 'Todo bien.' }), raw(9, { subtype: 'task_notification', tool_use_id: 'a', status: 'completed', summary: '' })];
    const done = readActivity(events);
    expect(done.steps[0]).toMatchObject({ status: 'ok', to: T0 + 9000, agent: { report: 'Todo bien.' } });
    expect(segmentsOf(done, 0, false).at(-1)).toMatchObject({ cls: 'agent', label: 'Agentes trabajando' });
    expect(readActivity([...events, from(12, 'a', 'a2', 'shell', 'pwd')]).steps[0]).toMatchObject({ status: 'running', to: null });
  });

  it('un agente que lanza a otro: cada paso cuelga del suyo', () => {
    const { steps } = readActivity([launch(1, 'a', 'jefe'), ev(2, 'agent.tool', { tool: { id: 'b', name: 'Agent', input: { description: 'ayudante' }, status: 'started', parent: 'a' } }), from(3, 'b', 'b1', 'Read', { file_path: '/x' })]);
    expect(steps[0]!.agent!.steps[0]!.agent!.steps.map(stepLabel)).toEqual(['Leyendo /x']);
  });

  it('OpenCode no cuenta cómo acaban: se dice, sin inventar un tiempo', () => {
    const activity = settle(readActivity([ev(1, 'agent.tool', { tool: { id: 'o', name: 'Agent', status: 'completed', input: { agent: 'explore', description: 'Buscar', run_in_background: true }, output: 'The subagent is working in the background' } }), ev(9, 'agent.text', { text: 'fin' })]), false);
    expect(activity.steps[0]).toMatchObject({ status: 'ok', to: null, agent: { type: 'explore', lost: true, report: null } });
    expect(agentState(activity.steps[0]!)).toBe('No contó cómo acabó');
  });

  it('un encargo de Jarvis se une con su trabajo aunque llegue antes que su herramienta, y con dos iguales', () => {
    const ask = (second: number, id: string) => start(second, id, 'mcp__jarvis__encargar', { agente: 'codex', titulo: 'Repasar los tests', encargo: 'Pásalos todos' });
    const begun = (second: number, run: string) => raw(second, { subtype: 'task_started', task_id: run, title: 'Repasar los tests', agent: 'codex', host: 'goro1', model: null });
    const { steps } = readActivity([begun(1, 'r1'), ask(1, 'a'), ask(1, 'b'), begun(2, 'r2'), from(3, 'r2', 'r2:c', 'shell', 'npm test'), raw(5, { subtype: 'task_notification', task_id: 'r1', status: 'completed', summary: 'Pasan.' })]);
    expect(steps.map((step) => [step.agent!.run, step.agent!.provider, step.agent!.host, step.agent!.steps.length, step.status])).toEqual([['r1', 'codex', 'goro1', 0, 'ok'], ['r2', 'codex', 'goro1', 1, 'running']]);
    expect(stepLabel(steps[0]!)).toBe('Encargó a Codex Repasar los tests');
    expect(steps[0]!.agent!.report).toBe('Pasan.');
    // Pasada una semana queda lo justo para seguir uniéndolos.
    const old = readActivity([ev(1, 'agent.tool', { compacted: true, tool: { id: 'a', name: 'mcp__jarvis__encargar', status: 'started', hint: 'Repasar los tests' } }), ev(1, 'agent.raw', { compacted: true, task: { subtype: 'task_started', task_id: 'r1', title: 'Repasar los tests', agent: 'codex' } }), from(2, 'r1', 'x', 'Read', null)]);
    expect(old.steps[0]!.agent).toMatchObject({ run: 'r1', provider: 'codex' });
    expect(old.steps[0]!.agent!.steps).toHaveLength(1);
  });

  it('un paso de un agente que no se sabe quién lanzó no se cuenta como del principal', () => {
    expect(readActivity([from(1, 'nadie', 'x', 'Read', { file_path: '/x' })]).steps).toEqual([]);
  });
});

describe('segmentsOf', () => {
  const work = readActivity([ev(0, 'agent.started', { model: 'claude-opus-5-6' }), start(2, 'a', 'Read', { file_path: '/a' }), start(2, 'b', 'Read', { file_path: '/b' }), end(4, 'a'), end(5, 'b'), start(5, 'c', 'Bash', { command: 'make' }), end(8, 'c', 'error'), ev(10, 'agent.text', { text: 'fin' })]);

  it('la suma de los tramos es el tiempo que se esperó, aunque haya pasos en paralelo', () => {
    const segments = segmentsOf(work, 0, false);
    expect(segments.map((segment) => [segment.cls, Math.round((segment.to - segment.from) / 1000)])).toEqual([['think', 2], ['read', 2], ['read', 1], ['run', 3], ['think', 2]]);
    expect(segments[3]?.failed).toBe(true);
    expect(segments.at(-1)!.to - segments[0]!.from).toBe(10_000);
  });

  it('en directo crece hasta ahora', () => {
    expect(segmentsOf(work, T0 + 60_000, true).at(-1)).toMatchObject({ cls: 'think', to: T0 + 60_000, label: 'Pensando' });
  });

  it('cientos de pasos caben, sin perder los que fallaron', () => {
    const many = Array.from({ length: 400 }, (_, i) => [start(i * 2, `m${i}`, i % 3 ? 'Read' : 'Edit', { file_path: `/f${i}` }), end(i * 2 + 1.5, `m${i}`, i === 211 ? 'error' : 'completed')]).flat();
    const segments = segmentsOf(readActivity(many), 0, false);
    expect(segments.length).toBeLessThanOrEqual(MAX_SEGMENTS);
    expect(segments.filter((segment) => segment.failed)).toHaveLength(1);
  });
});

describe('contar', () => {
  it('dice cuántos de cada clase, en singular y en plural', () => {
    const { steps } = readActivity([start(1, 'a', 'Read', { file_path: '/a' }), start(1, 'b', 'Edit', { file_path: '/a' }), start(1, 'c', 'Write', { file_path: '/b' }), start(1, 'd', 'mcp__playwright__browser_click', {})]);
    expect(countSteps(steps).map((entry) => entry.text)).toEqual(['1 lectura', '2 ediciones', '1 consulta web']);
  });

  it('al acabar el trabajo nada se queda «en marcha»', () => {
    const settled = settle(readActivity([start(1, 'a', 'Bash', { command: 'sleep 9' }), ev(3, 'run.status', { from: 'running', to: 'cancelled' })]), false);
    expect(settled.steps[0]).toMatchObject({ status: 'ok', to: T0 + 3000 });
  });

  it('la orden, sin el cd de delante; y el reloj, en palabras', () => {
    expect(commandOf({ command: 'cd "/srv/mi app" && npm test' })).toBe('npm test');
    expect(tellTool('Bash', { command: 'git status --short' }).cls).toBe('read');
    expect(tellTool('Bash', { command: 'git push' }).cls).toBe('run');
    // Las de Jarvis, se llamen como las llame cada CLI. De WhatsApp, ni el número del chat.
    expect(tellTool('mcp__jarvis__whatsapp_leer', { chat: 'c1' })).toEqual({ cls: 'read', done: 'Leyó WhatsApp', doing: 'Leyendo WhatsApp', target: '' });
    expect(tellTool('jarvis_sala_escribir', { sala: 'Obra', mensaje: 'Termino\na las cinco' })).toMatchObject({ done: 'Escribió en la Sala', target: 'Termino a las cinco' });
    expect(tellTool('mcp__jarvis__sala_leer', { sala: 'Obra', esperar: 60 }).doing).toBe('Esperando respuesta en la Sala');
    expect(tellTool('mcp__jarvis__avisar', { titulo: 'Disco lleno' })).toMatchObject({ done: 'Te avisó', target: 'Disco lleno' });
    expect([clock(900), clock(42_000), clock(245_000), clock(4_320_000)]).toEqual(['1 s', '42 s', '4 min 05 s', '1 h 12 min']);
  });
});
