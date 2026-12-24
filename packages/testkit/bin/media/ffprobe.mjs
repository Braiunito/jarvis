#!/usr/bin/env node
/** Un `ffprobe` falso: doce segundos de vídeo con sonido, sea lo que sea, salvo que diga que no es un medio. */
import { readFileSync } from 'node:fs';

const path = process.argv.at(-1);
if (readFileSync(path, 'utf8').startsWith('esto no es un medio')) {
  process.stderr.write(`${path}: Invalid data found when processing input\n`);
  process.exit(1);
}
process.stdout.write(JSON.stringify({
  format: { duration: '12.0' },
  streams: [{ codec_type: 'video', width: 640, height: 360 }, { codec_type: 'audio' }],
}));
