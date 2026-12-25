/**
 * Las herramientas que Jarvis le da a todo agente que lanza (contrato TOOLS-01, docs/tools.md).
 *
 * Van en un solo servidor MCP, `jarvis`, que la CLI arranca en la máquina del trabajo y que sólo
 * lleva y trae: quien hace las cosas es el core. Los nombres viven aquí porque los leen los dos
 * lados: el core para servirlas y la consola para contar qué hizo el agente.
 */
export const TOOL_SERVER = 'jarvis';
export const JARVIS_TOOLS = ['ver_medio', 'whatsapp_leer', 'whatsapp_fichero', 'sala_leer', 'sala_escribir', 'avisar', 'encargar', 'entregar'] as const;
export type JarvisTool = (typeof JARVIS_TOOLS)[number];

/** Cuál es, según cómo la escribe cada CLI: Claude y Codex, `mcp__jarvis__x`; OpenCode, `jarvis_x`. */
export function jarvisTool(name: string): JarvisTool | null {
  const own = /^(?:mcp__jarvis__|jarvis_)(.+)$/.exec(name)?.[1];
  return JARVIS_TOOLS.find((tool) => tool === own) ?? null;
}

/**
 * Lo que sólo puede ver el agente.
 *
 * Una conversación de WhatsApp la lee quien entró con su cuenta, y el registro de un trabajo lo lee
 * cualquiera que llegue a la consola. Por eso va entre marcas al azar, y todo lo que Jarvis guarda o
 * enseña pasa por `hidePrivate`. Las marcas también le dicen al agente dónde acaba el material.
 */
const PRIVATE = 'jarvis-privado';
export const PRIVATE_NOTE = '[Contenido de WhatsApp: sólo lo vio el agente]';
export const privateBlock = (text: string, mark: string): string => `<${PRIVATE}-${mark}>\n${text}\n</${PRIVATE}-${mark}>`;

export function hidePrivate(text: string): string {
  if (!text.includes(PRIVATE)) return text;
  return text
    .replace(new RegExp(`<${PRIVATE}-([0-9a-f]+)>[\\s\\S]*?(?:</${PRIVATE}-\\1>|$)`, 'g'), PRIVATE_NOTE)
    // Una salida recortada por el principio pierde la marca de apertura, pero no la de cierre.
    .replace(new RegExp(`^[\\s\\S]*</${PRIVATE}-[0-9a-f]+>`), PRIVATE_NOTE);
}

/** Lo mismo en cualquier cosa que salga de un agente, esté donde esté el texto. */
export function hidePrivateIn<T>(value: T): T {
  if (typeof value === 'string') return hidePrivate(value) as T;
  if (Array.isArray(value)) return value.map(hidePrivateIn) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, hidePrivateIn(inner)])) as T;
  return value;
}

/** Con qué nombre buscó un chat el agente tampoco se guarda. Su referencia sí: no es el número de nadie. */
export function hideChatName<T extends { type: string }>(event: T): T {
  const { tool } = event as { tool?: { name?: string; input?: unknown } };
  if (event.type !== 'tool' || !tool?.name || !jarvisTool(tool.name)?.startsWith('whatsapp')) return event;
  const input = tool.input as Record<string, unknown> | null | undefined;
  if (!input || typeof input !== 'object' || !('chat' in input) || /^c\d{8}$/i.test(String(input['chat']))) return event;
  return { ...event, tool: { ...tool, input: { ...input, chat: PRIVATE_NOTE } } };
}
