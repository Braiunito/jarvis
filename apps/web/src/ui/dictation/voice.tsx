/** La voz mientras se dicta: se ve que entra, que es lo único que hay que saber para seguir hablando. */
import type { JSX } from 'react';
import { useEffect, useRef } from 'react';
import { prefersStill } from '../media.js';
import type { Dictation } from './use-dictation.js';

const BAR = 3;
const GAP = 3;
/** Cada barra junta tres trozos de 20 ms: con una por trozo la onda pasa volando. */
const PER_BAR = 3;
/** Del volumen a la altura: que hablar bajo se vea y hablar normal no llene la fila. */
const tall = (level: number): number => Math.min(1, 2.6 * level ** 0.6);

export function Voice({ onLevel }: { onLevel: Dictation['onLevel'] }): JSX.Element {
  const canvas = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const still = prefersStill();
    const history: number[] = [];
    let peak = 0;
    let taken = 0;
    const draw = (): void => {
      const element = canvas.current;
      const pen = element?.getContext('2d');
      if (!element || !pen) return;
      const scale = window.devicePixelRatio || 1;
      const width = element.clientWidth;
      const height = element.clientHeight;
      element.width = Math.round(width * scale);
      element.height = Math.round(height * scale);
      pen.scale(scale, scale);
      pen.fillStyle = getComputedStyle(element).color;
      const count = Math.floor((width + GAP) / (BAR + GAP));
      const latest = history.at(-1) ?? 0;
      for (let index = 0; index < count; index += 1) {
        // Sin movimiento, un medidor quieto que se llena; con él, la onda que va pasando.
        const level = still ? (index / count < latest ? 0.6 : 0) : history[history.length - count + index] ?? 0;
        const size = Math.max(BAR, level * height);
        pen.globalAlpha = level ? 1 : 0.35;
        pen.beginPath();
        pen.roundRect(index * (BAR + GAP), (height - size) / 2, BAR, size, BAR / 2);
        pen.fill();
      }
    };
    draw();
    onLevel((level) => {
      peak = Math.max(peak, level);
      taken += 1;
      if (taken < PER_BAR) return;
      history.push(tall(peak));
      if (history.length > 400) history.splice(0, 200);
      peak = 0; taken = 0;
      draw();
    });
    return () => onLevel(null);
  }, [onLevel]);
  return <canvas ref={canvas} className="voice" aria-hidden="true" />;
}
