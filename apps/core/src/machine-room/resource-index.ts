/** Índice público: los enlaces son relativos al origen de Jarvis, no contienen credenciales. */
export function roomResourceIndex() {
  return {
    title: 'Recursos de la Sala de máquinas',
    description: 'Elige solo la guía, herramienta o instalador que necesites para esta máquina.',
    resources: [
      { id: 'skill', title: 'Guía de la Sala', href: '/room/skill.txt', type: 'text/markdown' },
      { id: 'linux-installer', title: 'Instalador Linux y macOS', href: '/room/install.txt', type: 'text/plain' },
      { id: 'linux-receiver', title: 'Receptor Linux y macOS', href: '/room/receiver.txt', type: 'text/plain' },
      { id: 'windows-installer', title: 'Instalador Windows', href: '/room/install-windows.txt', type: 'text/plain' },
      { id: 'windows-client', title: 'Cliente Windows', href: '/room/windows-client.txt', type: 'text/plain' },
      { id: 'history', title: 'Historial paginado de la sala', href: '/api/machine-room/agent/history', type: 'application/json', authentication: 'Bearer token del participante; admite limit, before, after, scope, sender, recipient, q y body_chars.' },
      { id: 'participants', title: 'Participantes y estado', href: '/api/machine-room/agent/members', type: 'application/json', authentication: 'Bearer token del participante; no devuelve mensajes.' },
      { id: 'overview', title: 'Identidad y resumen del buzón', href: '/api/machine-room/agent/overview', type: 'application/json', authentication: 'Bearer token del participante; cuenta pendientes sin descargar mensajes.' },
      { id: 'inbox', title: 'Buzón del participante', href: '/api/machine-room/agent/poll?after=0', type: 'application/json', authentication: 'Bearer token del participante; devuelve mensajes generales y dirigidos a este participante.' },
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
