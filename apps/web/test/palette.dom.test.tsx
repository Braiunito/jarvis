/** «Ir a»: lo que se escribe lleva a donde dice, y Enter abre siempre lo que se ve marcado. */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { CommandPalette, openCommandPalette } from '../src/ui/command-palette.jsx';
import { rank } from '../src/ui/palette-rank.js';

let host: HTMLDivElement;
let root: Root;
const known = [
  { id: 'w1', title: 'mover el trabajo nocturno', ref: { host: 'zeta', provider: 'claude', sessionId: 's1' }, cwd: '/srv/app' },
  { id: 'w2', title: 'certificado caducado', ref: { host: 'beta', provider: 'codex', sessionId: 's2' }, cwd: '/srv/borde' },
];
const input = (): HTMLInputElement => host.querySelector('[role="combobox"]')!;
const marked = (): string | null | undefined => host.querySelector('[role="option"][aria-selected="true"]')?.textContent;
const type = (text: string): void => { act(() => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input(), text); input().dispatchEvent(new Event('input', { bubbles: true })); }); };
const press = (key: string): void => { act(() => { input().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); }); };

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(String(url).includes('/workspaces') ? { workspaces: known }
    : String(url).includes('/hosts') ? { hosts: [{ host: 'zeta', tmux: true, providers: ['claude'] }] } : { sessions: [] }), { headers: { 'content-type': 'application/json' } })));
  Element.prototype.scrollIntoView = vi.fn();
  window.history.replaceState(null, '', '/');
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><CommandPalette /></QueryClientProvider>); });
  await act(async () => { openCommandPalette(); await new Promise((resolve) => { setTimeout(resolve, 20); }); });
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

it('escribir y Enter seguido abre lo marcado: la pantalla antes que la sesión que la menciona', () => {
  type('trabajo');
  expect(marked()).toBe('Trabajo');
  press('Enter');
  expect(window.location.pathname).toBe('/runs');
});

it('encuentra sin tildes y por la carpeta, y las flechas dan la vuelta', () => {
  type('sesion');
  expect(marked()).toBe('Sesiones');
  type('borde');
  expect(marked()).toContain('certificado caducado');
  type('ze');
  const first = marked();
  press('ArrowUp');
  expect(marked()).not.toBe(first);
  press('ArrowDown');
  expect(marked()).toBe(first);
  expect(input().getAttribute('aria-activedescendant')).toBe(host.querySelector('[aria-selected="true"]')!.id);
});

it('lo que no está no se inventa', () => {
  type('xq');
  expect(host.querySelectorAll('[role="option"]')).toHaveLength(0);
  expect(host.textContent).toContain('Sigue escribiendo');
});

it('rank: todas las palabras, el nombre primero y lo del índice al final', () => {
  const list = [{ key: 'a', label: 'copias en zeta', words: '' }, { key: 'b', label: 'Zeta', words: '' }, { key: 'c', label: 'otra cosa', words: 'zeta' }, { key: 'd', label: 'sin parecido', words: '', matched: true }, { key: 'e', label: 'nada', words: '' }];
  expect(rank(list, 'zeta').map((one) => one.key)).toEqual(['b', 'a', 'c', 'd']);
  expect(rank(list, 'zeta copias').map((one) => one.key)).toEqual(['a', 'd']);
});
