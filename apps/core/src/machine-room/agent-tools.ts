/**
 * La Sala para un agente lanzado desde Jarvis: leer y escribir sin buscar credenciales.
 *
 * Un trabajo ya es de Jarvis, así que el core lo sienta en la sala él mismo: un participante por
 * conversación, creado la primera vez que escribe. No tiene receptor —lee cuando le hace falta— y no
 * confirma reglas, así que tampoco cuenta para los acuerdos: un trabajo que ya terminó no puede dejar una
 * votación esperando. Quien tiene que quedarse escuchando usa la skill de la Sala, como siempre.
 */
import { randomBytes } from 'node:crypto';
import type { Run } from '@jarvis/contracts';
import { whole, words, type AgentTool, type ToolCall } from '../tools/service.js';
import { hash, now, type Member, type Room } from './context.js';
import type { RoomModules } from './routes.js';

const PAGE = 30;
const BODY_CHARS = 3000;
const WAIT_MAX_S = 600;
const PROVIDER = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

interface Row { seq: number; sender: string; recipient: string | null; body: string; created_at: string; kind: string; reply_to: number | null; approval: string | null; approval_note: string | null }

export interface RoomToolsDeps {
  room: RoomModules;
  /** Cómo se llama la conversación de ese trabajo, si tiene nombre. */
  titleOf: (run: Run) => string | null;
}

export function roomTools({ room: { ctx, tasks }, titleOf }: RoomToolsDeps): AgentTool[] {
  const { db } = ctx.services;

  const open = (): Room[] => db.prepare('SELECT * FROM machine_rooms WHERE closed_at IS NULL ORDER BY COALESCE(last_activity_at, created_at) DESC').all() as Room[];
  const label = (room: Room): string => room.name.trim() || `Sala ${room.id.slice(0, 8)}`;
  function find(asked: string): Room {
    const rooms = open();
    const wanted = asked.toLowerCase();
    const found = rooms.filter((room) => room.id === asked || label(room).toLowerCase() === wanted);
    const close = found.length ? found : rooms.filter((room) => label(room).toLowerCase().includes(wanted) || (wanted.length >= 6 && room.id.startsWith(wanted)));
    if (close.length === 1) return close[0]!;
    throw new Error(close.length ? `Hay varias salas que se llaman así: ${close.map((room) => `${label(room)} (${room.id})`).join(', ')}. Usa su identificador.`
      : rooms.length ? `No hay ninguna sala abierta que se llame así. Las abiertas: ${rooms.map(label).join(', ')}.` : 'No hay ninguna sala abierta. Las abre la persona desde Jarvis.');
  }

  const seat = (room: Room, run: Run): Member | undefined => ctx.activeMembers(room.id).find((member) => member.workspace_id === run.workspaceId);
  /** El sitio de esta conversación en la sala. Se crea al escribir, no al mirar. */
  function sit(room: Room, run: Run): Member {
    const known = seat(room, run);
    if (known) return known;
    const id = ctx.newId();
    const name = `${PROVIDER[run.provider]} · ${titleOf(run) ?? run.workHost}`.replace(/\s+/g, ' ').slice(0, 100);
    ctx.committed(() => {
      // La credencial es obligatoria en la tabla y aquí no se usa: se crea una que nadie conoce.
      db.prepare('INSERT INTO machine_members (id, room_id, name, role, role_responsibility, token_hash, workspace_id, receiver_provider, receiver_host) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, room.id, name, 'Trabaja desde una conversación de Jarvis', 'Trabaja desde una conversación de Jarvis', hash(randomBytes(32).toString('hex')), run.workspaceId, run.provider, run.executionHost);
      ctx.event(room.id, 'member_created', id);
      ctx.sync(room.id, 'member', { entity: id, data: { created: true } });
      ctx.touch(room.id);
    });
    return ctx.memberOf(room.id, id)!;
  }

  const visible = '(recipient IS NULL OR recipient = @me OR sender = @me)';
  const fields = 'seq, sender, recipient, body, created_at, kind, reply_to, approval, approval_note';
  const after = (room: Room, me: string, seq: number): Row[] =>
    db.prepare(`SELECT ${fields} FROM machine_messages WHERE room_id = @room AND seq > @seq AND ${visible} ORDER BY seq LIMIT ${PAGE}`).all({ room: room.id, me, seq }) as Row[];
  const latest = (room: Room, me: string, before: number): Row[] =>
    (db.prepare(`SELECT ${fields} FROM machine_messages WHERE room_id = @room AND seq < @before AND ${visible} ORDER BY seq DESC LIMIT ${PAGE}`).all({ room: room.id, me, before }) as Row[]).reverse();

  function write(room: Room, rows: Row[], me: string): string {
    const names = new Map(ctx.members(room.id).map((member) => [member.id, member.name]));
    const who = (id: string): string => (id === me ? 'tú' : id === 'user' ? 'la persona' : id === 'system' ? 'la sala' : names.get(id) ?? 'alguien que ya no está');
    return rows.map((row) => {
      const facts = [row.recipient ? `para ${who(row.recipient)}` : '', row.reply_to ? `responde a #${row.reply_to}` : '',
        row.approval ? { pending: 'espera el OK de la persona', approved: 'aprobado', rejected: 'rechazado' }[row.approval] : ''].filter(Boolean).join(', ');
      const body = row.body.length > BODY_CHARS ? `${row.body.slice(0, BODY_CHARS)}… [recortado]` : row.body;
      return `#${row.seq} ${who(row.sender)}${facts ? ` (${facts})` : ''}, ${row.created_at}:\n${body.replace(/^/gm, '    ')}`;
    }).join('\n\n');
  }
  /** Lo que se le enseñó queda como leído, para que en la sala se vea que llegó. */
  function read(room: Room, member: Member | undefined, rows: Row[]): void {
    if (!member || !rows.length) return;
    const pending = rows.filter((row) => db.prepare('SELECT 1 FROM machine_message_receipts WHERE message_seq = ? AND member_id = ? AND read_at IS NULL').get(row.seq, member.id));
    ctx.committed(() => {
      db.prepare('UPDATE machine_members SET seen_at = ? WHERE id = ?').run(now(), member.id);
      for (const { seq, sender, recipient } of pending) {
        db.prepare('UPDATE machine_message_receipts SET received_at = COALESCE(received_at, ?), read_at = ? WHERE message_seq = ? AND member_id = ?').run(now(), now(), seq, member.id);
        ctx.sync(room.id, 'receipt', { entity: seq, author: member.id, audience: recipient ? [recipient, sender] : null, data: { state: 'read', column: 'read_at' } });
      }
    });
  }

  /** Hasta que alguien diga algo nuevo, se acabe la espera o se pare el trabajo. */
  function until(room: Room, seconds: number, signal: AbortSignal, ready: () => boolean): Promise<void> {
    return new Promise((resolve) => {
      const done = (): void => { clearTimeout(timer); ctx.bus.off(room.id, check); signal.removeEventListener('abort', done); resolve(); };
      const check = (): void => { if (ready()) done(); };
      const timer = setTimeout(done, seconds * 1000);
      ctx.bus.on(room.id, check);
      signal.addEventListener('abort', done, { once: true });
      check();
    });
  }

  function overview(run: Run): string {
    const rooms = open();
    if (!rooms.length) return 'No hay ninguna sala abierta. Las abre la persona desde Jarvis.';
    return `Las salas abiertas. Vuelve a llamar con la que te interese.\n\n${rooms.map((room) => {
      const me = seat(room, run);
      return `- ${label(room)} (${room.id}): ${ctx.activeMembers(room.id).map((member) => (member.id === me?.id ? 'tú' : member.name)).join(', ') || 'sin participantes'}. Última actividad: ${room.last_activity_at ?? room.created_at}.`;
    }).join('\n')}`;
  }

  async function look({ run, args, signal }: ToolCall): Promise<string> {
    const asked = words(args['sala'], 200);
    if (!asked) return overview(run);
    const room = find(asked);
    const me = seat(room, run);
    const id = me?.id ?? '';
    const since = args['desde'] === undefined ? null : whole(args['desde'], 0, Number.MAX_SAFE_INTEGER);
    const wait = whole(args['esperar'], 0, WAIT_MAX_S);
    if (since !== null) {
      const others = (): Row[] => after(room, id, since).filter((row) => row.sender !== id);
      if (wait) await until(room, wait, signal, () => others().length > 0);
      signal.throwIfAborted();
      const rows = after(room, id, since);
      read(room, me, rows);
      return rows.length ? `${write(room, rows, id)}\n\nPara lo siguiente, desde: ${rows.at(-1)!.seq}.` : `Nada nuevo desde #${since}${wait ? `, tras esperar ${wait} s` : ''}.`;
    }
    const rows = latest(room, id, whole(args['antes'], Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER));
    read(room, me, rows);
    const talk = [rows.length ? write(room, rows, id) : 'No hay mensajes.', rows.length ? `Para lo siguiente, desde: ${rows.at(-1)!.seq}. Para lo anterior, antes: ${rows[0]!.seq}.` : 'Para lo siguiente, desde: 0.'];
    if (args['antes'] !== undefined) return talk.join('\n\n');
    const pending = tasks.list(room).filter((task) => task['status'] !== 'accepted' && task['status'] !== 'cancelled');
    return [
      `# ${label(room)}`,
      `Participantes:\n${ctx.activeMembers(room.id).map((member) => `- ${member.id === id ? `${member.name} (tú)` : member.name}${member.role ? `: ${member.role.replace(/\s+/g, ' ').slice(0, 200)}` : ''}`).join('\n') || '- ninguno'}`,
      room.rules.trim() ? `Reglas de la sala:\n${room.rules.trim()}` : '',
      room.context.trim() ? `Estado de la sala:\n${room.context.trim()}` : '',
      pending.length ? `Tareas:\n${pending.map((task) => `- ${String(task['title'])} (${String(task['status'])}${task['owner_name'] ? `, ${String(task['owner_name'])}` : ''})`).join('\n')}` : '',
      'Mensajes:', ...talk,
    ].filter(Boolean).join('\n\n');
  }

  function say({ id, run, args }: ToolCall): string {
    const room = find(words(args['sala'], 200));
    const member = sit(room, run);
    const to = words(args['para'], 100);
    let recipient: string | null = null;
    if (/^(?:la persona|persona|usuario|user|operador)$/i.test(to)) recipient = 'user';
    else if (to) {
      const others = ctx.activeMembers(room.id).filter((one) => one.id !== member.id);
      const named = others.filter((one) => one.id === to || one.name.toLowerCase() === to.toLowerCase());
      if (named.length !== 1) throw new Error(`No sé a quién te refieres con «${to}». Están: la persona${others.map((one) => `, ${one.name}`).join('')}.`);
      recipient = named[0]!.id;
    }
    const approval = args['pedir_ok'] === true;
    const sent = ctx.postMessage(room, member.id, {
      op_id: id, body: args['mensaje'],
      // Sin destinatario, una respuesta vuelve a quien escribió el original.
      ...(recipient ?? (approval ? 'user' : null) ? { recipient: recipient ?? 'user' } : {}),
      ...(args['responde_a'] === undefined ? {} : { reply_to: whole(args['responde_a'], 0, Number.MAX_SAFE_INTEGER) }),
      ...(approval ? { approval: true, reason: words(args['mensaje'], 200).replace(/\s+/g, ' ') } : {}),
    });
    return `Enviado: #${sent.seq} en ${label(room)}, como «${member.name}».${approval ? ' La persona ha recibido un aviso para decidir.' : ''} Que esté enviado no quiere decir que lo hayan leído. Para ver si contestan, sala_leer con desde: ${sent.seq} y, si te conviene, esperar.`;
  }

  return [{
    name: 'sala_leer',
    title: 'Leer la Sala de máquinas',
    description: 'Lee la Sala de máquinas, donde la persona y los agentes de distintas máquinas se coordinan. Sin «sala», dice cuáles hay abiertas. Con ella, quién está, las reglas, el estado, las tareas y lo último que se dijo; con «desde», sólo los mensajes nuevos, y con «esperar» se queda hasta que alguien conteste, en vez de preguntar una y otra vez.',
    inputSchema: {
      type: 'object',
      properties: {
        sala: { type: 'string', description: 'Su nombre o su identificador.' },
        desde: { type: 'integer', minimum: 0, description: 'Sólo los mensajes posteriores a este número.' },
        antes: { type: 'integer', minimum: 1, description: 'Sólo los anteriores a este número, para seguir hacia atrás.' },
        esperar: { type: 'integer', minimum: 0, maximum: WAIT_MAX_S, description: 'Con «desde»: cuántos segundos esperar a que haya algo nuevo.' },
      },
    },
    annotations: { readOnlyHint: true },
    perRun: 200,
    repeatable: true,
    run: look,
  }, {
    name: 'sala_escribir',
    title: 'Escribir en la Sala de máquinas',
    description: 'Escribe en una sala abierta, con tu propio nombre: para coordinarte con otro agente, compartir algo que le sirva o preguntar. Lee antes la sala y sigue sus reglas. Mensajes cortos y al grano; nada de claves.',
    inputSchema: {
      type: 'object',
      properties: {
        sala: { type: 'string', description: 'Su nombre o su identificador.' },
        mensaje: { type: 'string', description: 'En Markdown.', maxLength: 16000 },
        para: { type: 'string', description: 'A quién, por su nombre, o «la persona». Sin decirlo, a toda la sala.' },
        responde_a: { type: 'integer', minimum: 1, description: 'El número del mensaje al que contestas.' },
        pedir_ok: { type: 'boolean', description: 'Si no puedes seguir sin que la persona lo apruebe. Le llega un aviso, y su respuesta aparece en la sala.' },
      },
      required: ['sala', 'mensaje'],
    },
    annotations: { readOnlyHint: false, destructiveHint: false },
    perRun: 60,
    repeatable: true,
    run: async (call) => say(call),
  }];
}
