#!/usr/bin/env node
/** Un `opencode run` falso: los registros que emite opencode 2.4 con --format json. */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const argv = process.argv.slice(2);
const prompt = argv[argv.length - 1] ?? '';
const sessionIndex = argv.indexOf('--session');
const sessionID = sessionIndex !== -1 ? argv[sessionIndex + 1] : 'ses_new';
const emit = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);

// Como el de verdad, guarda toda sesión que empieza: quien no quiera dejar rastro tiene que borrarla.
const kept = process.env.OPENCODE_DB ? dirname(process.env.OPENCODE_DB) : join(process.env.HOME ?? '.', '.opencode-falso');
if (argv[0] === 'session' && argv[1] === 'delete') {
  const file = join(kept, argv.at(-1));
  if (!existsSync(file)) process.exit(1);
  rmSync(file);
  process.exit(0);
}
if (argv.includes('--archived') && argv.includes('--session')) {
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, sessionID), '');
  const { oneShotAnswer, readStdin } = await import('./one-shot.mjs');
  const { text, error } = oneShotAnswer(await readStdin());
  if (error) emit({ type: 'error', sessionID, error: { message: error } });
  else emit({ type: 'text', sessionID, part: { type: 'text', text } });
  process.exit(error ? 1 : 0);
}

emit({ type: 'step_start', sessionID, part: { type: 'step-start' } });
// Desde la 2, las herramientas son `tool_use` y salen de una vez, ya acabadas.
emit({ type: 'tool_use', sessionID, part: { type: 'tool', id: 'oc_1', tool: 'read', state: { status: 'completed', input: { path: 'src/pedidos.ts' }, output: '1: export {}' } } });
if (prompt.includes('@@agentes')) {
  emit({ type: 'tool_use', sessionID, part: { type: 'tool', id: 'oc_2', tool: 'subagent', state: { status: 'completed',
    input: { agent: 'explore', description: 'Buscar dónde se cierra el pool', prompt: 'Busca pool.end en src.' }, output: 'The subagent is working in the background (sessionID: ses_x). You will receive a message when it goes idle.' } } });
}
emit({ type: 'step_finish', sessionID, part: { type: 'step-finish', reason: 'tool-calls', tokens: { total: 5 }, cost: 0 } });
emit({ type: 'step_start', sessionID, part: { type: 'step-start' } });
emit({ type: 'text', sessionID, part: { type: 'text', text: `hecho: ${prompt.slice(-200)}` } });
emit({ type: 'step_finish', sessionID,
  part: { type: 'step-finish', reason: 'stop', tokens: { total: 10 }, cost: 0 } });
