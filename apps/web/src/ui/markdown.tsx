/**
 * El markdown de las respuestas de los agentes, acotado a mano.
 *
 * No es un renderizador de CommonMark y no quiere serlo. Nació para el asistente de la casa, que
 * escribía con nuestro prompt; hoy pinta lo que contestan Claude, Codex y OpenCode en cada sesión,
 * que usan el mismo puñado de formas —párrafos, listas, código, alguna tabla—. Lo raro sale en
 * crudo, que se sigue leyendo.
 *
 * La razón de escribirlo en vez de traer una librería no es el tamaño —cabía— sino que **nunca
 * produce cadenas de HTML**. Devuelve nodos de React, así que no hay `dangerouslySetInnerHTML` en
 * ninguna parte y no hay nada que sanitizar: la clase de fallo entera deja de existir en lugar de
 * quedar sujeta a una configuración que alguien afloja dentro de tres meses para «que se vea el
 * HTML del informe». Y el texto que se pinta aquí salió de un agente que acaba de leer ficheros y
 * salidas de una máquina, o sea contenido no confiable por construcción, no por accidente.
 *
 * El fichero va partido en dos a propósito: `parseMarkdown` es una función pura de cadena a
 * descriptores, sin React, y por eso se puede probar en `node` sin DOM ni una sola dependencia
 * nueva —que es donde viven los casos que de verdad importan: los esquemas de enlace, el tope de
 * tamaño, la tabla mal cerrada—. El componente de abajo sólo traduce esos descriptores a nodos.
 */
import type { JSX, ReactNode } from 'react';
import { createContext, memo, useContext, useMemo } from 'react';
import { CopyButton, Link } from './bits.jsx';
import { CanvasPreview } from './canvas-preview.jsx';
import { ACTION_ICON, Glyph } from './icons.jsx';

/**
 * Lo que no entra, y por qué.
 *
 * · **HTML crudo** — sale como texto literal. Es la mitad del motivo de que esto exista.
 * · **Imágenes** — una `<img src>` remota es una baliza: filtra la IP de quien lee y el hecho de
 *   que lo ha leído, y la pone el mismo modelo que puede haber leído algo hostil. Se pinta como
 *   enlace, que dice a dónde va antes de ir.
 * · **Notas al pie** — no las usa ningún agente.
 */

/** Lo máximo que se formatea. Por encima es un volcado, y un volcado se lee mejor en crudo. */
export const MAX_MARKDOWN_BYTES = 40 * 1024;

/** Los esquemas que puede llevar un enlace. Todo lo demás se pinta como texto y no navega. */
const SAFE_SCHEMES = ['http:', 'https:', 'mailto:'];

export type Span =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; spans: Span[] }
  | { kind: 'em'; spans: Span[] }
  | { kind: 'strike'; spans: Span[] }
  /** Una ruta de la máquina: los agentes las escriben como enlaces, pero no llevan a ninguna parte. */
  | { kind: 'file'; path: string; spans: Span[] }
  /** Algo que un agente entregó: se baja, no se navega. */
  | { kind: 'download'; href: string; spans: Span[] }
  /** `internal` distingue una ruta de la casa de una URL de fuera: la primera navega sin recargar. */
  | { kind: 'link'; href: string; internal: boolean; spans: Span[] }
  | { kind: 'break' };

export interface ListItem {
  spans: Span[];
  /** Una casilla marcada o sin marcar; `null` si no lo es. */
  checked: boolean | null;
  /** Lo que cuelga de este punto: otra lista, un bloque de código, un párrafo más. */
  children: Block[];
}

export type Block =
  | { kind: 'paragraph'; spans: Span[] }
  /** 1, 2 o 3 tal como se escribió; el componente decide en qué `h` aterriza. */
  | { kind: 'heading'; level: 1 | 2 | 3; spans: Span[] }
  | { kind: 'code'; lang: string | null; text: string }
  | { kind: 'list'; ordered: boolean; start: number; items: ListItem[] }
  | { kind: 'quote'; spans: Span[] }
  | { kind: 'rule' }
  | { kind: 'table'; head: Span[][]; rows: Span[][][] }
  /** La salida de emergencia: texto tal cual, sin formatear. */
  | { kind: 'raw'; text: string };

// ---- enlaces ----------------------------------------------------------------

/** Las pantallas de la casa. Cualquier otra ruta absoluta es un fichero de una máquina. */
const ROUTES = /^\/(?:$|\?|(?:w|runs|sessions|terminal|health|alerts|machine-room|whatsapp|enroll)(?:[/?#]|$))/;

/**
 * Si un destino se puede pulsar, y de qué manera.
 *
 * Las rutas internas se reconocen por empezar con una sola barra, y van por el `Link` de la casa
 * en vez de por un `<a href>`: un ancla cruda recarga la aplicación entera y mata el `EventSource`
 * del chat, o sea que pulsar un enlace de un mensaje te costaría el stream de la conversación.
 * `//host` no es una ruta interna aunque lo parezca —es un esquema relativo— y por eso se descarta
 * aparte.
 */
export function classifyHref(raw: string): { href: string; internal: boolean } | null {
  const href = raw.trim();
  if (!href) return null;
  if (href.startsWith('//')) return null;
  if (href.startsWith('/')) return ROUTES.test(href) ? { href, internal: true } : null;
  try {
    // Base cualquiera: sólo se usa para leer el esquema de una URL absoluta.
    const parsed = new URL(href, 'https://jarvis.invalid');
    if (!SAFE_SCHEMES.includes(parsed.protocol)) return null;
    // Una relativa sin esquema habría resuelto contra la base: eso no es un destino, es un texto.
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href)) return null;
    return { href, internal: false };
  } catch {
    return null;
  }
}

/** Lo que entrega `entregar`. Sólo eso: el resto de la API no es sitio para un enlace de un agente. */
const DELIVERED = /^\/api\/files\/[a-f0-9]{16}\/[^/?#\\]+$/;

// ---- lo de dentro de una línea ----------------------------------------------

/**
 * El código en línea se resuelve **antes** que nada.
 *
 * Dentro de unas comillas invertidas no hay negrita ni enlaces: `**esto**` es literalmente eso, y
 * es justo lo que alguien escribe cuando está explicando la sintaxis. Resolverlo primero es lo que
 * evita que el ejemplo se convierta en el ejemplo aplicado.
 */
const INLINE_CODE = /(`+)([^`]|[^`][^]*?[^`])\1(?!`)/;
const LINK = /\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/;
/** Una dirección suelta. No se come el punto ni el paréntesis que la siguen en la frase. */
const BARE_URL = /https?:\/\/[^\s<>"'`]*[^\s<>"'`.,;:!?)\]}*_~]/;
const STRONG = /\*\*(?!\s)([^]+?)(?<!\s)\*\*|(?<![\w_])__(?!\s)([^]+?)(?<!\s)__(?![\w_])/;
const STRIKE = /~~(?!\s)([^]+?)(?<!\s)~~/;
const EM = /\*(?![\s*])([^*]+?)(?<!\s)\*(?!\*)|(?<![\w_])_(?![\s_])([^_]+?)(?<!\s)_(?![\w_])/;

export function parseSpans(source: string): Span[] {
  const spans: Span[] = [];
  let rest = source;

  const pushText = (text: string): void => {
    if (!text) return;
    // El salto duro es un `\n` dentro del párrafo: el modelo lo usa y se respeta.
    const pieces = text.split('\n');
    pieces.forEach((piece, index) => {
      if (index > 0) spans.push({ kind: 'break' });
      if (piece) spans.push({ kind: 'text', text: piece });
    });
  };

  while (rest) {
    const found = ([
      ['code', INLINE_CODE], ['link', LINK], ['url', BARE_URL], ['strong', STRONG], ['strike', STRIKE], ['em', EM],
    ] as const).flatMap(([kind, pattern]) => {
      const match = pattern.exec(rest);
      return match ? [{ kind, match, at: match.index }] : [];
    });
    if (!found.length) {
      pushText(rest);
      break;
    }

    // El que empieza antes gana; a igualdad, el más específico, que es el orden de la lista.
    const winner = found.reduce((best, candidate) => (candidate.at < best.at ? candidate : best));
    pushText(rest.slice(0, winner.at));
    const [whole, first, second] = winner.match;

    switch (winner.kind) {
      case 'code': {
        const text = second ?? '';
        // Con espacio a los dos lados, los espacios son para separar de las comillas, no contenido.
        spans.push({ kind: 'code', text: /^ .*\S.* $/.test(text) ? text.slice(1, -1) : text });
        break;
      }
      case 'link': {
        const target = classifyHref(second ?? '');
        const label = first ?? '';
        if (DELIVERED.test(second ?? '')) spans.push({ kind: 'download', href: second!, spans: parseSpans(label) });
        else if (target) spans.push({ kind: 'link', href: target.href, internal: target.internal, spans: parseSpans(label) });
        else if (/^\/(?!\/)|^file:\/\/\//.test(second ?? '')) spans.push({ kind: 'file', path: (second ?? '').replace(/^file:\/\//, ''), spans: parseSpans(label) });
        // Un destino que no se puede pulsar no desaparece: se enseña lo que decía, entero.
        else pushText(`${label} (${second ?? ''})`);
        break;
      }
      case 'url': spans.push({ kind: 'link', href: whole, internal: false, spans: [{ kind: 'text', text: whole }] }); break;
      default: spans.push({ kind: winner.kind, spans: parseSpans(first ?? second ?? '') });
    }

    rest = rest.slice(winner.at + whole.length);
  }

  return spans;
}

// ---- los bloques ------------------------------------------------------------

const HEADING = /^(#{1,6})\s+(.*?)(?:\s+#+)?$/;
const ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/;
const QUOTE = /^>\s?(.*)$/;
const RULE = /^(-{3,}|\*{3,}|_{3,})$/;
const FENCE = /^(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const TASK = /^\[([ xX])\]\s+(.*)$/;

const indentOf = (line: string): number => /^[ \t]*/.exec(line)![0].replace(/\t/g, '    ').length;
const dedent = (line: string, by: number): string => {
  let index = 0;
  for (let width = 0; index < line.length && width < by && /[ \t]/.test(line[index]!); index += 1) width += line[index] === '\t' ? 4 : 1;
  return line.slice(index);
};

/** Una fila de tabla: `| a | b |`. Se acepta sin las barras de los extremos. */
const cells = (line: string): string[] =>
  line.replace(/^\s*\|/, '').replace(/(?<!\\)\|\s*$/, '').split(/(?<!\\)\|/).map((cell) => cell.replaceAll('\\|', '|').trim());

const isSeparator = (line: string): boolean =>
  /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?\s*$|^\s*\|\s*:?-+:?\s*\|\s*$/.test(line);

/**
 * Una lista, con lo que cuelga de cada punto.
 *
 * Los puntos pueden ir separados por una línea en blanco —los agentes lo hacen a menudo— sin que la
 * numeración vuelva a empezar, y lo sangrado bajo un punto es suyo: otra lista, un párrafo, código.
 */
function parseList(lines: string[], from: number): [Block, number] {
  const head = ITEM.exec(lines[from] ?? '')!;
  const base = indentOf(lines[from] ?? '');
  const ordered = head[2] !== undefined;
  const items: ListItem[] = [];
  let index = from;
  while (index < lines.length) {
    const match = ITEM.exec(lines[index] ?? '');
    if (!match || indentOf(lines[index] ?? '') > base + 1 || indentOf(lines[index] ?? '') < base || (match[2] !== undefined) !== ordered) break;
    const text: string[] = [match[3] ?? ''];
    const own: string[] = [];
    index += 1;
    let blank = false;
    while (index < lines.length) {
      const line = lines[index] ?? '';
      if (!line.trim()) {
        // La línea en blanco sólo sigue dentro si después hay algo sangrado o el punto siguiente.
        blank = true;
        own.push('');
        index += 1;
        continue;
      }
      const deeper = indentOf(line) > base + 1;
      const starts = ITEM.test(line) || FENCE.test(line.trim()) || HEADING.test(line.trim()) || RULE.test(line.trim());
      if (deeper) { if (own.some((other) => other.trim()) || blank || starts) own.push(line); else text.push(line.trim()); }
      else if (!blank && !starts && !own.length) text.push(line.trim());
      else break;
      index += 1;
    }
    const inner = Math.min(...own.filter((line) => line.trim()).map(indentOf));
    const task = TASK.exec(text[0] ?? '');
    if (task) text[0] = task[2] ?? '';
    items.push({
      spans: parseSpans(text.join('\n')),
      checked: task ? task[1] !== ' ' : null,
      children: own.some((line) => line.trim()) ? parseBlocks(own.map((line) => dedent(line, inner))) : [],
    });
  }
  return [{ kind: 'list', ordered, start: ordered ? Number(head[2]) : 1, items }, index];
}

/**
 * De texto a bloques.
 *
 * Pura y sin React a propósito: es donde están todos los casos raros, y aquí se pueden probar sin
 * DOM. Nunca lanza — un markdown mal cerrado no puede dejar una respuesta sin pintar, así que lo
 * que no encaja acaba siendo un párrafo.
 */
export function parseMarkdown(source: string): Block[] {
  if (!source) return [];
  /*
   * El tope se mide en bytes y no en caracteres porque lo que se quiere acotar es el trabajo, y
   * una respuesta llena de acentos o de CJK pesa el doble de lo que mide.
   */
  if (new TextEncoder().encode(source).length > (source.includes('```jarvis-canvas') ? 512 * 1024 : MAX_MARKDOWN_BYTES)) {
    return [{ kind: 'raw', text: source }];
  }

  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'));
}

function parseBlocks(lines: string[]): Block[] {
  const blocks: Block[] = [];
  let index = 0;

  /** Lo que se va acumulando de un párrafo, para cerrarlo cuando cambie la clase de línea. */
  let paragraph: string[] = [];
  const flush = (): void => {
    if (!paragraph.length) return;
    blocks.push({ kind: 'paragraph', spans: parseSpans(paragraph.join('\n')) });
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index] ?? '';
    const trimmed = line.trim();

    if (!trimmed) {
      flush();
      index += 1;
      continue;
    }

    const fence = FENCE.exec(trimmed);
    if (fence) {
      flush();
      const [, marks = '```', lang = ''] = fence;
      const indent = indentOf(line);
      // Cierra una valla del mismo signo y al menos igual de larga, sin nada detrás.
      const closes = (candidate: string): boolean => {
        const text = candidate.trim();
        return text.length >= marks.length && text === marks[0]!.repeat(text.length);
      };
      const body: string[] = [];
      index += 1;
      // Una valla sin cerrar llega hasta el final: es un modelo que se quedó a medias, no un error
      // de quien lee, y perder el contenido sería lo peor que se puede hacer con él.
      while (index < lines.length && !closes(lines[index] ?? '')) {
        body.push(dedent(lines[index] ?? '', indent));
        index += 1;
      }
      index += 1;
      blocks.push({ kind: 'code', lang: lang || null, text: body.join('\n') });
      continue;
    }

    if (RULE.test(trimmed)) {
      flush();
      blocks.push({ kind: 'rule' });
      index += 1;
      continue;
    }

    const heading = HEADING.exec(trimmed);
    if (heading) {
      flush();
      blocks.push({
        kind: 'heading',
        level: Math.min(3, heading[1]?.length ?? 1) as 1 | 2 | 3,
        spans: parseSpans(heading[2] ?? ''),
      });
      index += 1;
      continue;
    }

    // Tabla: una fila de cabecera seguida de la línea de guiones. Sin la segunda no es una tabla.
    if (trimmed.includes('|') && isSeparator(lines[index + 1]?.trim() ?? '')) {
      flush();
      const head = cells(trimmed).map((cell) => parseSpans(cell));
      index += 2;
      const rows: Span[][][] = [];
      while (index < lines.length && (lines[index] ?? '').includes('|') && (lines[index] ?? '').trim()) {
        rows.push(cells((lines[index] ?? '').trim()).map((cell) => parseSpans(cell)));
        index += 1;
      }
      blocks.push({ kind: 'table', head, rows });
      continue;
    }

    const item = ITEM.exec(line);
    if (item) {
      flush();
      const [list, next] = parseList(lines, index);
      blocks.push(list);
      index = next;
      continue;
    }

    const quote = QUOTE.exec(trimmed);
    if (quote) {
      flush();
      const body: string[] = [];
      while (index < lines.length) {
        const match = QUOTE.exec((lines[index] ?? '').trim());
        if (!match) break;
        body.push(match[1] ?? '');
        index += 1;
      }
      blocks.push({ kind: 'quote', spans: parseSpans(body.join('\n')) });
      continue;
    }

    paragraph.push(line);
    index += 1;
  }

  flush();
  return blocks;
}

// ---- de descriptores a nodos ------------------------------------------------

/** Quien pinta texto con algo más que letras —las menciones de la sala— lo dice aquí. */
export const MarkdownText = createContext<((text: string) => ReactNode) | null>(null);

function Text({ text }: { text: string }): JSX.Element {
  const paint = useContext(MarkdownText);
  return <span className="md-text">{paint ? paint(text) : text}</span>;
}

/**
 * El texto va siempre en su propio `<span class="md-text">`.
 *
 * No es decoración: ahí vive el `overflow-wrap: anywhere` que impide que una línea de log sin
 * espacios reviente el ancho de la burbuja. Si el texto quedara suelto dentro de un `<p>`, la
 * regla se aplicaría al contenedor y no al nodo que desborda, y el fallo vuelve — con el agravante
 * de que sólo se ve con contenido de verdad, o sea nunca en una captura de pruebas.
 */
function Spans({ spans }: { spans: Span[] }): ReactNode {
  return spans.map((span, index) => {
    const key = index;
    switch (span.kind) {
      case 'text':
        return <Text key={key} text={span.text} />;
      case 'code':
        return <code key={key} className="md-code">{span.text}</code>;
      case 'strong':
        return <strong key={key}><Spans spans={span.spans} /></strong>;
      case 'em':
        return <em key={key}><Spans spans={span.spans} /></em>;
      case 'strike':
        return <del key={key}><Spans spans={span.spans} /></del>;
      case 'file':
        return <span key={key} className="md-file" title={span.path}><Spans spans={span.spans} /></span>;
      case 'download':
        return <a key={key} className="md-download" href={span.href} download><Glyph icon={ACTION_ICON.download} size={18} /><span><Spans spans={span.spans} /></span></a>;
      case 'break':
        return <br key={key} />;
      case 'link':
        return span.internal
          ? <Link key={key} to={span.href} className="md-link"><Spans spans={span.spans} /></Link>
          : (
            // `noreferrer` además de `noopener`: el destino no tiene por qué saber de qué
            // conversación salió, y el enlace lo escribió un modelo, no una persona.
            <a key={key} className="md-link" href={span.href} target="_blank" rel="noopener noreferrer">
              <Spans spans={span.spans} />
            </a>
          );
    }
  });
}

/**
 * El encabezado, empezando en `h3`.
 *
 * Los niveles de esta pantalla son `h1` para el título de página y `h2` para el del hilo, así que
 * `h3` es el siguiente sin saltarse ninguno. Empezar en `h4` —que era la idea inicial— habría
 * creado el salto que se quería evitar, porque las tarjetas de aprobación con su `h3` se pintan
 * **después** de los mensajes. Y no lo cazaría nadie: la suite de accesibilidad filtra por
 * etiquetas WCAG y `heading-order` de axe está marcada como buena práctica, no como WCAG.
 */
function Heading({ level, spans }: { level: 1 | 2 | 3; spans: Span[] }): JSX.Element {
  const Tag = (['h3', 'h4', 'h5'] as const)[level - 1] ?? 'h5';
  return <Tag className="md-heading"><Spans spans={spans} /></Tag>;
}

function BlockView({ block }: { block: Block }): JSX.Element {
  switch (block.kind) {
    case 'paragraph':
      return <p className="md-p"><Spans spans={block.spans} /></p>;
    case 'heading':
      return <Heading level={block.level} spans={block.spans} />;
    case 'code':
      if (block.lang === 'jarvis-canvas') return <CanvasPreview html={block.text} />;
      return (
        // La valla quiere lo contrario que el texto: scroll horizontal, nunca partir por cualquier
        // sitio. Es justo lo que alguien va a copiar y pegar, y por eso lleva su botón.
        <div className="md-block">
          <div className="md-block-head"><span>{block.lang ?? ''}</span><CopyButton text={block.text} label="Copiar el código" /></div>
          <pre className="md-pre" tabIndex={0}><code>{block.text}</code></pre>
        </div>
      );
    case 'list': {
      const items = block.items.map((item, index) => (
        <li key={index} className={item.checked === null ? undefined : 'md-task'}>
          {item.checked === null ? null : <input type="checkbox" checked={item.checked} readOnly disabled aria-label={item.checked ? 'Hecho' : 'Pendiente'} />}
          <Spans spans={item.spans} />
          {item.children.map((child, at) => <BlockView key={at} block={child} />)}
        </li>
      ));
      return block.ordered ? <ol className="md-list" start={block.start}>{items}</ol> : <ul className="md-list">{items}</ul>;
    }
    case 'quote':
      return <blockquote className="md-quote"><Spans spans={block.spans} /></blockquote>;
    case 'rule':
      return <hr className="md-rule" />;
    case 'table':
      return (
        // Con su propio contenedor desplazable: una tabla ancha dentro de una burbuja que en móvil
        // ocupa el 100 % sacaría barra horizontal a la página entera.
        <div className="md-table-wrap" tabIndex={0} role="region" aria-label="Tabla">
          {/*
            * Tabla propia y no la `.table` del producto: aquella se convierte en tarjetas apiladas
            * por debajo de 900 px y **esconde la cabecera**, que funciona en la lista de trabajos
            * —cada celda se reconoce sola— y no aquí, donde las columnas las nombra el modelo y sin
            * cabecera no significan nada.
            */}
          <table className="md-table">
            <thead>
              <tr>{block.head.map((cell, index) => <th key={index}><Spans spans={cell} /></th>)}</tr>
            </thead>
            <tbody>
              {block.rows.map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => <td key={cellIndex}><Spans spans={cell} /></td>)}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case 'raw':
      return <pre className="md-pre md-raw" tabIndex={0}><code>{block.text}</code></pre>;
  }
}

/**
 * El markdown de una respuesta.
 *
 * Es para lo que escriben los agentes, en una sesión o en la sala. Lo que escribió la persona se pinta literal —nadie
 * quiere que su propio mensaje cambie de forma al enviarlo— y lo de `role === 'tool'` sigue en
 * `<pre>`, porque es un volcado y no un texto.
 */
export const Markdown = memo(function Markdown({ source }: { source: string }): JSX.Element {
  const blocks = useMemo(() => parseMarkdown(source), [source]);
  return <div className="md">{blocks.map((block, index) => <BlockView key={index} block={block} />)}</div>;
});

/** Recupera los canvas completos de respuestas históricas sin desplegar el flujo técnico. */
export function MessageCanvases({ source }: { source: string }): JSX.Element | null {
  if (!source.includes('```jarvis-canvas')) return null;
  const canvases = parseMarkdown(source).filter((block): block is Extract<Block, { kind: 'code' }> => block.kind === 'code' && block.lang === 'jarvis-canvas');
  return canvases.length ? <>{canvases.map((block, index) => <CanvasPreview key={index} html={block.text} />)}</> : null;
}
