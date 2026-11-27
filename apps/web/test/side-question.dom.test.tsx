import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { SideQuestion } from '../src/ui/side-question.jsx';

it('abre una pregunta independiente y muestra su respuesta', async () => {
  const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify(init?.method === 'POST' ? { id: 'q1' } : { status: 'completed', answer: 'Respuesta lateral', limited: true }), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<SideQuestion workspaceId="w1" model="gpt-6" />));
    await act(async () => host.querySelector('button')!.click());
    const field = host.querySelector('textarea')!;
    await act(async () => { Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, '¿Qué pasó?'); field.dispatchEvent(new Event('input', { bubbles: true })); });
    await act(async () => { [...host.querySelectorAll('button')].find((b) => b.textContent === 'Preguntar')!.click(); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 30)); });
    expect(host.textContent).toContain('Respuesta lateral');
    expect(host.textContent).toContain('una parte del contexto');
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});

it('acepta el comando /btw y conserva el borrador si ya hay una consulta en curso', async () => {
  vi.stubGlobal('fetch', vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => new Response(JSON.stringify(init?.method === 'POST' ? { id: 'q2' } : { status: 'running', limited: false }), { status: 200 })));
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<SideQuestion workspaceId="w1" model="" />));
    await act(async () => { window.dispatchEvent(new CustomEvent('jarvis:btw', { cancelable: true, detail: { workspaceId: 'w1', question: '¿Por qué?' } })); });
    expect(host.textContent).toContain('Consultando');
    let accepted = true;
    await act(async () => { accepted = window.dispatchEvent(new CustomEvent('jarvis:btw', { cancelable: true, detail: { workspaceId: 'w1', question: 'Otra' } })); });
    expect(accepted).toBe(false);
  } finally { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); }
});
