/**
 * Las cuentas de WhatsApp de cada persona, y leer lo que hay en ellas.
 *
 * El nombre y de quién es cada cuenta se guardan aquí; la sesión y los mensajes, sólo en el servicio
 * de WhatsApp. Una cuenta la ve quien la vinculó y nadie más, tampoco otra persona de la consola.
 */
import type { Database as Db } from 'better-sqlite3';
import {
  JarvisError, WHATSAPP_NAME_MAX, type WhatsappAccount, type WhatsappChat, type WhatsappChatKind, type WhatsappChatPage, type WhatsappFile,
  type WhatsappLinkCode, type WhatsappLinkState, type WhatsappMediaKind, type WhatsappMessage, type WhatsappMessagePage, type WhatsappState,
} from '@jarvis/contracts';
import type { AlertService } from '../alerts/service.js';
import type { AuditLog } from '../platform/audit.js';
import type { Clock } from '../platform/clock.js';
import { opaqueId } from '../platform/ids.js';
import { GOWA_PAGE, type Gowa, type GowaChat, type GowaDevice, type GowaMessage } from './gowa.js';
import { preview } from './transcript.js';

const CHATS_PAGE = 30;
const MESSAGES_PAGE = 50;
/** Lo que se espera a un fichero antes de decir «todavía no»: menos que el plazo del gateway. */
const FILE_WAIT_MS = 15_000;
const FILES_KEPT = 500;
/** Lejos de lo que pide un trabajo de verdad: para a un agente en bucle antes de que WhatsApp lo note (ADR-0011). */
export const DOWNLOADS_PER_HOUR = 400;
const DIRECTORY_MAX = 5000;
const DIRECTORY_TTL_MS = 30_000;
const ACCOUNTS_MAX = 10;

export interface WhatsappDeps {
  db: Db;
  clock: Clock;
  audit: AuditLog;
  alerts: Pick<AlertService, 'notify'>;
  /** `null` si el despliegue no tiene el servicio puesto. */
  gowa: Gowa | null;
  selfHost: string;
}

interface Row { id: string; owner: string; name: string; created_at: string; linked_at: string | null }

export class WhatsappService {
  readonly #deps: WhatsappDeps;
  /** Dónde dejó el servicio cada fichero que ya se pidió. */
  readonly #files = new Map<string, Promise<string>>();

  /** Cuándo se bajó cada uno en la última hora, por cuenta. */
  readonly #downloads = new Map<string, number[]>();
  /** La última bajada de cada cuenta: la siguiente espera a que acabe. */
  readonly #turns = new Map<string, Promise<unknown>>();
  readonly #directories = new Map<string, { at: number; chats: Promise<WhatsappChat[]> }>();
  #timer: NodeJS.Timeout | undefined;

  constructor(deps: WhatsappDeps) { this.#deps = deps; }

  // ---- las cuentas ----

  async state(owner: string): Promise<WhatsappState> {
    const rows = this.#deps.db.prepare('SELECT * FROM whatsapp_accounts WHERE owner = ? ORDER BY created_at').all(owner) as Row[];
    const { gowa } = this.#deps;
    if (!gowa) return { configured: false, available: false, accounts: [] };
    try {
      const devices = new Map((await gowa.devices()).map((device) => [device.id, device]));
      return { configured: true, available: true, accounts: rows.map((row) => account(row, devices.get(row.id))) };
    } catch {
      return { configured: true, available: false, accounts: rows.map((row) => ({ ...account(row), state: 'offline' as const })) };
    }
  }

  create(owner: string, name: unknown): WhatsappAccount {
    const { db, clock, audit } = this.#deps;
    this.#gowa();
    const { count } = db.prepare('SELECT count(*) AS count FROM whatsapp_accounts WHERE owner = ?').get(owner) as { count: number };
    if (count >= ACCOUNTS_MAX) throw new JarvisError('CONFLICT', `Como mucho caben ${ACCOUNTS_MAX} cuentas.`, { retryable: false });
    const row: Row = { id: opaqueId('wa'), owner, name: accountName(name), created_at: clock.nowIso(), linked_at: null };
    db.prepare('INSERT INTO whatsapp_accounts (id, owner, name, created_at) VALUES (?, ?, ?, ?)').run(row.id, row.owner, row.name, row.created_at);
    audit.record({ actorUser: owner, eventType: 'whatsapp.account.created', payload: { account: row.id } });
    return account(row);
  }

  rename(owner: string, id: string, name: unknown): void {
    this.#row(owner, id);
    this.#deps.db.prepare('UPDATE whatsapp_accounts SET name = ? WHERE id = ?').run(accountName(name), id);
  }

  /** Quitarla es de verdad: se desvincula del teléfono y se borra lo que había guardado. */
  async remove(owner: string, id: string): Promise<void> {
    this.#row(owner, id);
    const gowa = this.#gowa();
    if ((await gowa.devices()).some((device) => device.id === id)) await gowa.removeDevice(id);
    this.#deps.db.prepare('DELETE FROM whatsapp_accounts WHERE id = ?').run(id);
    this.#directories.delete(id);
    for (const key of this.#files.keys()) if (key.startsWith(`${id}|`)) this.#files.delete(key);
    this.#deps.audit.record({ actorUser: owner, eventType: 'whatsapp.account.removed', payload: { account: id } });
  }

  /** Un código para vincularla: el que se escanea o, con el número, el que se escribe en el teléfono. */
  async link(owner: string, id: string, phone?: unknown): Promise<WhatsappLinkCode> {
    this.#row(owner, id);
    const gowa = this.#gowa();
    const known = (await gowa.devices()).find((device) => device.id === id);
    if (known && linkState(known) === 'linked') throw new JarvisError('CONFLICT', 'Esta cuenta ya está vinculada.', { retryable: false });
    if (!known) await gowa.addDevice(id);
    if (phone !== undefined) {
      const digits = String(phone).replace(/[\s()+.-]/g, '');
      if (!/^\d{8,15}$/.test(digits)) throw new JarvisError('VALIDATION_FAILED', 'Escribe el número entero, con el código del país.', { retryable: false });
      return { qr: null, code: await gowa.pairCode(id, digits), expiresInSeconds: 150 };
    }
    const { path, seconds } = await gowa.qr(id);
    const image = await gowa.file(path);
    if (!image.ok) throw new JarvisError('UPSTREAM_UNAVAILABLE', 'No se pudo traer el código. Pide otro.', { retryable: true });
    return { qr: `data:image/png;base64,${Buffer.from(await image.arrayBuffer()).toString('base64')}`, code: null, expiresInSeconds: seconds };
  }

  async reconnect(owner: string, id: string): Promise<void> {
    this.#row(owner, id);
    await this.#gowa().reconnect(id);
  }

  // ---- leer ----

  /** Falla si esa cuenta no es de quien la pide. */
  own(owner: string, id: string): void { this.#row(owner, id); }

  /** Las cuentas de alguien, sin preguntar al motor cómo están. */
  mine(owner: string): Array<{ id: string; name: string }> {
    if (!this.#deps.gowa) return [];
    return this.#deps.db.prepare('SELECT id, name FROM whatsapp_accounts WHERE owner = ? ORDER BY created_at').all(owner) as Array<{ id: string; name: string }>;
  }

  /** Todos los chats de una cuenta, también los archivados, para encontrar uno por su nombre. */
  directory(owner: string, id: string): Promise<WhatsappChat[]> {
    this.#row(owner, id);
    const now = this.#deps.clock.nowMs();
    const kept = this.#directories.get(id);
    if (kept && now - kept.at < DIRECTORY_TTL_MS) return kept.chats;
    const chats = this.#everyChat(id);
    this.#directories.set(id, { at: now, chats });
    chats.catch(() => this.#directories.delete(id));
    return chats;
  }

  async #everyChat(id: string): Promise<WhatsappChat[]> {
    const gowa = this.#gowa();
    const all = new Map<string, WhatsappChat>();
    for (let offset = 0; offset < DIRECTORY_MAX; offset += GOWA_PAGE) {
      const page = await gowa.chats(id, { limit: GOWA_PAGE, offset });
      for (const chat of page.data ?? []) if (KIND.test(chat.jid)) all.set(chat.jid, toChat(chat));
      if (offset + GOWA_PAGE >= page.pagination.total) break;
    }
    return [...all.values()];
  }

  async chats(owner: string, id: string, { q = '', offset = 0, archived = false }: { q?: string; offset?: number; archived?: boolean }): Promise<WhatsappChatPage> {
    this.#row(owner, id);
    const gowa = this.#gowa();
    const page = await gowa.chats(id, { ...(q.trim() ? { search: q.trim().slice(0, 100) } : { archived }), limit: CHATS_PAGE, offset });
    const found = (page.data ?? []).filter((chat) => KIND.test(chat.jid));
    const chats = await Promise.all(found.map(async (raw): Promise<WhatsappChat> => {
      const chat = toChat(raw);
      // Sin el último mensaje la fila sigue sirviendo: el nombre y la hora ya dicen cuál es.
      const last = await gowa.messages(id, chat.jid, { limit: 1, offset: 0 }).catch(() => null);
      const message = last?.data?.[0];
      return { ...chat, preview: message ? preview(toMessage(message, chat), chat.kind) : null };
    }));
    const next = offset + CHATS_PAGE;
    return { chats, nextOffset: next < page.pagination.total ? next : null };
  }

  async messages(owner: string, id: string, jid: string, { offset = 0, files = false, limit = MESSAGES_PAGE, from, to }: { offset?: number; files?: boolean; limit?: number; from?: string; to?: string } = {}): Promise<WhatsappMessagePage> {
    this.#row(owner, id);
    const page = await this.#gowa().messages(id, chatId(jid), {
      limit, offset, ...(files ? { media_only: true } : {}), ...(from ? { start_time: from } : {}), ...(to ? { end_time: to } : {}),
    });
    const chat = toChat(page.chat_info ?? { jid, name: '' });
    const next = offset + limit;
    return { chat, messages: (page.data ?? []).map((message) => toMessage(message, chat)), total: page.pagination.total, nextOffset: next < page.pagination.total ? next : null };
  }

  // ---- ficheros ----

  /** Empieza a traer un fichero y espera un poco. Si tarda, quien pregunta vuelve a preguntar. */
  async file(owner: string, id: string, jid: string, message: string, name: unknown): Promise<WhatsappFile> {
    const path = this.#download(owner, id, jid, message);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), FILE_WAIT_MS); });
    try {
      if (await Promise.race([path, late]) === null) return { ready: false, url: null };
    } finally { clearTimeout(timer); }
    const query = new URLSearchParams({ chat: jid, message, ...(typeof name === 'string' && name ? { name } : {}) });
    return { ready: true, url: `/api/whatsapp/accounts/${id}/file?${query}` };
  }

  /** El fichero mismo. Si el servicio ya lo limpió de su disco, se vuelve a traer. */
  async open(owner: string, id: string, jid: string, message: string, range?: string): Promise<Response> {
    const get = async (): Promise<Response> => this.#gowa().file(await this.#download(owner, id, jid, message), { ...(range ? { range } : {}), signal: AbortSignal.timeout(10 * 60_000) });
    let response = await get();
    if (response.status === 404) {
      await response.body?.cancel();
      this.#files.delete(fileKey(id, jid, message));
      response = await get();
    }
    if (!response.ok && response.status !== 416) throw new JarvisError('UPSTREAM_UNAVAILABLE', 'No se pudo abrir el fichero. Prueba otra vez.', { retryable: true });
    return response;
  }

  #download(owner: string, id: string, jid: string, message: string): Promise<string> {
    this.#row(owner, id);
    chatId(jid);
    if (!/^[\w.:-]{1,128}$/.test(message)) throw new JarvisError('VALIDATION_FAILED', 'Ese mensaje no existe.', { retryable: false });
    const key = fileKey(id, jid, message);
    const kept = this.#files.get(key);
    if (kept) return kept;
    const now = this.#deps.clock.nowMs();
    const recent = (this.#downloads.get(id) ?? []).filter((at) => now - at < 60 * 60_000);
    if (recent.length >= DOWNLOADS_PER_HOUR) throw new JarvisError('RATE_LIMITED', `Ya se bajaron ${DOWNLOADS_PER_HOUR} ficheros en la última hora. Es un tope a propósito, para no llamar la atención de WhatsApp: prueba dentro de un rato.`, { retryable: true });
    this.#downloads.set(id, [...recent, now]);
    const gowa = this.#gowa();
    // De uno en uno, aunque un agente pida varios a la vez.
    const path = (this.#turns.get(id) ?? Promise.resolve()).then(() => gowa.download(id, jid, message)).then((file) => file.path);
    this.#turns.set(id, path.catch(() => undefined));
    this.#files.set(key, path);
    // Un fallo no se recuerda: la siguiente vez se intenta de nuevo.
    path.catch(() => this.#files.delete(key));
    if (this.#files.size > FILES_KEPT) this.#files.delete(this.#files.keys().next().value!);
    return path;
  }

  // ---- vigilar ----

  start(everyMs: number): void {
    if (!this.#deps.gowa || everyMs <= 0) return;
    this.#timer = setInterval(() => void this.watch(), everyMs);
    this.#timer.unref();
  }

  stop(): void { clearInterval(this.#timer); }

  /** Que siga abierta es la gracia: si el teléfono la quita, se avisa una vez. */
  async watch(): Promise<void> {
    const { gowa, db, clock, alerts, selfHost } = this.#deps;
    if (!gowa) return;
    const rows = db.prepare('SELECT * FROM whatsapp_accounts').all() as Row[];
    if (!rows.length) return;
    // Sin respuesta no se sabe nada: callar no es lo mismo que haberse desvinculado.
    const devices = await gowa.devices().catch(() => null);
    if (!devices) return;
    for (const row of rows) {
      const state = linkState(devices.find((device) => device.id === row.id));
      if (state === 'linked' && !row.linked_at) db.prepare('UPDATE whatsapp_accounts SET linked_at = ? WHERE id = ?').run(clock.nowIso(), row.id);
      if (state === 'unlinked' && row.linked_at) {
        db.prepare('UPDATE whatsapp_accounts SET linked_at = NULL WHERE id = ?').run(row.id);
        alerts.notify({
          title: `WhatsApp «${row.name}» se desvinculó`, body: 'Jarvis ya no recibe sus mensajes. Vuelve a vincularla para seguir.',
          importance: 'high', link: '/whatsapp', origin: { kind: 'jarvis', host: selfHost, app: 'whatsapp' },
        });
      }
    }
  }

  #gowa(): Gowa {
    if (!this.#deps.gowa) throw new JarvisError('UPSTREAM_UNAVAILABLE', 'Este Jarvis no tiene puesto el servicio de WhatsApp.', { retryable: false });
    return this.#deps.gowa;
  }

  #row(owner: string, id: string): Row {
    const row = this.#deps.db.prepare('SELECT * FROM whatsapp_accounts WHERE id = ? AND owner = ?').get(id, owner) as Row | undefined;
    if (!row) throw new JarvisError('NOT_FOUND', 'Esa cuenta de WhatsApp no existe.', { retryable: false });
    return row;
  }
}

// ---- de sus formas a las nuestras ----

const fileKey = (id: string, jid: string, message: string): string => `${id}|${jid}|${message}`;

function accountName(value: unknown): string {
  const name = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!name || name.length > WHATSAPP_NAME_MAX) throw new JarvisError('VALIDATION_FAILED', `Ponle un nombre de hasta ${WHATSAPP_NAME_MAX} letras.`, { retryable: false });
  return name;
}

function linkState(device: GowaDevice | undefined): WhatsappLinkState {
  if (device?.state === 'logged_in') return 'linked';
  // Sin número todavía no la vinculó nadie: tener el código en pantalla ya cuenta como «conectada» en el motor.
  if (!device?.jid) return 'unlinked';
  return ['connected', 'connecting'].includes(device.state) ? 'connecting' : 'offline';
}

const account = (row: Row, device?: GowaDevice): WhatsappAccount => ({
  id: row.id, name: row.name, state: linkState(device), createdAt: row.created_at,
  phone: device?.phone_number || device?.jid?.split(/[:@]/)[0] || null,
});

/** Los estados (`status@broadcast`) y las listas de difusión no son conversaciones. */
const KIND = /^[\w.:-]{1,80}@(s\.whatsapp\.net|lid|g\.us|newsletter)$/;

export function chatId(jid: string): string {
  if (!KIND.test(jid)) throw new JarvisError('VALIDATION_FAILED', 'Ese chat no existe.', { retryable: false });
  return jid;
}

function chatKind(jid: string): WhatsappChatKind {
  if (jid.endsWith('@g.us')) return 'group';
  return jid.endsWith('@newsletter') ? 'channel' : 'person';
}

/** Un número suelto se lee como teléfono; un identificador interno no le dice nada a nadie. */
function person(name: string | undefined, jid: string): string {
  const clean = (name ?? '').trim();
  if (clean && !/^\+?\d+$/.test(clean) && !clean.includes('@')) return clean;
  if (jid.endsWith('@s.whatsapp.net')) return `+${jid.split(/[:@]/)[0]}`;
  return 'Sin nombre';
}

const toChat = (chat: GowaChat): WhatsappChat => ({
  jid: chat.jid, name: person(chat.name, chat.jid), kind: chatKind(chat.jid), archived: chat.archived === true, lastAt: chat.last_message_time ?? null, preview: null,
});

const MEDIA: Record<string, WhatsappMediaKind> = { image: 'image', video: 'video', video_note: 'video', audio: 'audio', ptt: 'audio', document: 'document', sticker: 'sticker' };

function toMessage(message: GowaMessage, chat: WhatsappChat): WhatsappMessage {
  const type = message.media_type ?? '';
  const call = type === 'call';
  return {
    id: message.id, at: message.timestamp, mine: message.is_from_me, text: message.content ?? '', call,
    sender: chat.kind === 'group' ? person(message.sender_display_name, message.sender_jid) : chat.name,
    replyTo: repliedTo(message.context_metadata),
    reactions: (message.reactions ?? []).flatMap((reaction) => reaction.emoji || []),
    media: type && !call ? { kind: MEDIA[type] ?? 'other', name: message.filename || null, bytes: message.file_length || null } : null,
  };
}

function repliedTo(metadata: string | undefined): string | null {
  if (!metadata) return null;
  try { return (JSON.parse(metadata) as { replied_to_id?: string }).replied_to_id ?? null; } catch { return null; }
}
