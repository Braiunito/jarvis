/**
 * La cara de cada participante.
 *
 * Se dibuja aquí a partir de su identificador: siempre la misma para la misma máquina, sin pedirle
 * nada a nadie. Antes venía de un servicio de fuera, que así sabía qué salas había y cuándo se
 * miraban, y que cuando no respondía dejaba el hueco.
 */
import type { JSX } from 'react';

const HEADS = [
  'M5 11a4 4 0 0 1 4-4h6a4 4 0 0 1 4 4v5a4 4 0 0 1-4 4H9a4 4 0 0 1-4-4z',
  'M12 6.5a7.5 7.5 0 0 1 7.5 7.5v3a3 3 0 0 1-3 3h-9a3 3 0 0 1-3-3v-3A7.5 7.5 0 0 1 12 6.5z',
  'M8 7h8l4 5v5l-3 3H7l-3-3v-5z',
  'M4.5 9a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v5a6 6 0 0 1-6 6h-3a6 6 0 0 1-6-6z',
];
const ANTENNAS = ['M12 7V3.5M10.5 3.5h3', 'M8 7 6 3.5M16 7l2-3.5', 'M12 7V5a2 2 0 0 1 2-2h1.5', 'M4.5 11.5h-2v4M19.5 11.5h2v4'];
const EYES = [
  <><circle cx="9.3" cy="12.6" r="1.5" /><circle cx="14.7" cy="12.6" r="1.5" /></>,
  <rect x="7.6" y="11.3" width="8.8" height="2.7" rx="1.35" />,
  <><rect x="7.9" y="11" width="2.6" height="3.2" rx="0.6" /><rect x="13.5" y="11" width="2.6" height="3.2" rx="0.6" /></>,
  <><circle cx="9" cy="12.6" r="2" /><rect x="13" y="11.9" width="3.4" height="1.5" rx="0.7" /></>,
  <circle cx="12" cy="12.4" r="2.3" />,
];
const MOUTHS = ['M9.5 17h5', 'M9.8 16.6c1.3 1.2 3.1 1.2 4.4 0', 'M9 17h1.4M11.3 17h1.4M13.6 17H15', 'M10.8 17h2.4'];

const seed = (text: string): number => {
  let hash = 2_166_136_261;
  for (const letter of text) hash = Math.imul(hash ^ letter.codePointAt(0)!, 16_777_619);
  return (hash ^ (hash >>> 13)) >>> 0;
};

export function Robot({ id, size = 26 }: { id: string; size?: number }): JSX.Element {
  const value = seed(id);
  return (
    <svg className="robot" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={ANTENNAS[(value >>> 4) % 4]} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d={HEADS[value % 4]} fill="currentColor" />
      <g className="robot-face">{EYES[(value >>> 8) % 5]}</g>
      <path className="robot-mouth" d={MOUTHS[(value >>> 12) % 4]} fill="none" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}
