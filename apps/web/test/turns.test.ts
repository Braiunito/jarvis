/**
 * El hilo de una sesión, en turnos.
 *
 * Lo que se prueba es lo que se vería mal en pantalla sin hacer ruido: un trabajo de Jarvis
 * pintado dos veces —una por el trabajo y otra por el transcript, que también lo guarda—, un
 * `/comando` abriendo un turno como si lo hubiera escrito alguien, o un trabajo de hoy pegado a
 * una pregunta idéntica de la semana pasada.
 */
import { describe, expect, it } from 'vitest';
import type { Run, TranscriptMessage } from '@jarvis/contracts';
import { buildTurns, fullAnswer, oneLine, parsePrompt, RESULT_SUMMARY_MAX, transcriptTurns } from '../src/ui/turns.js';

it('oculta las instrucciones de canvas agregadas al prompt de la sesión', () => {
  expect(parsePrompt('Crea un gráfico\n\n<jarvis_canvas_instructions>Instrucciones internas</jarvis_canvas_instructions>').text).toBe('Crea un gráfico');
});

it('oculta ambas instrucciones internas sin borrar el mensaje ni etiquetas intermedias', () => {
  const canvas = '<jarvis_canvas_instructions>Canvas</jarvis_canvas_instructions>';
  const room = '<jarvis_room_instructions>Sala</jarvis_room_instructions>';
  expect(parsePrompt(`Hola\n\n${canvas}\n\n${room}`).text).toBe('Hola');
  expect(parsePrompt(`Hola\n\n${room}`).text).toBe('Hola');
  expect(parsePrompt(`Ejemplo ${room} en medio`).text).toBe(`Ejemplo ${room} en medio`);
});

const msg = (role: TranscriptMessage['role'], text: string, at: string | null, kind: TranscriptMessage['kind'] = 'text'): TranscriptMessage => ({
  role, text, at, kind, label: kind === 'text' ? null : text, provenance: 'remote-transcript',
});

const run = (id: string, prompt: string, createdAt: string, extra: Partial<Run> = {}): Run => ({
  id, workspaceId: 'w1', createdBy: 'braian', provider: 'claude', sessionId: 's1', workHost: 'zeus',
  executionHost: 'zeus', strategy: 'B', strategyReason: null, cwd: '/var/www/jarvis', permissionProfile: 'safe',
  model: null, attempt: 1, parentRunId: null, remoteName: null, lastEventSeq: -1, status: 'completed',
  createdAt, startedAt: createdAt, finishedAt: createdAt, cancelRequestedAt: null, exitCode: 0,
  errorCode: null, errorMessage: null, resultOk: true, resultSummary: 'hecho', promptPreview: prompt,
  ...extra,
} as Run);

describe('transcriptTurns', () => {
  it('cada mensaje propio abre un turno, y la respuesta es la última del agente', () => {
    const turns = transcriptTurns([
      msg('user', 'mira el log', '2026-11-01T10:00:00Z'),
      msg('assistant', 'primero esto', '2026-11-01T10:00:05Z'),
      msg('assistant', 'y al final esto', '2026-11-01T10:00:09Z'),
      msg('user', 'otra cosa', '2026-11-01T11:00:00Z'),
      msg('assistant', 'vale', '2026-11-01T11:00:02Z'),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.prompt).toBe('mira el log');
    expect(turns[0]?.answer).toBe('y al final esto');
    expect(turns[0]?.messages).toHaveLength(3);
    expect(turns[1]?.answer).toBe('vale');
  });

  it('un /comando no abre turno: es de la CLI, no de la persona', () => {
    const turns = transcriptTurns([
      msg('user', 'arregla el test', null),
      msg('user', '/model', null, 'command'),
      msg('user', 'Set model to opus', null, 'command-output'),
      msg('assistant', 'arreglado', null),
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.messages).toHaveLength(4);
  });

  it('lo que hay antes del primer mensaje propio es un turno sin pregunta, no se pierde', () => {
    const turns = transcriptTurns([
      msg('assistant', 'continuación de una página anterior', null),
      msg('user', 'sigue', null),
    ]);
    expect(turns).toHaveLength(2);
    expect(turns[0]?.prompt).toBeNull();
    expect(turns[0]?.answer).toBe('continuación de una página anterior');
  });
});

describe('buildTurns', () => {
  it('un trabajo de Jarvis que ya está en el transcript sale una vez, como trabajo', () => {
    const turns = buildTurns([
      msg('user', 'Revisa  el pool\nde conexiones', '2026-11-01T10:00:02Z'),
      msg('assistant', 'falta un finally', '2026-11-01T10:01:00Z'),
    ], [run('r1', 'revisa el pool de conexiones', '2026-11-01T10:00:00Z')]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.kind).toBe('run');
    expect(turns[0]?.answer).toBe('hecho');
  });

  it('un trabajo que todavía no llegó al transcript va al final, en su hora', () => {
    const turns = buildTurns([
      msg('user', 'antes', '2026-11-01T09:00:00Z'),
      msg('assistant', 'ok', '2026-11-01T09:00:10Z'),
    ], [run('r2', 'ahora', '2026-11-01T12:00:00Z', { status: 'running', resultSummary: null })]);
    expect(turns.map((turn) => turn.kind)).toEqual(['transcript', 'run']);
    expect(turns[1]?.answer).toBeNull();
  });

  it('la misma pregunta de otro día no se casa con el trabajo de hoy', () => {
    const turns = buildTurns([
      msg('user', 'sigue por donde lo dejaste', '2026-10-01T09:00:00Z'),
      msg('assistant', 'hecho la otra vez', '2026-10-01T09:05:00Z'),
    ], [run('r3', 'sigue por donde lo dejaste', '2026-11-01T12:00:00Z')]);
    expect(turns.map((turn) => turn.kind)).toEqual(['transcript', 'run']);
  });

  it('un trabajo fallido se resume con su error', () => {
    const turns = buildTurns([], [run('r4', 'x', '2026-11-01T12:00:00Z', {
      status: 'failed', resultSummary: null, errorMessage: 'host caído',
    })]);
    expect(turns[0]?.answer).toBe('host caído');
  });
});

describe('fullAnswer · lo que copia la tarjeta plegada', () => {
  it('la respuesta del transcript se copia entera, con su Markdown', () => {
    const turns = buildTurns([
      msg('user', 'qué pasa', '2026-11-01T09:00:00Z'),
      msg('assistant', '**El pool** se agota', '2026-11-01T09:00:10Z'),
    ], []);
    expect(fullAnswer(turns[0]!)).toBe('**El pool** se agota');
  });

  it('la de un trabajo cortada por el core no se ofrece: media respuesta no es la respuesta', () => {
    const cortada = 'x'.repeat(RESULT_SUMMARY_MAX);
    const turns = buildTurns([], [
      run('r5', 'larga', '2026-11-01T12:00:00Z', { resultSummary: cortada }),
      run('r6', 'corta', '2026-11-01T13:00:00Z', { resultSummary: 'hecho' }),
    ]);
    expect(fullAnswer(turns[0]!)).toBeNull();
    expect(fullAnswer(turns[1]!)).toBe('hecho');
  });

  it('sin respuesta no hay nada que copiar', () => {
    const turns = buildTurns([], [run('r7', 'x', '2026-11-01T12:00:00Z', { status: 'running', resultSummary: null })]);
    expect(fullAnswer(turns[0]!)).toBeNull();
  });
});

describe('oneLine', () => {
  it('aplana y recorta', () => {
    expect(oneLine('a\n\n  b')).toBe('a b');
    expect(oneLine('x'.repeat(10), 5)).toBe('xxxx…');
    expect(oneLine(null)).toBe('');
  });

  it('plegado se lee como frase: sin comillas de código ni negritas', () => {
    expect(oneLine('hay un `finally` que **falta**')).toBe('hay un finally que falta');
    expect(oneLine('## Resumen\nTodo bien')).toBe('Resumen Todo bien');
  });
});


describe('metadatos del contexto y adjuntos', () => {
  const attachment = `[jarvis attachments] The core staged these user-provided files on this execution host.
Do not modify or delete them, and do not assume their display names are filesystem paths.
They are copies: anything you change here is lost when the run ends.
- "captura.png" (image/png, 1591595 bytes): /tmp/jarvis-attachments/abc/xyz

`;

  it('oculta el contexto y conserva los datos visibles del adjunto', () => {
    expect(parsePrompt(`<environment_context><cwd>/tmp</cwd></environment_context>\n${attachment}Revisa la imagen`)).toEqual({
      text: 'Revisa la imagen', attachments: [{ name: 'captura.png', mime: 'image/png', size: 1591595 }],
    });
  });

  it('descarta los mensajes de entorno sin crear turnos vacíos', () => {
    const turns = transcriptTurns([
      msg('user', '<environment_context><cwd>/home/zeus</cwd></environment_context>', null),
      msg('user', 'hola', null), msg('assistant', 'listo', null),
    ]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.prompt).toBe('hola');
  });

  it('combina el trabajo con su mensaje del transcript y conserva el texto entero y el adjunto', () => {
    const body = 'Vamos a cambiar la interfaz y revisar el diseño';
    const turns = buildTurns([
      msg('user', attachment + body, '2026-11-01T10:00:02Z'),
      msg('assistant', 'Terminado', '2026-11-01T10:01:00Z'),
    ], [run('r8', body, '2026-11-01T10:00:00Z')]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.kind).toBe('run');
    expect(turns[0]?.prompt).toBe(body);
    expect(turns[0]?.attachments[0]?.name).toBe('captura.png');
  });

  it('mantiene mensajes con solo adjuntos', () => {
    const turns = transcriptTurns([msg('user', attachment, null)]);
    expect(turns).toHaveLength(1);
    expect(turns[0]?.attachments).toHaveLength(1);
  });
});

describe('el turno en curso', () => {
  it('un aviso del arnés delante de lo pedido no impide reconocer el trabajo, y no se pinta como texto de la persona', () => {
    const reminder = '<system-reminder>\nAttribution for git commits…\n</system-reminder>\n';
    expect(parsePrompt(`${reminder}bien, otro cambio`).text).toBe('bien, otro cambio');
    const turns = buildTurns([
      msg('user', `${reminder}bien, otro cambio en las notificaciones`, '2026-12-16T15:31:29Z'),
      msg('assistant', 'Empiezo por ver el estado.', '2026-12-16T15:31:35Z'),
    ], [run('r1', 'bien, otro cambio en las notificaciones', '2026-12-16T15:31:25Z', { status: 'running', finishedAt: null, resultSummary: null })]);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ kind: 'run', prompt: 'bien, otro cambio en las notificaciones' });
  });

  it('un trabajo en marcha sin su turno en el transcript va al final, no arriba de lo último que se dijo', () => {
    const turns = buildTurns([
      msg('user', 'pregunta anterior', '2026-12-16T15:00:00Z'),
      msg('assistant', 'respuesta anterior', '2026-12-16T15:00:10Z'),
      msg('user', 'algo escrito desde la terminal', '2026-12-16T15:31:40Z'),
    ], [run('r2', 'pedido que aún no llegó al transcript', '2026-12-16T15:31:25Z', { status: 'running', finishedAt: null, resultSummary: null })]);
    expect(turns.map((turn) => turn.kind)).toEqual(['transcript', 'transcript', 'run']);
  });
});
