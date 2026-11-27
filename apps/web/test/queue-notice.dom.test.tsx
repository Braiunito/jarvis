import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { QueueNotice } from '../src/screens/workspace.jsx';

it('explica la espera y permite volver al trabajo que está en curso', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const target = document.createElement('div'); target.id = 'turn-rrunning'; document.body.append(target);
  const scroll = vi.fn(); target.scrollIntoView = scroll;
  const root = createRoot(host);
  try {
    await act(async () => root.render(<QueueNotice blockingRunId="running" />));
    expect(host.textContent).toContain('cuando termine el trabajo anterior');
    await act(async () => host.querySelector('button')!.click());
    expect(scroll).toHaveBeenCalledOnce();
    await act(async () => root.render(<QueueNotice />));
    expect(host.textContent).toContain('cuando haya disponibilidad');
    expect(host.querySelector('button')).toBeNull();
  } finally { act(() => root.unmount()); target.remove(); host.remove(); }
});
