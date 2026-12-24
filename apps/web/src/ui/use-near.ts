/** ¿Esto está ya en pantalla, o a punto? Lo que cuesta pedir se pide entonces, y una sola vez. */
import { useEffect, useState, type RefObject } from 'react';

export function useNear(target: RefObject<Element | null>, margin = '400px'): boolean {
  const [near, setNear] = useState(false);
  useEffect(() => {
    const element = target.current;
    if (near || !element) return undefined;
    if (typeof IntersectionObserver === 'undefined') { setNear(true); return undefined; }
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: margin });
    observer.observe(element);
    return () => observer.disconnect();
  }, [margin, near, target]);
  return near;
}
