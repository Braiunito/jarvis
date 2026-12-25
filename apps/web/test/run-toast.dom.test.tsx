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
    await act(async () => { root.render(<RunToast runs={run('completed')} away />); });
    expect(host.textContent).toBe('');
    await act(async () => { root.render(<RunToast runs={run('running')} away />); });
    expect(host.textContent).toBe('');
    await act(async () => { root.render(<RunToast runs={run('completed')} away />); });
    expect(host.textContent).toContain('Trabajo terminado');
    await act(async () => { vi.advanceTimersByTime(5000); });
    expect(host.textContent).toBe('');
  } finally { act(() => root.unmount()); host.remove(); vi.useRealTimers(); }
});

it('a quien está leyendo lo último no le tapa la conversación, salvo que haya fallado', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const show = (status: Run['status']) => act(async () => { root.render(<RunToast runs={[{ id: 'r1', status } as Run]} away={false} />); });
  try {
    await show('running'); await show('completed');
    expect(host.querySelector('.run-toast')).toBeNull();
    expect(host.querySelector('[role=status]')!.textContent).toBe('Trabajo terminado');
    await show('running'); await show('failed');
    expect(host.querySelector('.run-toast')).not.toBeNull();
  } finally { act(() => root.unmount()); host.remove(); }
});
