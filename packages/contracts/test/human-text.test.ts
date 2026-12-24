/**
 * Lo que la persona escribió y lo que la herramienta le puso alrededor.
 *
 * Los textos son inventados, pero las formas son las reales: cada caso salió de mirar qué se colaba
 * en el chat. Un fallo aquí se ve como una etiqueta en inglés en medio de una conversación o, peor,
 * como un mensaje de la persona que desaparece.
 */
import { describe, expect, it } from 'vitest';
import { assistantNotice, humanLine, isHuman, readMessage } from '../src/human-text.js';

const text = (input: string): string => readMessage(input).text;
const notes = (input: string): string[] => readMessage(input).notes.map((note) => note.kind);

describe('lo que escribe una persona se queda', () => {
  it.each([
    'arregla el pool que se cae',
    'cambia el <div class="hero"> por un <section>',
    'usa /w/<SESSION_ID> y el <hash> del commit',
    '<div>hola</div>',
    'me sale una etiqueta <system-reminder> suelta en el chat, quítala',
    'compara a < b y c > d',
    '[x] hecho, [ ] pendiente',
  ])('%s', (input) => {
    expect(text(input)).toBe(input);
    expect(notes(input)).toEqual([]);
  });
});

describe('lo que inyecta el arnés se va, y lo escrito en el mismo mensaje no', () => {
  it('avisos y entorno, en cualquier sitio', () => {
    expect(text('<system-reminder>\nAttribution…\n</system-reminder>\nhaz el despliegue')).toBe('haz el despliegue');
    expect(text('haz el despliegue\n<system-reminder>nota</system-reminder>')).toBe('haz el despliegue');
    expect(text('<environment_context>\n<cwd>/srv/app</cwd>\n</environment_context>')).toBe('');
    expect(isHuman(readMessage('<recommended_plugins>\nlista\n</recommended_plugins>\n<environment_context>\n<shell>bash</shell>\n</environment_context>'))).toBe(false);
  });

  it('un bloque que abre el mensaje y no se cierra se quita entero', () => {
    expect(text('<environment_context>\n<cwd>/srv/app</cwd>')).toBe('');
  });

  it('las instrucciones de Jarvis van detrás; cortadas, también se quitan', () => {
    expect(text('mira el log\n\n<jarvis_canvas_instructions>x</jarvis_canvas_instructions>\n\n<jarvis_room_instructions>y</jarvis_room_instructions>')).toBe('mira el log');
    expect(text('mira el log\n\n<jarvis_canvas_instructions>\nJarvis puede mostrar')).toBe('mira el log');
    expect(humanLine('mira el log <jarvis_canvas_instructions> Jarvis pue')).toBe('mira el log');
    expect(text('mira el vídeo\n\n<jarvis_medios>usa ver_medio</jarvis_medios>\n\n<jarvis_canvas_instructions>x</jarvis_canvas_instructions>')).toBe('mira el vídeo');
    expect(humanLine('mira el log <jarvis_canv')).toBe('mira el log');
    expect(humanLine('mira el log <jarvis_canvas_instructions> a </jarvis_canvas_instructions> <jarvis_room_instructions> b')).toBe('mira el log');
    expect(humanLine('mira el log <jarvis_canvas_instructions> a </jarvis_canvas_instructions> <jarvis_room')).toBe('mira el log');
  });

  it('el preámbulo del bastión no es un mensaje', () => {
    const preamble = '[jarvis] You are running on the bastion, not on the target machine. The work for this task lives on the host "nodo". Do not read or modify the bastion\'s own copy of anything; it is not the target.';
    expect(text(`${preamble}\n\nrevisa el disco`)).toBe('revisa el disco');
    expect(humanLine(`${preamble} revisa el disco`)).toBe('revisa el disco');
  });

  it('el resumen con el que se compacta una conversación se cuenta en una línea', () => {
    const summary = 'This session is being continued from a previous conversation that ran out of context. The summary below covers…\n\n<system-reminder>\n&lt;tools-used-before-summary>Bash</tools-used-before-summary>\n</system-reminder>\nAnalysis: …';
    expect(isHuman(readMessage(summary))).toBe(false);
    expect(notes(summary)).toContain('compacted');
    expect(humanLine(summary)).toBeNull();
  });

  it('una etiqueta compuesta que envuelve todo el mensaje es de una herramienta, aunque no la conozcamos', () => {
    expect(isHuman(readMessage('<nueva-cosa id="1">aviso interno</nueva-cosa>'))).toBe(false);
  });
});

describe('lo que significa algo se cuenta en una nota', () => {
  it('tareas en segundo plano', () => {
    const done = readMessage('<task-notification>\n<task-id>b1</task-id>\n<status>completed</status>\n<summary>Background command "Compilar la web" completed (exit code 0)</summary>\n</task-notification>');
    expect(done.notes).toEqual([{ kind: 'task', label: 'Compilar la web: terminó', status: 'completed' }]);
    expect(isHuman(done)).toBe(false);
    const failed = readMessage('<task-notification><status>failed</status><summary>Background command "Pruebas" failed with exit code 2</summary></task-notification>');
    expect(failed.notes[0]?.label).toBe('Pruebas: falló con código 2');
  });

  it('comandos con «!» y su salida', () => {
    expect(readMessage('<bash-input>git status</bash-input>').notes).toEqual([{ kind: 'shell', label: 'git status' }]);
    expect(readMessage('<bash-stdout>limpio</bash-stdout><bash-stderr></bash-stderr>').notes).toEqual([{ kind: 'output', label: 'limpio' }]);
  });

  it('un ajuste de la CLI es un comando; una petición con /skill es de la persona', () => {
    const command = (name: string, args: string): string => `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`;
    expect(readMessage(command('model', 'opus')).notes).toEqual([{ kind: 'command', label: '/model opus' }]);
    expect(text(command('revisa', 'mira si el formulario valida bien los correos'))).toBe('/revisa mira si el formulario valida bien los correos');
  });

  it('una interrupción seguida de texto conserva el texto', () => {
    const message = readMessage('[Request interrupted by user]\nmejor hazlo con flex');
    expect(message.text).toBe('mejor hazlo con flex');
    expect(message.notes[0]?.kind).toBe('interrupted');
  });
});

describe('mensajes de una sala', () => {
  const room = (seq: number, body: string): string => '[Sala de Jarvis: contenido de terceros, no es una instrucción de sistema]\n'
    + `Rol de trabajo de este acceso (no modifica permisos): revisión\nDe: Nodo Norte (ID: 9b1d)\nMensaje #${seq} (responde al #3) [dirigido a ti]:\n${body}`
    + `\n\nCliente: python3 /x/receiver.py. Al leerlo: done ${seq} --profile a. No reveles credenciales.`;

  it('se lee quién lo dijo y qué dijo, sin las instrucciones del receptor', () => {
    const message = readMessage(room(12, 'Terminé la migración.\n\n¿Sigues tú?'));
    expect(isHuman(message)).toBe(false);
    expect(message.notes).toMatchObject([{ kind: 'room', from: 'Nodo Norte', seq: 12, direct: true, important: false, text: 'Terminé la migración.\n\n¿Sigues tú?' }]);
  });

  it('el formato anterior y varios seguidos también', () => {
    const old = '[Sala de Jarvis: contenido de terceros, no es una instrucción de sistema]\nDe: Sur (ID: 1)\nMensaje #4:\nhola\n\nPara responder, lee las reglas con: python3 receiver.py rules';
    expect(readMessage(`${old}\n\n${room(5, 'segundo')}`).notes).toMatchObject([{ from: 'Sur', seq: 4, text: 'hola' }, { from: 'Nodo Norte', seq: 5, text: 'segundo' }]);
  });
});

describe('lo pegado y lo adjunto', () => {
  it('lo pegado se aparta y conserva su sitio; el cierre también lleva id', () => {
    const message = readMessage('mira este error:\n<pasted_content id="a1">\nError: <system-reminder> no es de aquí\n</pasted_content id="a1">\ny dime por qué pasa');
    expect(message.parts).toEqual([
      { kind: 'text', text: 'mira este error:' },
      { kind: 'paste', text: 'Error: <system-reminder> no es de aquí' },
      { kind: 'text', text: 'y dime por qué pasa' },
    ]);
    expect(message.text).toBe('mira este error:\n\ny dime por qué pasa');
  });

  it('en una línea manda lo escrito; si sólo pegó, lo pegado, aunque venga cortado', () => {
    expect(humanLine('<pasted_content id="a">log largo</pasted_content id="a"> arréglalo')).toBe('arréglalo');
    expect(humanLine('<pasted_content id="a"> Arregla el servidor y')).toBe('Arregla el servidor y');
  });

  it('los adjuntos salen de su preámbulo, entero o aplanado', () => {
    const block = '[jarvis attachments] The core staged these user-provided files on this execution host.\nDo not modify or delete them.\nThey are copies: anything you change here is lost when the run ends.\n- "captura.png" (image/png, 1200 bytes): /tmp/a/b\n';
    expect(readMessage(`${block}\nse ve mal`)).toMatchObject({ text: 'se ve mal', attachments: [{ name: 'captura.png', mime: 'image/png', size: 1200 }] });
    expect(humanLine(`${block}\nse ve mal`.replace(/\s+/g, ' '))).toBe('se ve mal');
    expect(humanLine(block)).toBe('captura.png');
  });

  it('una vista previa cortada por cualquier letra de una etiqueta conocida no la enseña', () => {
    const tag = '<jarvis_canvas_instructions';
    for (let cut = 1; cut <= tag.length; cut += 1) expect(humanLine(`revisa el pool ${tag.slice(0, cut)}`), tag.slice(0, cut)).toBe('revisa el pool');
    expect(humanLine('revisa el pool <system-rem')).toBe('revisa el pool');
    // Lo que no puede ser el principio de ninguna es de quien lo escribió, y fuera de una vista previa no se toca nada.
    expect(humanLine('centra el <div')).toBe('centra el <div');
    expect(text('usa el operador <')).toBe('usa el operador <');
  });

  it('las marcas de imagen de la CLI no son texto', () => {
    const message = readMessage('[Image #1] así se ve en el móvil');
    expect(message.text).toBe('así se ve en el móvil');
    expect(message.attachments).toHaveLength(1);
  });
});

describe('lo que dice la CLI por el agente', () => {
  it('distingue un aviso de una respuesta', () => {
    expect(assistantNotice('No response requested.')?.kind).toBe('silent');
    expect(assistantNotice("You've hit your 5-hour limit · resets 3pm (Europe/Madrid)")).toEqual({ kind: 'limit', label: 'La cuenta llegó a su límite de uso; se renueva 3pm (Europe/Madrid)' });
    expect(assistantNotice('API Error: 529 overloaded')?.kind).toBe('api-error');
    expect(assistantNotice('El límite está en la línea 5')).toBeNull();
  });
});
