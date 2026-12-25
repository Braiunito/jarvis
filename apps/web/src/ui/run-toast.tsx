import { useEffect, useLayoutEffect, useRef, useState, type JSX } from 'react';
import type { Run } from '@jarvis/contracts';
import { isRunLive, RUN_STATUS } from './labels.js';
import { ACTION_ICON, Glyph } from './icons.jsx';

/**
 * Sólo informa transiciones observadas, nunca trabajos terminados antes de abrir la sesión.
 *
 * Quien está leyendo lo último ya ve que acabó: sólo se dice en voz alta. En un teléfono, el aviso le
 * tapaba justo su mensaje.
 */
export function RunToast({ runs, away }: { runs: Run[]; away: boolean }): JSX.Element | null {
  const previous = useRef<Map<string, Run['status']> | null>(null);
  const [notice, setNotice] = useState<{ id: string; status: Run['status'] } | null>(null);
  const [top, setTop] = useState(72);
  useLayoutEffect(() => {
    if (!notice) return;
    const header = document.querySelector<HTMLElement>('.topbar');
    const update = (): void => setTop(Math.max(0, header?.getBoundingClientRect().bottom ?? 60) + 12);
    update();
    const observer = header && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (header) observer?.observe(header);
    window.addEventListener('resize', update);
    return () => { observer?.disconnect(); window.removeEventListener('resize', update); };
  }, [notice]);
  useEffect(() => {
    const before = previous.current;
    previous.current = new Map(runs.map((run) => [run.id, run.status]));
    if (!before) return;
    const completed = runs.find((run) => {
      const old = before.get(run.id);
      return old !== undefined && isRunLive(old) && !isRunLive(run.status) && !run.steeredIntoRunId;
    });
    if (completed) setNotice({ id: completed.id, status: completed.status });
  }, [runs]);
  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(timeout);
  }, [notice]);
  if (!notice) return null;
  const status = RUN_STATUS[notice.status];
  if (notice.status === 'completed' && !away) return <p className="visually-hidden" role="status">Trabajo terminado</p>;
  return <div className={`run-toast ${status.tone}`} role="status" style={{ top }}>
    <Glyph icon={notice.status === 'completed' ? ACTION_ICON.approve : ACTION_ICON.info} />
    <span>{notice.status === 'completed' ? 'Trabajo terminado' : `Trabajo: ${status.name.toLowerCase()}`}</span>
    <button type="button" className="btn small ghost" aria-label="Cerrar aviso" onClick={() => setNotice(null)}><Glyph icon={ACTION_ICON.reject} /></button>
  </div>;
}
