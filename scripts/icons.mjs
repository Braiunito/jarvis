/**
 * Los iconos de la aplicación, dibujados todos a partir de `apps/web/public/favicon.svg`.
 *
 *     node scripts/icons.mjs
 *
 * Al cambiar el dibujo hay que subir también `?v=` en `index.html`, `manifest.webmanifest` y `sw.js`:
 * los navegadores guardan el icono de una pestaña por su dirección y no vuelven a mirarlo.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const out = join(dirname(fileURLToPath(import.meta.url)), '../apps/web/public');
const source = readFileSync(join(out, 'favicon.svg'), 'utf8');
const mark = /<g id="marca"[\s\S]*<\/g>/.exec(source)?.[0];
const tile = /<rect [^>]*\/>/.exec(source)?.[0];
if (!mark || !tile) throw new Error('favicon.svg ya no tiene la forma que espera este script');

const svg = (body, view = '0 0 32 32') => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${view}">${body}</svg>`;
/** Sin esquinas: las recorta el sistema, cada uno a su manera. `scale` deja la marca dentro de lo que nunca se recorta. */
const full = (scale) => svg(`${tile.replace(/ rx="[^"]*"/, '')}<g transform="translate(16 16) scale(${scale}) translate(-16 -16)">${mark}</g>`);
/** La de la barra de estado de Android sólo usa la transparencia. */
const badge = svg(mark.replace(/(fill|stroke)="#[^"]*"/g, '$1="#fff"'), '3 3 26 26');

const browser = await chromium.launch();
const page = await browser.newPage();
const render = async (image, size) => {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(`<style>body{margin:0}img{display:block}</style><img width="${size}" height="${size}" src="data:image/svg+xml,${encodeURIComponent(image)}">`);
  await page.locator('img').evaluate((img) => img.decode());
  return page.screenshot({ omitBackground: true });
};

const files = [
  ['icons/icon-192.png', source, 192], ['icons/icon-512.png', source, 512],
  ['icons/maskable-192.png', full(0.8), 192], ['icons/maskable-512.png', full(0.8), 512],
  ['icons/apple-touch-icon.png', full(0.86), 180], ['icons/badge-72.png', badge, 72],
];
for (const [name, image, size] of files) writeFileSync(join(out, name), await render(image, size));
// iOS y algunos lectores piden esta ruta sin mirar el HTML.
writeFileSync(join(out, 'apple-touch-icon.png'), await render(full(0.86), 180));

/** `favicon.ico`, para lo que no entiende SVG: una cabecera, una ficha de 16 bytes por tamaño y los PNG detrás. */
const sizes = [16, 32, 48];
const images = [];
for (const size of sizes) images.push(await render(source, size));
const head = Buffer.alloc(6 + 16 * sizes.length);
head.writeUInt16LE(1, 2);
head.writeUInt16LE(sizes.length, 4);
let offset = head.length;
sizes.forEach((size, index) => {
  const at = 6 + 16 * index;
  head.writeUInt8(size, at);
  head.writeUInt8(size, at + 1);
  head.writeUInt16LE(1, at + 4);
  head.writeUInt16LE(32, at + 6);
  head.writeUInt32LE(images[index].length, at + 8);
  head.writeUInt32LE(offset, at + 12);
  offset += images[index].length;
});
writeFileSync(join(out, 'favicon.ico'), Buffer.concat([head, ...images]));
await browser.close();
