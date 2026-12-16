/**
 * El flujo en vivo de una sala (`text/event-stream`), para la web y para los receptores.
 *
 * Lo que viaja es un aviso con identificadores —tipo, entidad, versión, autor— y nunca contenido:
 * quien lo recibe vuelve a leer por las rutas normales, que son las que aplican la visibilidad. Y
 * aun así los avisos se filtran antes de emitirse, de modo que un mensaje dirigido ni siquiera
 * existe para quien no participa.
 *
 * Reanudar: `Last-Event-ID` es el último id aplicado y el servidor manda estrictamente lo que
 * sigue. Si ese id ya cayó fuera de la retención, se avisa con `resync` y el cliente reconstruye su
 * estado desde el servidor, sin repetir acciones. El sondeo sigue existiendo como alternativa.
 */
import type { FastifyReply, FastifyRequest } from 'fastify';
import { JarvisError } from '@jarvis/contracts';
import { now, type RoomContext, type Viewer } from './context.js';

const KEEPALIVE_MS = 15_000;
const MAX_PENDING_BYTES = 4 * 1024 * 1024;
const MAX_STREAMS_PER_MEMBER = 3;

export function openRoomStream(ctx: RoomContext, request: FastifyRequest, reply: FastifyReply, roomId: string, viewer: Viewer): void {
  const room = ctx.getRoom(roomId);
  const memberId = viewer.kind === 'member' ? viewer.id : null;
  if (memberId && ctx.streamCount(memberId) >= MAX_STREAMS_PER_MEMBER) throw new JarvisError('RATE_LIMITED', 'too many open streams for this participant; close the old ones');
  const header = request.headers['last-event-id'] ?? (request.query as { last?: string } | undefined)?.last;
  const given = header === undefined ? null : Number.parseInt(String(header), 10);

  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  reply.raw.flushHeaders?.();

  let closed = false;
  let unregister: () => void = () => undefined;
  const keepalive = setInterval(() => {
    if (closed) return;
    // El acceso se vuelve a comprobar en cada latido: revocar o cerrar corta también lo ya abierto.
    const current = ctx.getRoom(roomId);
    if (memberId) {
      const member = ctx.memberOf(roomId, memberId);
      if (!member || member.revoked_at || member.removed_at) { close('revoked'); return; }
      ctx.services.db.prepare('UPDATE machine_members SET seen_at = ? WHERE id = ?').run(now(), memberId);
    }
    if (current.closed_at) { close('closed'); return; }
    write(': keepalive\n\n');
  }, KEEPALIVE_MS);
  keepalive.unref?.();
  const write = (chunk: string): void => {
    if (closed) return;
    try { reply.raw.write(chunk); } catch { finish(); return; }
    if (reply.raw.writableLength > MAX_PENDING_BYTES) {
      try { reply.raw.write('event: dropped\ndata: {"reason":"slow consumer"}\n\n'); } catch { /* ya no está */ }
      finish();
    }
  };

  const latest = ctx.latestSync(roomId);
  let cursor: number;
  write('retry: 3000\n');
  if (given === null || !Number.isFinite(given)) {
    cursor = latest;
    write(`event: hello\ndata: ${JSON.stringify({ cursor, rules_version: room.rules_version, closed: !!room.closed_at })}\n\n`);
  } else if (given < room.sync_floor || given > latest) {
    // El cursor del cliente cayó fuera de la retención (o la base volvió atrás): se reconstruye desde el servidor.
    cursor = latest;
    write(`event: resync\ndata: ${JSON.stringify({ cursor, reason: given > latest ? 'ahead' : 'retention' })}\n\n`);
  } else cursor = given;

  const flush = (): void => {
    if (closed) return;
    for (let rounds = 0; rounds < 20; rounds++) {
      const rows = ctx.syncSince(roomId, cursor, viewer);
      for (const row of rows) {
        cursor = row.id;
        write(`id: ${row.id}\nevent: sync\ndata: ${JSON.stringify({ id: row.id, type: row.type, entity: row.entity, version: row.version, author: row.author, at: row.created_at, data: row.data ? JSON.parse(row.data) : null })}\n\n`);
      }
      if (rows.length < 500) break;
    }
  };
  /** Cierra la conexión diciendo por qué; antes entrega lo último que quedó pendiente. */
  const close = (reason: string): void => {
    if (closed) return;
    try { flush(); } catch { /* el cierre no depende de poder leer */ }
    write(`event: ${reason}\ndata: ${JSON.stringify({ reason })}\n\n`);
    finish();
  };
  function finish(): void {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    ctx.bus.off(roomId, wake);
    unregister();
    try { reply.raw.end(); } catch { /* ya cerrado */ }
  }
  let scheduled = false;
  const wake = (): void => {
    if (scheduled) return;
    scheduled = true;
    setImmediate(() => { scheduled = false; flush(); });
  };
  unregister = ctx.registerStream({ room: roomId, member: memberId, close });
  ctx.bus.on(roomId, wake);


  request.raw.on('close', finish);
  reply.raw.on('error', finish);
  if (memberId) ctx.services.db.prepare('UPDATE machine_members SET seen_at = ? WHERE id = ?').run(now(), memberId);
  flush();
  if (room.closed_at) close('closed');
}

/**
 * El flujo de la lista de salas del operador: un aviso por cambio de cualquier sala, sin contenido.
 * Al reconectar no se reanuda por cursor: el cliente vuelve a pedir la lista, que es barata.
 */
export function openOperatorFeed(ctx: RoomContext, request: FastifyRequest, reply: FastifyReply): void {
  reply.hijack();
  reply.raw.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform', connection: 'keep-alive', 'x-accel-buffering': 'no' });
  reply.raw.flushHeaders?.();
  let closed = false;
  let cursor = ctx.latestSyncAny();
  const write = (chunk: string): void => {
    if (closed) return;
    try { reply.raw.write(chunk); } catch { finish(); return; }
    if (reply.raw.writableLength > MAX_PENDING_BYTES) finish();
  };
  const flush = (): void => {
    for (const row of ctx.syncAllSince(cursor)) {
      cursor = row.id;
      write(`id: ${row.id}\nevent: sync\ndata: ${JSON.stringify({ id: row.id, room: row.room_id, type: row.type, entity: row.entity })}\n\n`);
    }
  };
  let scheduled = false;
  const wake = (): void => { if (scheduled) return; scheduled = true; setImmediate(() => { scheduled = false; flush(); }); };
  const keepalive = setInterval(() => write(': keepalive\n\n'), KEEPALIVE_MS);
  keepalive.unref?.();
  function finish(): void {
    if (closed) return;
    closed = true;
    clearInterval(keepalive);
    ctx.bus.off('*', wake);
    try { reply.raw.end(); } catch { /* ya cerrado */ }
  }
  ctx.bus.on('*', wake);
  request.raw.on('close', finish);
  reply.raw.on('error', finish);
  write(`retry: 3000\nevent: hello\ndata: ${JSON.stringify({ cursor })}\n\n`);
}
