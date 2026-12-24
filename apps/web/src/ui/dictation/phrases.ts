/**
 * Parte lo que se oye en frases, por las pausas, para que el texto vaya saliendo mientras se habla.
 *
 * Sólo decide **dónde cortar**. Ante la duda no tira nada: el modelo contesta vacío a un silencio, y
 * una palabra dicha bajito que no llega no se recupera.
 */
import { DICTATION_MAX_SECONDS } from '@jarvis/contracts/dictation';

/** Lo que hay que callar para que una frase se dé por dicha. */
const PAUSE = 0.7;
/** Lo que se conserva de silencio antes de la primera palabra y después de la última. */
const EDGE = 0.3;
/** Menos voz que esto es un golpe en la mesa. */
const SHORTEST = 0.12;
/** Quien no hace pausas se corta en el punto más callado del último tramo. */
const LONGEST = DICTATION_MAX_SECONDS - 5;
const LOOK_BACK = 5;
/** Por debajo no hay voz que valga, por mucho que el cuarto esté en silencio. */
const FLOOR = 0.003;
/** Y por encima siempre la hay: quien habla sin respirar no puede acabar pasando por ruido de fondo. */
const CEILING = 0.036;
/** Un micrófono apagado da ceros; uno abierto, siempre algo más que esto. */
const DEAD = 0.0004;

export const loudness = (block: Float32Array): number => {
  let sum = 0;
  for (const sample of block) sum += sample * sample;
  return Math.sqrt(sum / (block.length || 1));
};

export class Phrases {
  readonly #rate: number;
  readonly #onPhrase: (samples: Float32Array) => void;
  #blocks: Array<{ samples: Float32Array; level: number }> = [];
  #seconds = 0;
  #voiced = 0;
  #quiet = 0;
  #noise = 0.002;
  #sent = false;
  /** Cuánto hace que no se oye a nadie. */
  silence = 0;

  constructor(rate: number, onPhrase: (samples: Float32Array) => void) {
    this.#rate = rate;
    this.#onPhrase = onPhrase;
  }

  /** Añade un trozo y dice cómo de fuerte ha sonado. */
  add(samples: Float32Array): number {
    const level = loudness(samples);
    const seconds = samples.length / this.#rate;
    const voice = level > Math.min(CEILING, Math.max(FLOOR, this.#noise * 3));
    // El ruido del cuarto se aprende de lo callado: baja enseguida y sube muy poco a poco.
    this.#noise += (level - this.#noise) * (level < this.#noise ? 0.2 : voice ? 0.0005 : 0.02);
    // Hasta que alguien habla sólo cuenta el instante anterior, o se comería la primera sílaba.
    if (voice && !this.#voiced) this.#trim(EDGE);
    this.#blocks.push({ samples, level });
    this.#seconds += seconds;
    if (voice) { this.#voiced += seconds; this.#quiet = 0; this.silence = 0; } else { this.#quiet += seconds; this.silence += seconds; }

    if (!this.#voiced) this.#trim(this.#sent ? EDGE : LONGEST);
    else if (this.#quiet >= PAUSE) this.#cut(this.#back(PAUSE - EDGE), this.#voiced >= SHORTEST, false);
    else if (this.#seconds >= LONGEST) this.#cut(this.#quietest(), true, true);
    return level;
  }

  /** Se ha parado de dictar: sale lo que quede. Si no se ha oído a nadie, sale todo, por si hablaba muy bajito. */
  end(): void {
    const heard = this.#voiced > 0 || (!this.#sent && this.#blocks.some((block) => block.level > DEAD));
    this.#cut(this.#blocks.length, heard, false);
  }

  #trim(keep: number): void {
    while (this.#blocks.length > 1 && this.#seconds > keep) this.#seconds -= this.#blocks.shift()!.samples.length / this.#rate;
  }

  /** Dónde empieza lo último que se ha oído, contando segundos desde el final. */
  #back(seconds: number): number {
    let at = this.#blocks.length;
    for (let sum = 0; at > 0 && sum < seconds; at -= 1) sum += this.#blocks[at - 1]!.samples.length / this.#rate;
    return at;
  }

  #quietest(): number {
    let at = this.#blocks.length;
    let lowest = Infinity;
    for (let index = this.#back(LOOK_BACK); index < this.#blocks.length; index += 1) {
      if (this.#blocks[index]!.level < lowest) { lowest = this.#blocks[index]!.level; at = index + 1; }
    }
    return at;
  }

  #cut(at: number, keep: boolean, speaking: boolean): void {
    const taken = this.#blocks.slice(0, at);
    this.#blocks = this.#blocks.slice(at);
    this.#seconds = this.#blocks.reduce((sum, block) => sum + block.samples.length / this.#rate, 0);
    this.#voiced = speaking ? this.#seconds : 0;
    this.#quiet = 0;
    if (!keep || !taken.length) return;
    this.#sent = true;
    const samples = new Float32Array(taken.reduce((sum, block) => sum + block.samples.length, 0));
    let offset = 0;
    for (const block of taken) { samples.set(block.samples, offset); offset += block.samples.length; }
    this.#onPhrase(samples);
  }
}
