import type { PermissionProfile } from '@jarvis/contracts';

const KEY = 'jarvis.permission-profile';

/** La preferencia es local al navegador; un valor desconocido vuelve a sólo lectura. */
export function readPermissionPreference(): PermissionProfile {
  try {
    const value = window.localStorage.getItem(KEY);
    return value === 'auto' || value === 'yolo' ? value : 'safe';
  } catch {
    return 'safe';
  }
}

export function savePermissionPreference(value: PermissionProfile): void {
  try { window.localStorage.setItem(KEY, value); } catch { /* El selector sigue funcionando en esta sesión. */ }
}
