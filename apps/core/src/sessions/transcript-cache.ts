/**
 * Las últimas conversaciones leídas, en memoria.
 *
 * Leer la de otra máquina es abrir un SSH y copiar un fichero: varios segundos, cada vez. Aquí queda
 * la última lectura para enseñarla al momento mientras se hace otra. Nunca pasa por buena: sale con la
 * hora en que se leyó (`cachedAt`), y sólo se le da a quien la pide sabiendo eso.
 *
 * No se escribe en disco: una conversación vive en su máquina, y al reiniciar esto empieza vacío.
 */
interface Entry<T> { value: T; at: string; size: number }

export class TranscriptCache<T extends { messages: Array<{ text: string }> }> {
  readonly #max: number;
  readonly #now: () => string;
  /** Del que hace más que no se usa al último: un `Map` conserva el orden en que se mete. */
  readonly #entries = new Map<string, Entry<T>>();
  readonly #reading = new Map<string, Promise<T>>();
  #size = 0;

  /** `max` en caracteres de conversación. */
  constructor({ max = 24_000_000, now }: { max?: number; now: () => string }) {
    this.#max = max;
    this.#now = now;
  }

  get(key: string): { value: T; at: string } | null {
    const entry = this.#entries.get(key);
    if (!entry) return null;
    this.#entries.delete(key);
    this.#entries.set(key, entry);
    return { value: entry.value, at: entry.at };
  }

  /** Lee de verdad y guarda. Si alguien ya la está leyendo —otra pantalla—, se espera a esa. */
  read(key: string, load: () => Promise<T>): Promise<T> {
    const current = this.#reading.get(key);
    if (current) return current;
    const reading = load().then((value) => { this.#store(key, value); return value; })
      .finally(() => { this.#reading.delete(key); });
    this.#reading.set(key, reading);
    return reading;
  }

  forget(key: string): void {
    this.#size -= this.#entries.get(key)?.size ?? 0;
    this.#entries.delete(key);
  }

  #store(key: string, value: T): void {
    this.forget(key);
    const size = value.messages.reduce((total, message) => total + message.text.length, 200);
    // Una sola que ocupe media memoria echaría a todas las demás.
    if (size > this.#max / 4) return;
    this.#entries.set(key, { value, at: this.#now(), size });
    this.#size += size;
    for (const [oldest] of this.#entries) {
      if (this.#size <= this.#max) break;
      this.forget(oldest);
    }
  }
}
