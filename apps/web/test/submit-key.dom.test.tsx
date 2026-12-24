import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, expect, it, vi } from 'vitest';
import { Composer } from '../src/ui/composer.jsx';

afterEach(() => vi.unstubAllGlobals());

async function press(init: KeyboardEventInit, coarse = false): Promise<{ sent: number; newline: boolean }> {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: coarse && query.includes('coarse') }));
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const submit = vi.fn();
  try {
    // Con controles, que es la forma del compositor de una sesión: ahí Enter no enviaba.
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Composer value="hola" onChange={() => undefined} onSubmit={submit} placeholder="" label="m" submitLabel="Enviar" controls={<span />} /></QueryClientProvider>));
    const event = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init });
    await act(async () => { host.querySelector('textarea')!.dispatchEvent(event); });
    return { sent: submit.mock.calls.length, newline: !event.defaultPrevented };
  } finally { act(() => root.unmount()); host.remove(); }
}

it('en escritorio Enter envía y Shift+Enter salta de línea', async () => {
  expect(await press({})).toEqual({ sent: 1, newline: false });
  expect(await press({ shiftKey: true })).toEqual({ sent: 0, newline: true });
});

it('en un teléfono Enter salta de línea', async () => {
  expect(await press({}, true)).toEqual({ sent: 0, newline: true });
  expect(await press({ ctrlKey: true }, true)).toEqual({ sent: 1, newline: false });
});
