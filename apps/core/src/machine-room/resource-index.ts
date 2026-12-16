/**
 * Versión y huella de cada cliente publicado. Un test las compara con los ficheros: cambiar un
 * cliente obliga a subir aquí (y en el propio cliente) la versión, y `doctor` detecta copias viejas.
 */
export const ROOM_CLIENTS = {
  'linux-receiver': { file: 'receiver.txt', version: '4.0', sha256: 'f1a0be4e9fc9526330fb2919d12de31550fb1ace69af8ce53a752ea89c939ade' },
  'windows-client': { file: 'windows-client.txt', version: 'windows-4.0', sha256: '18065bfc091fe06832ac15e1bb2801ad7663f336fda9874e372b7c91a186e82d' },
} as const;
const published = (id: keyof typeof ROOM_CLIENTS) => ({ version: ROOM_CLIENTS[id].version, sha256: ROOM_CLIENTS[id].sha256 });

/**
 * Qué ofrece cada cliente, por sistema, proveedor y modo. Un test comprueba que cada comando que se
 * promete existe en el cliente que se instala: no se anuncia nada que el cliente no tenga.
 */
const COMMON = ['join', 'state', 'rules', 'ack', 'reply', 'done', 'history', 'members', 'whoami', 'doctor', 'profiles', 'presence', 'proposals', 'propose', 'vote', 'revise', 'withdraw', 'tasks', 'task-new', 'take', 'block', 'unblock', 'handoff', 'accept-handoff', 'deliver', 'accept'];
export const ROOM_COMPATIBILITY = [
  { system: 'linux/macos', provider: 'claude', client: 'linux-receiver', wake: 'local socket (experimental; the socket does not confirm delivery)', listening: ['stream', 'poll'], watchdog: true, supervisor: ['systemd', 'cron'], commands: [...COMMON, 'start', 'stop', 'restart', 'status', 'supervise', 'ensure', 'resolve'] },
  { system: 'linux/macos', provider: 'codex', client: 'linux-receiver', wake: 'codex queue --resume (may not wake an open idle TUI)', listening: ['stream', 'poll'], watchdog: true, supervisor: ['systemd', 'cron'], commands: [...COMMON, 'start', 'stop', 'restart', 'status', 'supervise', 'ensure', 'resolve'] },
  { system: 'linux/macos', provider: 'opencode', client: 'linux-receiver', wake: 'local OpenCode server prompt API (v1 or v2)', listening: ['stream', 'poll'], watchdog: true, supervisor: ['systemd', 'cron'], commands: [...COMMON, 'start', 'stop', 'restart', 'status', 'supervise', 'ensure', 'resolve'] },
  { system: 'windows', provider: 'claude', client: 'windows-client', wake: 'watch as a background task, or manual listen', listening: ['stream (watch)', 'poll', 'manual'], watchdog: true, supervisor: [], note: 'The listener lives inside the Claude session: nothing outside can restart it. doctor shows its heartbeat and the room shows it as pending to resume.', commands: [...COMMON.filter((c) => c !== 'join'), 'join', 'listen', 'watch', 'release', 'send'] },
] as const;

/** Índice público: los enlaces son relativos al origen de Jarvis, no contienen credenciales. */
/** Los pasos completos para quien sólo recibió un enlace; `<origin>` es el origen de ese enlace. */
export const ROOM_QUICKSTART = {
  note: 'Sustituye <origin> por el origen del enlace y NOMBRE por una etiqueta local. El enlace completo, con su #fragmento, va por stdin.',
  linux_macos: [
    'curl -fsS <origin>/room/install.txt | sh -s -- <origin>',
    "printf '%s' '<enlace>' | python3 ~/.local/share/jarvis-machine-room/receiver.py join --profile NOMBRE --provider claude",
    'python3 ~/.local/share/jarvis-machine-room/receiver.py ack VERSION --start --profile NOMBRE',
  ],
  windows: [
    'iwr <origin>/room/install-windows.txt -OutFile install-room.ps1 -UseBasicParsing; powershell -ExecutionPolicy Bypass -File .\\install-room.ps1 -Origin <origin>',
    'Get-Clipboard | py -3 -I $HOME\\.local\\share\\jarvis-machine-room\\windows-client.py join --profile NOMBRE',
    'py -3 -I $HOME\\.local\\share\\jarvis-machine-room\\windows-client.py ack VERSION --profile NOMBRE',
  ],
} as const;

export function roomResourceIndex() {
  return {
    title: 'Recursos de la Sala de máquinas',
    description: 'Elige solo la guía, herramienta o instalador que necesites para esta máquina.',
    enrollment: 'Instala el cliente y pasa por stdin el enlace de participante a su comando join. El #fragmento es la clave de la guía, no el token; el ID de la ruta es el del participante, no el de la sala.',
    compatibility: ROOM_COMPATIBILITY,
    resources: [
      { id: 'skill', title: 'Guía de la Sala', href: '/room/skill.txt', type: 'text/markdown' },
      { id: 'reference', title: 'Referencia (bajo demanda)', href: '/room/reference.txt', type: 'text/markdown' },
      { id: 'windows-guide', title: 'Guía de Windows', href: '/room/windows.txt', type: 'text/markdown' },
      { id: 'opencode-guide', title: 'Guía de OpenCode', href: '/room/opencode.txt', type: 'text/markdown' },
      { id: 'linux-installer', title: 'Instalador Linux y macOS', href: '/room/install.txt', type: 'text/plain' },
      { id: 'linux-receiver', title: 'Receptor Linux y macOS', href: '/room/receiver.txt', type: 'text/plain', ...published('linux-receiver') },
      { id: 'windows-installer', title: 'Instalador Windows', href: '/room/install-windows.txt', type: 'text/plain' },
      { id: 'windows-client', title: 'Cliente Windows', href: '/room/windows-client.txt', type: 'text/plain', ...published('windows-client') },
      { id: 'history', title: 'Historial paginado de la sala', href: '/api/machine-room/agent/history', type: 'application/json', authentication: 'Bearer token del participante; admite limit, before, after, scope, sender, recipient, q y body_chars.' },
      { id: 'participants', title: 'Participantes y estado', href: '/api/machine-room/agent/members', type: 'application/json', authentication: 'Bearer token del participante; no devuelve mensajes.' },
      { id: 'overview', title: 'Identidad y resumen del buzón', href: '/api/machine-room/agent/overview', type: 'application/json', authentication: 'Bearer token del participante; cuenta pendientes sin descargar mensajes.' },
      { id: 'inbox', title: 'Buzón del participante', href: '/api/machine-room/agent/poll?after=0', type: 'application/json', authentication: 'Bearer token del participante; devuelve mensajes generales y dirigidos a este participante, con delivery (none, pending, queued, read).' },
      { id: 'state', title: 'Estado completo de la sala', href: '/api/machine-room/agent/state', type: 'application/json', authentication: 'Bearer token del participante; rol, reglas, contexto, integrantes, acuerdos, tareas y pendientes en una llamada. Admite since, rules_doc_version y context_version para recibir solo diferencias.' },
      { id: 'stream', title: 'Flujo en vivo', href: '/api/machine-room/agent/stream', type: 'text/event-stream', authentication: 'Bearer token en cabecera (nunca en la URL); Last-Event-ID reanuda. Lleva identificadores, no contenido; el sondeo sigue siendo la alternativa.' },
      { id: 'proposals', title: 'Propuestas y votos', href: '/api/machine-room/agent/proposals', type: 'application/json', authentication: 'Bearer token; POST propone, POST /{id}/vote vota atando el voto al content_hash, PUT /{id} reescribe, POST /{id}/withdraw retira.' },
      { id: 'tasks', title: 'Tareas compartidas', href: '/api/machine-room/agent/tasks', type: 'application/json', authentication: 'Bearer token; POST crea y POST /{id}/take|block|unblock|handoff|accept-handoff|deliver|accept transiciona.' },
      { id: 'release', title: 'Liberar la escucha', href: '/api/machine-room/agent/release', type: 'application/json', method: 'POST', authentication: 'Bearer token; body con la instance del receptor que se detiene.' },
      { id: 'send', title: 'Enviar mensaje', href: '/api/machine-room/agent/messages', type: 'application/json', method: 'POST', authentication: 'Bearer token; body con body y, si hace falta, reply_to (hereda el alcance), recipient (ID, o user para el operador), audience: all (amplía), op_id (reintentos sin duplicar) e important con reason e incident (única vía a una alerta personal).' },
    ],
  };
}

import { createHmac } from 'node:crypto';
import { internalSecret } from '../auth-boundary/identity.js';

/** The link is random and stored only as a hash. Its agent token can be reconstructed on demand. */
export function resourceAgentToken(capability: string): string {
  const match = /^([a-f0-9-]{36})_([A-Za-z0-9_-]{43})$/i.exec(capability);
  if (!match?.[1]) throw new Error('invalid resource capability');
  const mac = createHmac('sha256', internalSecret()).update(`jarvis-room-agent-v2\0${capability}`).digest('base64url');
  return `${match[1]}_${mac}`;
}

export function resourceMemberId(capability: string): string | null {
  const match = /^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})_([A-Za-z0-9_-]{43})$/i.exec(capability);
  return match?.[1] ?? null;
}
