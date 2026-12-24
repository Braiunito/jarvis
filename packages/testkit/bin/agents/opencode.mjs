#!/usr/bin/env node
/** Un `opencode run` falso: los registros que emite opencode 1.17 con --format json. */
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const argv = process.argv.slice(2);
const prompt = argv[argv.length - 1] ?? '';
const sessionIndex = argv.indexOf('--session');
const sessionID = sessionIndex !== -1 ? argv[sessionIndex + 1] : 'ses_new';
const emit = (record) => process.stdout.write(`${JSON.stringify(record)}\n`);

// Como el de verdad, guarda toda sesión que empieza: quien no quiera dejar rastro tiene que borrarla.
const kept = join(process.env.HOME ?? '.', '.opencode-falso');
if (argv[0] === 'session' && argv[1] === 'delete') {
  const file = join(kept, argv.at(-1));
  if (!existsSync(file)) process.exit(1);
  rmSync(file);
  process.exit(0);
}
if (argv.includes('--archived')) {
  mkdirSync(kept, { recursive: true });
  writeFileSync(join(kept, sessionID), '');
  const { oneShotAnswer, readStdin } = await import('./one-shot.mjs');
  const { text, error } = oneShotAnswer(await readStdin());
  if (error) emit({ type: 'error', sessionID, error: { message: error } });
  else emit({ type: 'text', sessionID, part: { type: 'text', text } });
  process.exit(error ? 1 : 0);
}

emit({ type: 'step_start', sessionID, part: { type: 'step-start' } });
emit({ type: 'text', sessionID, part: { type: 'text', text: `hecho: ${prompt.slice(0, 120)}` } });
emit({ type: 'step_finish', sessionID,
  part: { type: 'step-finish', reason: 'stop', tokens: { total: 10 }, cost: 0 } });
