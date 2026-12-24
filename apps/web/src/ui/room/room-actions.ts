import { api, post, put } from '../../api/client.js';
import { askConfirm, askText } from '../sheet.jsx';
import { createElement } from 'react';
import { roomError, roomName } from './format.js';
import type { Room } from './types.js';

const path = (room: Room): string => `/api/machine-room/${encodeURIComponent(room.id)}`;

/** Cada una pregunta, lo hace y dice si se hizo. `null` es «se arrepintió»; un texto, lo que falló. */
export type Outcome = true | null | string;

export async function renameRoom(room: Room): Promise<Outcome> {
  const name = await askText({ title: 'Cambiar el nombre', label: 'Nombre de la sala', value: room.name ?? '', confirm: 'Guardar', maxLength: 100, oneLine: true });
  if (!name || name === room.name) return null;
  try { await put(`${path(room)}/name`, { name }); return true; } catch (e) { return roomError('No se pudo cambiar el nombre', e); }
}

export async function closeRoom(room: Room): Promise<Outcome> {
  const sure = await askConfirm({ title: `¿Cerrar «${roomName(room)}»?`, confirm: 'Cerrar la sala', cancel: 'Dejarla abierta', danger: true,
    body: createElement('p', null, 'Se desconectan todas las máquinas y se borra el contexto. Los mensajes se conservan y se pueden consultar.') });
  if (!sure) return null;
  try { await post(`${path(room)}/close`); return true; } catch (e) { return roomError('No se pudo cerrar la sala', e); }
}

export async function deleteRoom(room: Room): Promise<Outcome> {
  const sure = await askConfirm({ title: `¿Eliminar «${roomName(room)}»?`, confirm: 'Eliminar la sala', danger: true,
    body: createElement('p', null, 'Se borran sus mensajes y sus accesos. No se puede deshacer.') });
  if (!sure) return null;
  try { await api(path(room), { method: 'DELETE' }); return true; } catch (e) { return roomError('No se pudo eliminar la sala', e); }
}
