import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { useSidebar } from '../src/ui/sidebar.js';

let host: HTMLElement;
let root: Root;
beforeEach(() => { window.localStorage.clear(); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });

function Probe({ wide }: { wide: boolean }): React.JSX.Element {
  const { tucked, toggle } = useSidebar(wide);
  return <><button type="button" onClick={toggle}>{tucked ? 'recogida' : 'puesta'}</button><div className="xterm"><textarea /></div></>;
}
const show = (wide = true) => act(async () => root.render(<Probe wide={wide} />));
const press = (target: Element, extra: KeyboardEventInit = {}) => act(async () => { target.dispatchEvent(new KeyboardEvent('keydown', { key: 'b', ctrlKey: true, bubbles: true, cancelable: true, ...extra })); });
const now = () => host.querySelector('button')!.textContent;

it('se recoge y se pone con el botón o con Ctrl+B, y se recuerda', async () => {
  await show();
  expect(now()).toBe('puesta');
  await act(async () => host.querySelector('button')!.click());
  expect(now()).toBe('recogida');
  await press(document.body);
  expect(now()).toBe('puesta');
  await press(document.body, { shiftKey: true });
  await press(host.querySelector('textarea')!);
  expect(now()).toBe('puesta');
  await press(document.body);
  act(() => root.unmount());
  root = createRoot(host);
  await show();
  expect(now()).toBe('recogida');
});

it('donde no cabe la lista no hay nada recogido, ni atajo', async () => {
  window.localStorage.setItem('jarvis.sidebar', 'tucked');
  await show(false);
  expect(now()).toBe('puesta');
  await press(document.body);
  expect(window.localStorage.getItem('jarvis.sidebar')).toBe('tucked');
  await show(true);
  expect(now()).toBe('recogida');
});
