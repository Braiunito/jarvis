import { afterEach, describe, expect, it, vi } from 'vitest';
import { readPermissionPreference, savePermissionPreference } from '../src/ui/permission-preference.js';

describe('preferencia de permisos', () => {
  afterEach(() => { window.localStorage.clear(); vi.restoreAllMocks(); });

  it('recupera lo elegido en el navegador', () => {
    expect(readPermissionPreference()).toBe('safe');
    savePermissionPreference('yolo');
    expect(readPermissionPreference()).toBe('yolo');
    savePermissionPreference('auto');
    expect(readPermissionPreference()).toBe('auto');
  });

  it('usa sólo lectura ante un valor inválido o almacenamiento inaccesible', () => {
    window.localStorage.setItem('jarvis.permission-profile', 'desconocido');
    expect(readPermissionPreference()).toBe('safe');
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readPermissionPreference()).toBe('safe');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    expect(() => savePermissionPreference('auto')).not.toThrow();
  });
});
