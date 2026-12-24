#!/usr/bin/env node
/**
 * Un `claude` falso que habla stream-json como el de verdad (Claude Code 2.1.x).
 *
 * El comportamiento se dirige desde el propio prompt para que un test end-to-end pueda pedir un
 * fallo o un cuelgue sin canales laterales: `@@fail`, `@@hang`, `@@slow:<n>`, `@@big:<kib>`.
 * `@@medio <ruta>` manda ver ese fichero con la herramienta de Jarvis; `@@medio adjunto`, el primero que venga.
 * `@@usa <herramienta> {json}`, en su línea, llama a cualquier otra de Jarvis; valen varias seguidas.
 */
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const argv = process.argv.slice(2);

/**
 * `claude auth status --json`: lo que el core lee para saber de quién es la cuenta.
 *
 * Sin esto, el sondeo de cuenta y cuota no se puede probar en local y el badge de la consola sale
 * vacío en desarrollo por un motivo que no tiene nada que ver con el producto.
 */
if (argv[0] === 'auth' && argv[1] === 'status') {
  process.stdout.write(`${JSON.stringify({
    email: 'operador@ejemplo.dev',
    subscriptionType: 'max',
    authMethod: 'claude.ai',
  })}\n`);
  process.exit(0);
}

// Una pregunta suelta, sin guardar sesión: el encargo entra por la entrada y sale un único JSON.
if (argv.includes('--no-session-persistence')) {
  const { oneShotAnswer, readStdin } = await import('./one-shot.mjs');
  const { text, error } = oneShotAnswer(await readStdin());
  process.stdout.write(`${JSON.stringify({ type: 'result', is_error: Boolean(error), result: error ?? text })}\n`);
  process.exit(error ? 1 : 0);
}

const promptIndex = argv.indexOf('-p');
// Con `--input-format stream-json` el encargo no va en la línea de comandos: llega por la entrada.
const streaming = argv.includes('--input-format');
let prompt = promptIndex !== -1 && !streaming ? (argv[promptIndex + 1] ?? '') : '';
const resumeIndex = argv.indexOf('--resume');
const sessionId = resumeIndex !== -1 ? argv[resumeIndex + 1] : 'sid-claude-new';
const modeIndex = argv.indexOf('--permission-mode');
const permissionMode = modeIndex !== -1 ? argv[modeIndex + 1] : 'plan';
// Lo que pidió `--model`, repetido en el arranque: así una prueba ve que la elección llegó a la CLI.
const modelIndex = argv.indexOf('--model');
const model = modelIndex !== -1 ? argv[modelIndex + 1] : 'claude-opus-5';

const emit = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Los mensajes que van llegando por la entrada, como los lee el CLI de verdad. */
const inbox = [];
let wake = () => {};
let inputClosed = false;
if (streaming) {
  let buffered = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffered += chunk;
    const lines = buffered.split('\n');
    buffered = lines.pop() ?? '';
    for (const line of lines) if (line.trim()) inbox.push(JSON.parse(line));
    wake();
  });
  process.stdin.on('end', () => { inputClosed = true; wake(); });
}

/** Incorpora lo pendiente entre dos pasos y lo repite, que es como el CLI confirma que lo leyó. */
const steered = [];
function absorb() {
  while (inbox.length) {
    const message = inbox.shift();
    steered.push(message.message.content);
    emit({ ...message, isReplay: true, session_id: sessionId });
  }
}

const directive = (name) => {
  const match = prompt.match(new RegExp(`@@${name}(?::(\\d+))?`));
  return match ? Number(match[1] ?? 1) : null;
};

/**
 * Sin `-p` esto es la CLI interactiva: se queda viva esperando lo que se teclee, que es lo que
 * hace que una tmux tenga sentido y que se pueda probar el attach de verdad.
 */
function interactive() {
  process.stdout.write('\r\n Claude Code (falso)  sesión ' + sessionId + '  modo ' + permissionMode + '\r\n');
  process.stdout.write(' > ');
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    // Eco como haría un TTY, para que el test pueda comprobar que la entrada llegó.
    process.stdout.write(chunk.replace(/\r/g, '\r\n'));
    // `/usage` es una pantalla local de la CLI, y es de donde el core saca las cuotas. Se dibuja
    // con las mismas cabeceras y el mismo «N% used» que la de verdad, porque eso es exactamente
    // lo que el parser busca.
    if (chunk.includes('/usage')) {
      process.stdout.write('\r\n Current session\r\n');
      process.stdout.write(' █████░░░░░ 45% used\r\n');
      process.stdout.write(' Resets 2:30pm (Europe/Madrid)\r\n\r\n');
      process.stdout.write(' Current week (all models)\r\n');
      process.stdout.write(' ██░░░░░░░░ 12% used\r\n');
      process.stdout.write(' Resets Sep 8\r\n\r\n');
    }
    if (chunk.includes('/exit')) process.exit(0);
    if (chunk.includes('\r') || chunk.includes('\n')) process.stdout.write(' > ');
  });
  process.stdin.on('end', () => process.exit(0));
  setInterval(() => {}, 60_000);
}

/** Llama a una herramienta de verdad, por MCP, como la CLI: si no se la dieron o no está aprobada, no puede. */
async function callTool(name, args) {
  const option = (flag) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : '');
  const no = (text) => ({ content: [{ type: 'text', text }], isError: true });
  if (!option('--mcp-config')) return no(`No such tool available: mcp__jarvis__${name}`);
  if (option('--allowedTools') !== 'mcp__jarvis') return no('Permission denied');
  const { command, args: serverArgs } = JSON.parse(readFileSync(option('--mcp-config'), 'utf8')).mcpServers.jarvis;
  const server = spawn(command, serverArgs, { stdio: ['pipe', 'pipe', 'inherit'] });
  const lines = createInterface({ input: server.stdout });
  const send = (record) => server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...record })}\n`);
  send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'claude-falso', version: '1' } } });
  let tool = null;
  for await (const line of lines) {
    const record = JSON.parse(line);
    if (record.id === 1) {
      send({ method: 'notifications/initialized' });
      send({ id: 2, method: 'tools/list' });
    } else if (record.id === 2) {
      tool = record.result.tools.find((one) => one.name === name);
      // En modo plan, la CLI no deja usar lo que no se declara de sólo lectura.
      if (!tool || (permissionMode === 'plan' && !tool.annotations.readOnlyHint)) { server.kill(); return no(tool ? 'Plan mode is read-only' : `No such tool available: ${name}`); }
      send({ id: 3, method: 'tools/call', params: { name, arguments: args } });
    } else if (record.id === 3) {
      server.stdin.end();
      return record.result;
    }
  }
  return no('the server closed');
}

let toolCalls = 0;
/** Donde dejó algo la herramienta anterior: `"@anterior"` como ruta es eso. */
let lastPath = '';
async function useTool(name, input) {
  toolCalls += 1;
  if (input.ruta === '@anterior') input.ruta = lastPath;
  const id = name === 'ver_medio' ? 'tu_medio' : `tu_${name}_${toolCalls}`;
  emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use', id, name: `mcp__jarvis__${name}`, input }] } });
  const { content, isError } = await callTool(name, input);
  lastPath = /Está en (\/\S+\.\w+)/.exec(JSON.stringify(content))?.[1] ?? lastPath;
  emit({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] } });
}

async function main() {
  if (promptIndex === -1) {
    interactive();
    return;
  }

  let first = null;
  if (streaming) {
    while (!inbox.length && !inputClosed) await new Promise((resolve) => { wake = resolve; });
    first = inbox.shift();
    prompt = first?.message.content ?? '';
  }

  emit({ type: 'system', subtype: 'init', session_id: sessionId, model,
    cwd: process.cwd(), permissionMode, tools: ['Bash', 'Read'] });
  if (first) emit({ ...first, isReplay: true, session_id: sessionId });

  if (directive('fail') !== null) {
    process.stderr.write('claude: session not found\n');
    process.exit(1);
  }

  if (directive('hang') !== null) {
    // Ignora SIGINT a propósito: es lo que hace un CLI que trata Ctrl-C como «cancela lo que estás
    // haciendo, pero sigue vivo». Con SIGTERM sí se muere, que es lo que debe pasar al parar.
    process.on('SIGINT', () => {});
    setInterval(() => {}, 1000);
    return;
  }

  if (directive('deaf') !== null) {
    // Sordo a las dos señales amables: sólo lo para SIGKILL. Existe para probar que la escalada
    // sigue funcionando, ahora que la señal normal ya no es la que todo el mundo ignora.
    process.on('SIGINT', () => {});
    process.on('SIGTERM', () => {});
    setInterval(() => {}, 1000);
    return;
  }

  const slow = directive('slow');
  if (slow !== null) {
    for (let i = 1; i <= slow; i += 1) {
      emit({ type: 'assistant', session_id: sessionId,
        message: { content: [{ type: 'text', text: `paso ${i}/${slow}\n` }] } });
      await sleep(200);
      absorb();
    }
  }

  const big = directive('big');
  if (big !== null) {
    emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use',
      id: 'tu_big', name: 'Bash', input: { command: 'cat huge.log' } }] } });
    emit({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result',
      tool_use_id: 'tu_big', content: 'x'.repeat(big * 1024) }] } });
  }

  const medio = /@@medio (\S+)(?: (.+))?/.exec(prompt);
  if (medio) {
    const ruta = medio[1] === 'adjunto' ? /^- ".*" \(.*\): (\/\S+)$/m.exec(prompt)?.[1] ?? '' : medio[1];
    await useTool('ver_medio', { ruta, que: medio[2] ?? 'qué se dice' });
  }
  for (const [, name, args] of prompt.matchAll(/^@@usa (\w+)(?: (\{.*\}))?$/gm)) await useTool(name, args ? JSON.parse(args) : {});

  emit({ type: 'assistant', session_id: sessionId,
    message: { content: [{ type: 'text', text: 'Revisé el log. ' }] } });
  emit({ type: 'assistant', session_id: sessionId, message: { content: [{ type: 'tool_use',
    id: 'tu_1', name: 'Bash', input: { command: 'tail -n 5 app.log' } }] } });
  emit({ type: 'user', session_id: sessionId, message: { content: [{ type: 'tool_result',
    tool_use_id: 'tu_1', content: 'ERROR timeout' }] } });
  absorb();
  emit({ type: 'result', subtype: 'success', is_error: false, session_id: sessionId,
    result: `respuesta a: ${prompt.slice(0, 400)}${steered.map((text) => ` + ${text.slice(0, 200)}`).join('')}`,
    num_turns: 2, total_cost_usd: 0.01, duration_ms: 900 });
  // Como el de verdad: no sale hasta que le cierran la entrada.
  if (streaming && !inputClosed) await new Promise((resolve) => { wake = () => { if (inputClosed) resolve(); }; });
}

main();
