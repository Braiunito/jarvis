import { useEffect, useRef, useState, type JSX } from 'react';
import type { Run } from '@jarvis/contracts';
import { isRunLive, RUN_STATUS } from './labels.js';
import { ACTION_ICON, Glyph } from './icons.jsx';

/** Sólo informa transiciones observadas, nunca trabajos terminados antes de abrir la sesión. */
export function RunToast({ runs }: { runs: Run[] }): JSX.Element | null {
  const previous = useRef<Map<string, Run['status']> | null>(null);
  const [notice, setNotice] = useState<{ id: string; status: Run['status'] } | null>(null);
  useEffect(() => {
    const before = previous.current;
    previous.current = new Map(runs.map((run) => [run.id, run.status]));
    if (!before) return;
    const completed = runs.find((run) => {
      const old = before.get(run.id);
      return old !== undefined && isRunLive(old) && !isRunLive(run.status);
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
  return <div className={`run-toast ${status.tone}`} role="status">
    <Glyph icon={notice.status === 'completed' ? ACTION_ICON.approve : ACTION_ICON.info} />
    <span>{notice.status === 'completed' ? 'Trabajo terminado' : `Trabajo: ${status.name.toLowerCase()}`}</span>
    <button type="button" className="btn small ghost" aria-label="Cerrar aviso" onClick={() => setNotice(null)}><Glyph icon={ACTION_ICON.reject} /></button>
  </div>;
}
