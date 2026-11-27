import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it } from 'vitest';
import { Markdown, MessageCanvases } from '../src/ui/markdown.jsx';

it('abre el HTML en un marco aislado y permite editar la vista previa', async () => {
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<Markdown source={'Visual:\n\n```jarvis-canvas\n<h1>Hola</h1>\n```'} />));
    expect(host.querySelector('iframe')).toBeNull();
    await act(async () => host.querySelector('button')!.click());
    const frame = host.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.srcdoc).toContain("connect-src 'none'");
    expect(frame.srcdoc).toContain('<h1>Hola</h1>');
    await act(async () => [...host.querySelectorAll('button')].find((button) => button.textContent === 'Editar código')!.click());
    expect(host.querySelector('textarea')?.value).toBe('<h1>Hola</h1>');
    await act(async () => root.render(<MessageCanvases source={'Texto\n\n```jarvis-canvas\n<p>Anterior</p>\n```'} />));
    expect(host.textContent).toContain('Abrir canvas');
  } finally { act(() => root.unmount()); host.remove(); }
});
