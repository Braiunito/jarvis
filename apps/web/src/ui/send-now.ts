/**
 * Si un mensaje en cola puede entrar en el turno en marcha. Es la misma regla que `canInject` del
 * contrato —una prueba lo comprueba—, copiada para no meter TypeBox en el bundle. Manda el core:
 * esto sólo evita ofrecer lo que se va a rechazar.
 */
import type { Run } from '@jarvis/contracts';

const RANK: Readonly<Record<string, number>> = { safe: 0, auto: 1, yolo: 2 };

export function canInject(message: Pick<Run, 'provider' | 'executionHost' | 'permissionProfile'>, target: Run): boolean {
  return Boolean(target.injectable)
    && (target.status === 'running' || target.status === 'waiting')
    && message.provider === target.provider
    && message.executionHost === target.executionHost
    && (RANK[message.permissionProfile] ?? 0) >= (RANK[target.permissionProfile] ?? 0);
}
