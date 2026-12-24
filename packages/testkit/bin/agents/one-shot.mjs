/**
 * Lo que contestan los agentes falsos cuando se les pregunta una cosa suelta, sin sesión.
 *
 * Reconoce los encargos que hace el core —nombres, buscar, ordenar un mensaje, leer unos chats— por el formato que
 * les pide, y contesta algo que se deduce de la entrada: así una prueba sabe qué esperar.
 */
export async function readStdin() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

const plain = (text) => text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

export function oneShotAnswer(prompt) {
  if (prompt.includes('@@sin-cuota')) return { error: 'Usage limit reached' };
  if (prompt.includes('{"nombres"')) {
    const nombres = [...prompt.matchAll(/<entrada n="(\d+)">\n([\s\S]*?)\n<\/entrada>/g)].map(([, n, body]) => {
      const said = /(?:primer mensaje|pedido): (.*)/.exec(body)?.[1] ?? '';
      return { n: Number(n), nombre: said ? `Asunto de ${said.split(' ').slice(0, 5).join(' ')}` : '' };
    });
    return { text: `\`\`\`json\n${JSON.stringify({ nombres })}\n\`\`\`` };
  }
  if (prompt.includes('{"encontradas"')) {
    const words = plain(/<descripcion>\n([\s\S]*?)\n<\/descripcion>/.exec(prompt)?.[1] ?? '').split(/[^\p{L}\p{N}]+/u).filter((word) => word.length > 3);
    const encontradas = (/<lista>\n([\s\S]*?)\n<\/lista>/.exec(prompt)?.[1] ?? '').split('\n')
      .filter((line) => words.some((word) => plain(line).includes(word)))
      .map((line) => ({ n: Number.parseInt(line, 10), por: `Menciona ${words.find((word) => plain(line).includes(word))}` }));
    return { text: JSON.stringify({ encontradas }) };
  }
  const chats = /<(material-[0-9a-f]+)>\n([\s\S]*?)\n<\/\1>/.exec(prompt)?.[2];
  if (chats) {
    const said = chats.split('\n').filter((line) => /^\d\d:\d\d /.test(line));
    return { text: `Leí **${said.length} líneas**.\n\n- ${said.filter((line) => /\$|presupuesto/i.test(line)).slice(0, 5).join('\n- ')}` };
  }
  const message = /<mensaje>\n([\s\S]*?)\n<\/mensaje>/.exec(prompt)?.[1];
  if (message) return { text: `Ordenado: ${message.replace(/\s+/g, ' ').trim()}` };
  return { text: `Respuesta aparte a: ${prompt.trim().split('\n').at(-1).slice(0, 120)}` };
}
