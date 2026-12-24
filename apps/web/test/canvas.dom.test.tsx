import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { Markdown, MessageCanvases } from '../src/ui/markdown.jsx';

it('abre el HTML en un marco aislado y permite editar la vista previa', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Markdown source={'Visual:\n\n```jarvis-canvas\n<h1>Hola</h1>\n```'} />));
    const frame = host.querySelector('iframe')!;
    expect(frame).not.toBeNull();
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.getAttribute('src')).toBe('/canvas-frame.html');
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('iframe')).toBeNull();
    await act(async () => host.querySelector('button')!.click());
    await act(async () => [...host.querySelectorAll('button')].find((button) => button.getAttribute('aria-label') === 'Editar el código')!.click());
    expect(host.querySelector('textarea')?.value).toBe('<h1>Hola</h1>');
    await act(async () => root.render(<MessageCanvases source={'Texto\n\n```jarvis-canvas\n<p>Anterior</p>\n```'} />));
    expect(host.querySelector('iframe')).not.toBeNull();
  } finally { act(() => root.unmount()); host.remove(); }
});
