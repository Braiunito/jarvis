/**
 * Versión y huella de cada cliente publicado. Un test las compara con los ficheros: cambiar un
 * cliente obliga a subir aquí (y en el propio cliente) la versión, y `doctor` detecta copias viejas.
 */
export const ROOM_CLIENTS = {
  'linux-receiver': { file: 'receiver.txt', version: '3.0', sha256: '52fbf7e25be8881a24cc769c2d2f8f2b4bc18baca0dc747d35c69c463e395178' },
  'windows-client': { file: 'windows-client.txt', version: 'windows-3.0', sha256: 'd4273969ca2faffb9c0ceaa50b43a4f0b6126a2609c9338f1f3464e21dbc18b4' },
} as const;
const published = (id: keyof typeof ROOM_CLIENTS) => ({ version: ROOM_CLIENTS[id].version, sha256: ROOM_CLIENTS[id].sha256 });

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
      { id: 'release', title: 'Liberar la escucha', href: '/api/machine-room/agent/release', type: 'application/json', method: 'POST', authentication: 'Bearer token; body con la instance del receptor que se detiene.' },
      { id: 'send', title: 'Enviar mensaje', href: '/api/machine-room/agent/messages', type: 'application/json', method: 'POST', authentication: 'Bearer token; body con body y recipient (null para todos o ID de un participante).' },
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
