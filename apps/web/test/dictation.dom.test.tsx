/** Dictar en la caja de escribir: el texto cae donde toca, en orden, y nada se pierde si algo falla. */
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Composer } from '../src/ui/composer.jsx';
import { MicrophoneError, type OpenMicrophone } from '../src/ui/dictation/microphone.js';

const mic = vi.hoisted(() => ({ open: vi.fn(), closed: 0, hooks: null as OpenMicrophone | null }));
vi.mock('../src/ui/dictation/microphone.js', async (original) => ({
  ...(await original<object>()),
  openMicrophone: mic.open,
  // El tono viaja en el primer valor: aquí no se prueba el sonido, sino qué se hace con él.
  toPcm: async (samples: Float32Array) => Int16Array.of(Math.round(samples.find((value) => value > 0.05)! * 100)),
}));

const WORDS: Record<number, string> = { 10: 'Haz commit.', 20: 'Y despliega.', 30: '' };
let host: HTMLElement;
let root: Root;
let offered: boolean;
let broken: number;
let refused: boolean;
let sent: string[];
let requests: string[];

beforeEach(() => {
  offered = true; broken = 0; refused = false; sent = []; requests = [];
  mic.closed = 0; mic.hooks = null;
  mic.open.mockReset().mockImplementation(async (hooks: OpenMicrophone) => { mic.hooks = hooks; return { rate: 1000, close: () => { mic.closed += 1; } }; });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    requests.push(url);
    if (url === '/api/dictation' && init?.method !== 'POST') return json({ available: offered });
    if (url !== '/api/dictation') return json({}, 202);
    if (refused) return json({ error: { code: 'BAD_REQUEST', message: 'Ese audio no se puede leer.', retryable: false, requestId: 'r' } }, 400);
    if (broken) { broken -= 1; return json({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'El dictado no contesta.', retryable: true, requestId: 'r' } }, 502); }
    const bytes = await new Promise<ArrayBuffer>((resolve) => { const reader = new FileReader(); reader.onload = () => resolve(reader.result as ArrayBuffer); reader.readAsArrayBuffer(init!.body as Blob); });
    return json({ text: WORDS[new Int16Array(bytes)[0]!] });
  }));
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

function Box({ initial }: { initial: string }) {
  const [value, setValue] = useState(initial);
  return <Composer value={value} onChange={setValue} onSubmit={() => { sent.push(value); setValue(''); }} placeholder="Escribe" label="Mensaje" submitLabel="Enviar" controls={<button type="button">Modelo</button>} />;
}
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
const show = async (initial = '') => {
  await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Box initial={initial} /></QueryClientProvider>));
  await settle();
};
const button = (name: string) => [...host.querySelectorAll('button')].find((one) => (one.getAttribute('aria-label') ?? one.textContent) === name);
const press = async (name: string) => { await act(async () => button(name)!.click()); await settle(); };
const field = () => host.querySelector('textarea')!;
/** Un segundo de voz con ese tono y, si se pide, la pausa que cierra la frase. */
const say = async (tone: number, pause = true) => {
  await act(async () => {
    const block = (level: number) => mic.hooks!.onBlock(new Float32Array(20).fill(level));
    for (let i = 0; i < 50; i += 1) block(tone / 100);
    for (let i = 0; pause && i < 50; i += 1) block(0.001);
  });
  await settle();
};

it('cada frase cae al hacer la pausa, detrás de lo escrito', async () => {
  await show('Mira esto.');
  await press('Dictar');
  expect(requests).toContain('/api/dictation/warm');
  expect(button('Parar de dictar')).toBeTruthy();
  await say(10);
  expect(field().value).toBe('Mira esto. Haz commit.');
  await say(20, false);
  expect(field().value).toBe('Mira esto. Haz commit.');
  await press('Parar de dictar');
  expect(field().value).toBe('Mira esto. Haz commit. Y despliega.');
  expect(mic.closed).toBe(1);
  expect(button('Dictar')).toBeTruthy();
});

it('cae donde estaba el cursor, y lo siguiente va detrás', async () => {
  await show('Antes después');
  field().focus();
  field().setSelectionRange(5, 5);
  field().blur();
  await press('Dictar');
  await say(10); await say(20);
  expect(field().value).toBe('Antes Haz commit. Y despliega. después');
});

it('enviar mientras se dicta espera a lo último que se ha dicho', async () => {
  await show();
  expect(button('Enviar')!.disabled).toBe(true);
  await press('Dictar');
  await say(10); await say(20, false);
  await press('Enviar');
  expect(sent).toEqual(['Haz commit. Y despliega.']);
  expect(mic.closed).toBe(1);
  expect(field().value).toBe('');
});

it('enviar sin haber dicho nada no manda nada', async () => {
  await show();
  await press('Dictar');
  await press('Enviar');
  expect(sent).toEqual([]);
  expect(button('Dictar')).toBeTruthy();
});

it('un fallo no pierde lo dicho: se repite y sale en su orden', async () => {
  await show();
  await press('Dictar');
  broken = 2;
  await say(10);
  expect(host.querySelector('[role="alert"]')).toBeTruthy();
  await say(20, false);
  // Con la frase siguiente se intenta otra vez; vuelve a fallar, y entonces no se manda nada a medias.
  await press('Enviar');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('El dictado no contesta.');
  expect(sent).toEqual([]);
  await press('Reintentar');
  expect(field().value).toBe('Haz commit. Y despliega.');
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(sent).toEqual([]);
});

it('una frase que no se puede leer no atasca las demás', async () => {
  await show();
  await press('Dictar');
  refused = true;
  await say(10);
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('Ese audio no se puede leer.');
  expect(button('Reintentar')).toBeUndefined();
  refused = false;
  await say(20);
  expect(field().value).toBe('Y despliega.');
});

it('sin permiso lo explica y la caja sigue como estaba', async () => {
  await show('hola');
  mic.open.mockRejectedValueOnce(new MicrophoneError('El navegador no deja usar el micrófono.'));
  await press('Dictar');
  expect(host.querySelector('[role="alert"]')!.textContent).toContain('El navegador no deja usar el micrófono.');
  expect(button('Dictar')).toBeTruthy();
  await press('Enviar');
  expect(sent).toEqual(['hola']);
});

it('irse de la pantalla cierra el micrófono, también si aún se estaba abriendo', async () => {
  await show();
  await press('Dictar');
  await act(async () => root.render(null));
  expect(mic.closed).toBe(1);

  let open!: () => void;
  mic.open.mockImplementationOnce(() => new Promise((resolve) => { open = () => resolve({ rate: 1000, close: () => { mic.closed += 1; } }); }));
  await show();
  await press('Dictar');
  await act(async () => root.render(null));
  await act(async () => open());
  expect(mic.closed).toBe(2);
});

it('se cierra solo si nadie habla, y Escape lo para', async () => {
  await show();
  await press('Dictar');
  await act(async () => { for (let i = 0; i < 2300; i += 1) mic.hooks!.onBlock(new Float32Array(20).fill(0.001)); });
  await settle();
  expect(mic.closed).toBe(1);
  await press('Dictar');
  await act(async () => button('Parar de dictar')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
  expect(mic.closed).toBe(2);
});

it('sin el servicio no hay micrófono', async () => {
  offered = false;
  await show();
  expect(button('Dictar')).toBeUndefined();
});
