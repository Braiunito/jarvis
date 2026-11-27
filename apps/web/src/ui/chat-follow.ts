import { useCallback, useEffect, useRef } from 'react';

/** Sigue la conversación mientras la persona no se haya apartado del final. */
export function useChatFollow(sessionId: string, ready: boolean) {
  const thread = useRef<HTMLDivElement | null>(null);
  const follow = useRef(true);
  const programmatic = useRef(false);
  const frame = useRef<number | null>(null);

  const scrollToLatest = useCallback(() => {
    follow.current = true;
    if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    frame.current = window.requestAnimationFrame(() => {
      frame.current = null;
      programmatic.current = true;
      window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' });
      window.requestAnimationFrame(() => { programmatic.current = false; });
    });
  }, []);

  useEffect(() => {
    if (!ready || !thread.current) return;
    follow.current = true;
    const node = thread.current;
    const onScroll = (): void => {
      if (programmatic.current) return;
      const remaining = document.documentElement.scrollHeight - window.innerHeight - window.scrollY;
      follow.current = remaining < 100;
    };
    const onWheel = (event: WheelEvent): void => {
      // Desplazar un panel interno no expresa intención de mover toda la conversación.
      let element = event.target instanceof Element ? event.target : null;
      while (element && element !== node && element !== document.body) {
        const style = window.getComputedStyle(element);
        if (/(auto|scroll)/.test(style.overflowY) && element.scrollHeight > element.clientHeight) return;
        element = element.parentElement;
      }
      if (event.deltaY < 0) follow.current = false;
    };
    const onTouchStart = (): void => { programmatic.current = false; };
    const update = (): void => { if (follow.current) scrollToLatest(); };
    const resize = new ResizeObserver(update);
    const mutations = new MutationObserver(update);
    resize.observe(node);
    mutations.observe(node, { childList: true, subtree: true, characterData: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('wheel', onWheel, { passive: true });
    window.addEventListener('touchstart', onTouchStart, { passive: true });
    scrollToLatest();
    return () => {
      resize.disconnect(); mutations.disconnect();
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('wheel', onWheel);
      window.removeEventListener('touchstart', onTouchStart);
      if (frame.current !== null) window.cancelAnimationFrame(frame.current);
    };
  }, [sessionId, ready, scrollToLatest]);

  return { thread, scrollToLatest };
}
