/**
 * Lo que la persona marca en «Herramientas» antes de mandar: usar sí o sí algo de Jarvis en ese mensaje.
 *
 * El agente las tiene siempre y las usa cuando le parece; esto es para cuando no se da cuenta. Ninguna CLI
 * deja imponer una herramienta desde fuera, así que se le dice en el mensaje, con esas palabras.
 */
import { PROVIDERS, type AskedTools } from '@jarvis/contracts';

/** Sólo lo que se conoce: viene de fuera y acaba en el mensaje. `null` si no se marcó nada. */
export function readAskedTools(value: unknown): AskedTools | null {
  const raw = (value ?? {}) as Record<string, unknown>;
  const agents = raw['agents'] === 'any' ? 'any' as const : PROVIDERS.find((one) => one === raw['agents']);
  const asked: AskedTools = { ...(agents ? { agents } : {}), ...(raw['room'] === true ? { room: true } : {}), ...(raw['alert'] === true ? { alert: true } : {}) };
  return Object.keys(asked).length ? asked : null;
}

export const storedAskedTools = (json: string | null | undefined): AskedTools | null => {
  try { return json ? readAskedTools(JSON.parse(json)) : null; } catch { return null; }
};

const block = (tag: string, text: string): string => `<${tag}>${text}</${tag}>`;
const missing = (what: string): string => `La persona ha pedido que ${what}, pero las herramientas de Jarvis no están disponibles en esta máquina. Dilo al empezar tu respuesta y haz lo que puedas sin ellas.`;

export function askedToolsPrompt(asked: AskedTools | null, available: boolean): string | null {
  if (!asked) return null;
  const say = (tag: string, what: string, how: string): string => block(tag, available ? `Para este mensaje, la persona ha pedido que ${what}. ${how}` : missing(what));
  return [
    asked.agents ? say('jarvis_agentes', 'repartas el trabajo con otros agentes',
      `Encarga al menos una parte con la herramienta encargar del servidor MCP jarvis${asked.agents === 'any' ? ', eligiendo tú el agente que mejor venga' : `, con agente «${asked.agents}»`}. Lo que se pueda hacer por separado, lánzalo a la vez. Comprueba lo que te cuenten antes de contestar.`) : null,
    asked.room ? say('jarvis_sala', 'cuentes con la Sala de máquinas',
      'Léela con la herramienta sala_leer del servidor MCP jarvis antes de contestar y, si lo que haces o lo que necesitas le toca a alguien de allí, díselo con sala_escribir.') : null,
    asked.alert ? say('jarvis_aviso', 'le avises al teléfono',
      'En cuanto tengas el resultado, usa la herramienta avisar del servidor MCP jarvis, con lo importante en el título.') : null,
  ].filter(Boolean).join('\n\n') || null;
}
