#!/usr/bin/env node
/** Un `codex` falso: el stream JSON de `codex exec` (codex-cli 0.149) y su `app-server`. */
const argv = process.argv.slice(2);
const emit = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);

/**
 * `codex app-server --stdio`: el canal JSON-RPC por el que el core pregunta cuenta y cuotas, y por el
 * que el puente manda cada trabajo.
 *
 * Responde sólo lo que se le pide y se queda escuchando: quien llama cierra stdin cuando ya tiene lo
 * suyo. Un trabajo es un hilo con un turno: una orden que tarda un poco, una edición y la respuesta,
 * cada una con su principio y su final, como el de verdad. `@@slow:<n>` da `n` órdenes, `@@agentes` lanza dos
 * agentes, cada uno en su hilo, y `@@fail` falla.
 */
function appServer() {
  const now = () => Math.floor(Date.now() / 1000);
  let pending = '';
  let threadId = 'thread-new';
  let ephemerals = 0;
  const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
  const notify = (method, params) => emit({ method, params: { threadId, turnId: 'turn-1', ...params } });
  const step = async (item, end, ms) => {
    notify('item/started', { startedAtMs: Date.now(), item: { ...item, status: 'inProgress' } });
    await wait(ms);
    notify('item/completed', { completedAtMs: Date.now(), item: { ...item, status: 'completed', ...end } });
  };
  const subagents = async () => {
    const team = ['tests', 'indices'].map((name) => ({ name, thread: `thread-${name}`, call: `call_${name}` }));
    const inside = (thread, method, item) => emit({ method, params: { threadId: thread, turnId: `turn-${thread}`, item } });
    for (const one of team) {
      const item = { type: 'subAgentActivity', id: one.call, kind: 'started', agentThreadId: one.thread, agentPath: `/root/${one.name}`, model: 'gpt-6.3-astra' };
      notify('item/started', { item });
      notify('item/completed', { item });
    }
    notify('item/started', { item: { type: 'collabAgentToolCall', id: 'espera', tool: 'wait', status: 'inProgress', prompt: null } });
    for (const one of team) inside(one.thread, 'item/started', { id: `cmd_${one.name}`, type: 'commandExecution', command: `rg -n ${one.name} src`, status: 'inProgress' });
    await wait(300);
    for (const one of team) {
      inside(one.thread, 'item/completed', { id: `cmd_${one.name}`, type: 'commandExecution', command: `rg -n ${one.name} src`, aggregatedOutput: 'src/a.ts:1', exitCode: 0, status: 'completed' });
      inside(one.thread, 'item/completed', { id: `say_${one.name}`, type: 'agentMessage', text: `Miré ${one.name}: todo en orden.` });
      emit({ method: 'turn/completed', params: { threadId: one.thread, turn: { id: `turn-${one.thread}`, status: 'completed' } } });
      notify('item/completed', { item: { type: 'subAgentActivity', id: `subagent-completed-${one.name}`, kind: 'completed', agentThreadId: one.thread, agentPath: `/root/${one.name}` } });
    }
    notify('item/completed', { item: { type: 'collabAgentToolCall', id: 'espera', tool: 'wait', status: 'completed', prompt: null } });
  };
  const turn = async (prompt) => {
    if (prompt.includes('@@fail')) {
      notify('turn/completed', { turn: { id: 'turn-1', status: 'failed', error: { message: 'sandbox denied the write' } } });
      return;
    }
    const many = Number(/@@slow:(\d+)/.exec(prompt)?.[1] ?? 1);
    for (let i = 1; i <= many; i += 1) {
      await step({ id: `cmd_${i}`, type: 'commandExecution', command: many > 1 ? `make paso-${i}` : 'ls -la', aggregatedOutput: null, exitCode: null }, { aggregatedOutput: 'total 0', exitCode: 0 }, 250);
    }
    if (prompt.includes('@@agentes')) await subagents();
    await step({ id: 'edit_1', type: 'fileChange', changes: [{ path: 'src/pedidos.sql', kind: { type: 'update' }, diff: '' }] }, {}, 60);
    notify('item/completed', { completedAtMs: Date.now(), item: { id: 'say_1', type: 'agentMessage', text: `listo: ${prompt.startsWith('[jarvis] Este encargo') ? prompt.slice(-200) : prompt.slice(0, 120)}` } });
    notify('turn/completed', { turn: { id: 'turn-1', status: 'completed', error: null } });
  };
  /**
   * Un turno con formato pedido, como los de `jarvis-media`: la transcripción o el informe.
   * `@@sin-cuota` en el pedido lo hace fallar, y `@@lento` tardar.
   */
  const structured = async ({ threadId: thread, input, outputSchema }) => {
    const said = input.map((item) => item.text ?? `[${item.type}]`).join('\n');
    const finish = (turn) => emit({ method: 'turn/completed', params: { threadId: thread, turn: { id: 'turn-1', ...turn } } });
    if (said.includes('@@lento')) await wait(3000);
    if (said.includes('@@sin-cuota')) { finish({ status: 'failed', error: { message: 'Usage limit reached' } }); return; }
    const answer = outputSchema.properties.tramos
      ? { tramos: [{ t: '00:01', voz: '', texto: 'Hola, esto es una prueba.' }, { t: '00:04', voz: '', texto: 'El pedido sale el martes.' }] }
      : { informe: `Se dice que **el pedido sale el martes** (00:04).\n\n{{rótulo azul}}\n\nVi ${said.split('[localImage]').length - 1} fotogramas.`, mirar: [], guardar: [{ t: '00:02', nombre: 'rótulo azul', que: 'Un rótulo azul que dice «Pedidos»' }] };
    emit({ method: 'item/completed', params: { threadId: thread, turnId: 'turn-1', item: { id: 'say', type: 'agentMessage', text: JSON.stringify(answer) } } });
    emit({ method: 'thread/tokenUsage/updated', params: { threadId: thread, tokenUsage: { total: { totalTokens: 1200 } } } });
    finish({ status: 'completed', error: null });
  };
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    pending += chunk;
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? '';
    for (const line of lines) {
      if (!line.trim()) continue;
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.method === 'initialize') {
        emit({ id: message.id, result: { userAgent: 'codex-cli/0.149 (falso)' } });
      } else if (message.method === 'thread/start' || message.method === 'thread/resume') {
        threadId = message.params?.threadId ?? (message.params?.ephemeral ? `thread-${ephemerals += 1}` : threadId);
        emit({ id: message.id, result: { thread: { id: threadId }, model: message.params?.model ?? 'gpt-5-codex', reasoningEffort: 'medium' } });
      } else if (message.method === 'turn/start') {
        emit({ id: message.id, result: { turn: { id: 'turn-1', status: 'inProgress' } } });
        if (message.params?.outputSchema) void structured(message.params);
        else void turn(message.params?.input?.[0]?.text ?? '');
      } else if (message.method === 'turn/steer') {
        emit({ id: message.id, result: { turnId: 'turn-1' } });
      } else if (message.method === 'account/read') {
        emit({ id: message.id, result: { account: {
          email: 'operador@ejemplo.dev', planType: 'pro', type: 'chatgpt',
        } } });
      } else if (message.method === 'account/rateLimits/read') {
        emit({ id: message.id, result: { rateLimits: {
          primary: { usedPercent: 31, windowDurationMins: 300, resetsAt: now() + 3600 },
          secondary: { usedPercent: 8, windowDurationMins: 10_080, resetsAt: now() + 86_400 },
        } } });
      }
    }
  });
  process.stdin.on('end', () => process.exit(0));
  setInterval(() => {}, 60_000);
}

function exec() {
  const prompt = argv.find((value, index) => index > 0 && !value.startsWith('-')
    && argv[index - 1] !== 'resume' && argv[index - 1] !== '-c' && argv[index - 1] !== '-m') ?? '';
  const resumeIndex = argv.indexOf('resume');
  const threadId = resumeIndex !== -1 ? argv[resumeIndex + 1] : 'thread-new';

  if (prompt.includes('@@fail')) {
    emit({ type: 'thread.started', thread_id: threadId });
    emit({ type: 'turn.failed', error: { message: 'sandbox denied the write' } });
    process.exit(1);
  }

  emit({ type: 'thread.started', thread_id: threadId });
  emit({ type: 'turn.started' });
  emit({ type: 'item.completed', item: { id: 'item_0', type: 'command_execution',
    command: 'ls -la', aggregated_output: 'total 0', exit_code: 0 } });
  emit({ type: 'item.completed', item: { id: 'item_1', type: 'agent_message',
    text: `listo: ${prompt.slice(0, 120)}` } });
  emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 4 } });
}

/** `codex exec --ephemeral -`: una pregunta suelta que entra por la entrada y no deja sesión. */
async function ephemeral() {
  const { oneShotAnswer, readStdin } = await import('./one-shot.mjs');
  const { text, error } = oneShotAnswer(await readStdin());
  emit({ type: 'thread.started', thread_id: 'thread-ephemeral' });
  if (error) emit({ type: 'turn.failed', error: { message: error } });
  else emit({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text } });
  process.exit(error ? 1 : 0);
}

if (argv[0] === 'app-server') appServer();
else if (argv.includes('--ephemeral')) void ephemeral();
else exec();
