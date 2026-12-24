/** Los nombres que la IA puso a las sesiones, tengan o no un workspace abierto. */
import type { Database as Db } from 'better-sqlite3';
import type { SessionRef } from '@jarvis/contracts';

export const refKey = (ref: SessionRef): string => `${ref.host}|${ref.provider}|${ref.sessionId}`;

export class SessionNames {
  readonly #db: Db;

  constructor(db: Db) { this.#db = db; }

  all(): Map<string, string> {
    const rows = this.#db.prepare('SELECT host, provider, session_id, title FROM session_names').all() as Array<{ host: string; provider: string; session_id: string; title: string }>;
    return new Map(rows.map((row) => [`${row.host}|${row.provider}|${row.session_id}`, row.title]));
  }

  get(ref: SessionRef): string | null {
    const row = this.#db.prepare('SELECT title FROM session_names WHERE host = ? AND provider = ? AND session_id = ?')
      .get(ref.host, ref.provider, ref.sessionId) as { title: string } | undefined;
    return row?.title ?? null;
  }

  set(ref: SessionRef, title: string | null, at: string): void {
    if (title === null) this.#db.prepare('DELETE FROM session_names WHERE host = ? AND provider = ? AND session_id = ?').run(ref.host, ref.provider, ref.sessionId);
    else this.#db.prepare(`INSERT INTO session_names (host, provider, session_id, title, created_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (host, provider, session_id) DO UPDATE SET title = excluded.title, created_at = excluded.created_at`).run(ref.host, ref.provider, ref.sessionId, title, at);
  }
}
