/** El reloj de lo que está en marcha: uno para toda la pantalla, y ninguno si nada se mueve. */
import { useEffect, useState } from 'react';

const listeners = new Set<(now: number) => void>();
let timer: number | undefined;

export function useNow(running: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now());
    listeners.add(setNow);
    timer ??= window.setInterval(() => {
      if (document.hidden) return;
      const at = Date.now();
      for (const listener of listeners) listener(at);
    }, 1000);
    return () => {
      listeners.delete(setNow);
      if (listeners.size === 0) { window.clearInterval(timer); timer = undefined; }
    };
  }, [running]);
  return now;
}
