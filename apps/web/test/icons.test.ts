/** El icono sale de un solo dibujo: si alguien cambia uno y no los demás, se nota aquí y no en un teléfono. */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const web = join(import.meta.dirname, '..');
const read = (path: string): string => readFileSync(join(web, path), 'utf8');
const shapes = (text: string): string[] => [...text.matchAll(/ d="([^"]+)"/g)].map((match) => match[1]!);

describe('los iconos', () => {
  it('todo el que se nombra existe, y todos van con la misma versión', () => {
    const named = [read('index.html'), read('public/manifest.webmanifest'), read('public/sw.js')]
      .flatMap((text) => [...text.matchAll(/["'](\/[\w/-]+\.(?:png|svg|ico))(?:\?v=(\d+))?["']/g)]);
    expect(named.length).toBeGreaterThanOrEqual(12);
    for (const [, path] of named) expect(existsSync(join(web, 'public', path!)), path).toBe(true);
    expect(new Set(named.map((match) => match[2])).size).toBe(1);
    expect(existsSync(join(web, 'public/apple-touch-icon.png'))).toBe(true);
  });

  it('la marca de dentro y la de la pestaña son el mismo dibujo', () => {
    expect(shapes(read('src/ui/brand.tsx'))).toEqual(shapes(read('public/favicon.svg')));
  });
});
