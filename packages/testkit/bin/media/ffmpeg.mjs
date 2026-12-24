#!/usr/bin/env node
/** Un `ffmpeg` falso: deja donde se le pide un JPEG de un píxel, o un audio que no suena. */
import { writeFileSync } from 'node:fs';

const target = process.argv.at(-1).replace('%03d', '000');
const PIXEL = '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';
writeFileSync(target, target.endsWith('.jpg') ? Buffer.from(PIXEL, 'base64') : 'audio');
