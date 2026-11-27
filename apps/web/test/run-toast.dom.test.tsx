import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Run } from '@jarvis/contracts';
import { RunToast } from '../src/ui/run-toast.jsx';

it('avisa al terminar un trabajo observado y no al abrir uno ya terminado', async () => {
  vi.useFakeTimers();
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const run = (status: Run['status']) => [{ id: 'r1', status } as Run];
  try {
    await act(async () => { root.render(<RunToast runs={run('completed')} />); });
    expect(host.textContent).toBe('');
    await act(async () => { root.render(<RunToast runs={run('running')} />); });
    expect(host.textContent).toBe('');
    await act(async () => { root.render(<RunToast runs={run('completed')} />); });
    expect(host.textContent).toContain('Trabajo terminado');
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(host.textContent).toBe('');
  } finally { act(() => root.unmount()); host.remove(); vi.useRealTimers(); }
});
