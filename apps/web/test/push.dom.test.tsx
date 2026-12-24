/** Activar las notificaciones: lo que falla en el navegador se repite una vez y se cuenta con algo que hacer. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PushServiceError, pushServiceHelp, subscribeThisDevice } from '../src/api/push.js';

const made = { toJSON: () => ({ endpoint: 'https://push.example/1', keys: { p256dh: 'a', auth: 'b' } }) };
const refused = (name: string): Error => Object.assign(new Error('Registration failed - push service error'), { name });
let subscribe: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.useFakeTimers();
  subscribe = vi.fn();
  const registration = { pushManager: { subscribe, getSubscription: async () => null } };
  vi.stubGlobal('Notification', { requestPermission: async () => 'granted', permission: 'granted' });
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { register: async () => registration, ready: Promise.resolve(registration) } });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); Reflect.deleteProperty(navigator, 'serviceWorker'); });

async function activate(): Promise<unknown> {
  const result = subscribeThisDevice('BOr0').catch((error: unknown) => error);
  await vi.advanceTimersByTimeAsync(2000);
  return result;
}

it('si el servicio falla a la primera, se prueba otra vez', async () => {
  subscribe.mockRejectedValueOnce(refused('AbortError')).mockResolvedValueOnce(made);
  expect(await activate()).toMatchObject({ endpoint: 'https://push.example/1' });
  expect(subscribe).toHaveBeenCalledTimes(2);
});

it('si vuelve a fallar, dice qué mirar y conserva el error del navegador', async () => {
  subscribe.mockRejectedValue(refused('AbortError'));
  const error = await activate();
  expect(error).toBeInstanceOf(PushServiceError);
  expect((error as Error).message).toContain('(Registration failed - push service error)');
  expect(subscribe).toHaveBeenCalledTimes(2);
});

it('un permiso negado no se insiste', async () => {
  subscribe.mockRejectedValue(refused('NotAllowedError'));
  expect(await activate()).toMatchObject({ name: 'NotAllowedError' });
  expect(subscribe).toHaveBeenCalledOnce();
});

it('el consejo es el del navegador que lo da', () => {
  expect(pushServiceHelp('x', 'Mozilla/5.0 (Linux; Android 14) XiaoMi/MiuiBrowser/14.2', false)).toContain('Abre Jarvis en Chrome');
  expect(pushServiceHelp('x', 'Mozilla/5.0 (Linux; Android 10; K) Chrome/159.0.0.0 Mobile', false)).toContain('Google Play');
  expect(pushServiceHelp('x', 'Mozilla/5.0 (Linux; Android 10; K) Chrome/159.0.0.0 Mobile', true)).toContain('En Brave');
});
