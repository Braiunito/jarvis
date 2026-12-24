import { ApiError, UnauthenticatedError } from '../../api/client.js';
import type { Member, Message, Receipt, Room } from './types.js';

export const roomName = (room: Room): string => room.name?.trim() || `Sala ${room.id.slice(0, 8)}`;

export const dayKey = (date: string): string => new Date(date).toLocaleDateString('en-CA');
const DAY = new Intl.DateTimeFormat('es', { weekday: 'long', day: 'numeric', month: 'long' });
const FULL_DAY = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'long', year: 'numeric' });
/** «Hoy», «Ayer», «martes, 3 de marzo» y, si es de otro año, con el año. */
export function dayLabel(date: string, now = Date.now()): string {
  const key = dayKey(date);
  if (key === dayKey(new Date(now).toISOString())) return 'Hoy';
  if (key === dayKey(new Date(now - 86_400_000).toISOString())) return 'Ayer';
  const day = new Date(date);
  return (day.getFullYear() === new Date(now).getFullYear() ? DAY : FULL_DAY).format(day);
}
const HOUR = new Intl.DateTimeFormat('es', { hour: '2-digit', minute: '2-digit' });
export const messageTime = (date: string): string => HOUR.format(new Date(date));
const MOMENT = new Intl.DateTimeFormat('es', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
export const fullTime = (date: string): string => MOMENT.format(new Date(date));

/** Qué falló y qué hacer. El código y la referencia van al final: sirven para buscarlo en el registro. */
export function roomError(action: string, error: unknown): string {
  if (error instanceof UnauthenticatedError) return `${action}: la sesión venció. Vuelve a entrar.`;
  if (error instanceof ApiError) {
    const detail = error.status >= 500 ? 'el servidor no está disponible en este momento' : error.message;
    const request = error.requestId && error.requestId !== 'unknown' ? `, referencia ${error.requestId}` : '';
    return `${action}: ${detail} (HTTP ${error.status}${request}).`;
  }
  return `${action}: no se pudo conectar con Jarvis. Comprueba tu conexión.`;
}

/** Identifica un envío: repetirlo tras un corte no duplica el mensaje. */
export const newOperation = (): string => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `op-${Date.now()}-${Math.random().toString(36).slice(2)}`);

const RECENT_MS = 45_000;
export const isRecent = (at: string | null | undefined): boolean => Boolean(at) && Date.now() - Date.parse(at!) < RECENT_MS;
export const isPresent = (member: Member): boolean => !member.revoked_at && isRecent(member.seen_at);

/** Un «trabajando» de hace diez minutos no es trabajar: sin contacto reciente no se afirma. */
export function presence(member: Member): string {
  if (member.revoked_at) return 'Acceso revocado';
  if (!member.seen_at) return 'Sin conectar';
  if (!isRecent(member.seen_at)) return 'Sin contacto';
  return member.status === 'working' ? 'Trabajando' : member.status === 'idle' ? 'Esperando' : 'Conectada';
}

export interface ReceiptSummary { step: 'sent' | 'received' | 'read'; label: string; detail: string }

/** Las palomitas: una es enviado, dos es recibido por todos y dos azules, leído por todos. */
export function receiptSummary(receipts: Receipt[], nameOf: (id: string) => string): ReceiptSummary {
  const received = receipts.length > 0 && receipts.every((receipt) => Boolean(receipt.received_at));
  const read = received && receipts.every((receipt) => Boolean(receipt.read_at));
  return {
    step: read ? 'read' : received ? 'received' : 'sent',
    label: receipts.length === 0 ? 'Enviado, sin confirmaciones disponibles' : read ? 'Leído por todos' : received ? 'Recibido por todos' : 'Enviado, pendiente de recepción',
    detail: receipts.map((receipt) => `${nameOf(receipt.member_id)}: ${receipt.read_at ? 'lectura confirmada'
      : receipt.queued_at ? 'enviado a la sesión, lectura sin confirmar' : receipt.received_at ? 'recibido por el receptor' : 'pendiente de recepción'}`).join('\n'),
  };
}

/** `@Nombre`, o `@Nombre#abcd` si hay dos que se llaman igual. */
export function mentionTokens(members: Member[]): Array<{ id: string; token: string }> {
  const active = members.filter((member) => !member.removed_at);
  return active.map((member) => ({ id: member.id, token: active.filter((other) => other.name === member.name).length > 1 ? `@${member.name}#${member.id.slice(0, 4)}` : `@${member.name}` }));
}

/**
 * El número de cada participante, que decide su color y su lado. Se guarda por sala para que nadie
 * cambie de color porque otro se fue o porque se cargaron mensajes anteriores.
 */
export function roomIdentities(roomId: string, members: Member[], messages: Message[]): Record<string, number> {
  const key = `jarvis.room.identities.${roomId}`;
  const saved: Record<string, number> = {};
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(key) ?? '{}');
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      for (const [id, value] of Object.entries(parsed)) if (Number.isSafeInteger(value) && (value as number) >= 0 && (value as number) < 10_000 && !Object.values(saved).includes(value as number)) saved[id] = value as number;
    }
  } catch { /* Sin almacenamiento se usan las identidades de la conversación actual. */ }
  let changed = false;
  for (const id of [...members.map((member) => member.id), ...messages.map((message) => message.sender)]) {
    if (id === 'user' || id === 'system' || saved[id] !== undefined) continue;
    let next = 0;
    while (Object.values(saved).includes(next)) next += 1;
    saved[id] = next;
    changed = true;
  }
  if (changed) try { window.localStorage.setItem(key, JSON.stringify(saved)); } catch { /* El chat sigue disponible. */ }
  return saved;
}
