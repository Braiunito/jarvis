/** Que un agente pueda avisar al teléfono sin claves ni scripts, esté en la máquina que esté. */
import type { AlertImportance, Run } from '@jarvis/contracts';
import { words, type AgentTool } from '../tools/service.js';
import type { AlertService } from './service.js';

const IMPORTANCE: Record<string, AlertImportance> = { normal: 'normal', alta: 'high', critica: 'critical' };

export function alertTool({ alerts, hostName }: { alerts: Pick<AlertService, 'notify'>; hostName: (host: string) => string }): AgentTool {
  const origin = (run: Run) => ({ kind: 'jarvis' as const, host: hostName(run.executionHost), app: `runs/${run.provider}` });
  return {
    name: 'avisar',
    title: 'Avisar al teléfono',
    description: 'Manda una notificación al teléfono de la persona, que lleva a esta conversación. Cuando el trabajo termina o falla ya se le avisa solo: úsala sólo para algo que necesite su atención antes de eso, o si te ha pedido que le avises.',
    inputSchema: {
      type: 'object',
      properties: {
        titulo: { type: 'string', maxLength: 120, description: 'Qué pasa, entendible sin abrir nada.' },
        detalle: { type: 'string', maxLength: 4000, description: 'Lo que hace falta para decidir. En Markdown.' },
        importancia: { type: 'string', enum: Object.keys(IMPORTANCE), description: 'alta: necesita que haga algo. critica: algo está caído ahora. Si no, normal.' },
      },
      required: ['titulo'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    perRun: 5,
    repeatable: false,
    run: async ({ id, run, args }) => {
      const title = words(args['titulo'], 120).replace(/\s+/g, ' ');
      if (!title) throw new Error('Falta el título.');
      const detail = words(args['detalle'], 4000);
      const alert = alerts.notify({
        title, body: detail.replace(/\s+/g, ' ').slice(0, 300) || null, detail: detail || null,
        importance: IMPORTANCE[String(args['importancia'] ?? 'normal')] ?? 'normal',
        link: `/w/${run.workspaceId}`, key: `tool:${id}`, origin: origin(run),
      });
      if (!alert) throw new Error('No se pudo mandar el aviso.');
      return 'Avisado.';
    },
  };
}
