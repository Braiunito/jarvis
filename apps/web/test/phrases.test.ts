/** Partir en frases lo que se oye: ni una sílaba perdida, y nada de esperar a que se acabe de hablar. */
import { describe, expect, it } from 'vitest';
import { Phrases } from '../src/ui/dictation/phrases.js';

const RATE = 16_000;
const BLOCK = RATE / 50;

/** `seconds` de algo que suena a `level` (0, silencio con el ruido de un cuarto). */
function feed(phrases: Phrases, seconds: number, level: number, mark = level): void {
  for (let block = 0; block < Math.round(seconds * 50); block += 1) {
    // El valor de cada muestra dice de qué tramo venía: así se ve qué acabó en cada frase.
    phrases.add(Float32Array.from({ length: BLOCK }, (_, index) => (index % 2 ? mark : -mark)));
  }
}
const listen = () => { const out: Float32Array[] = []; return { out, phrases: new Phrases(RATE, (samples) => out.push(samples)) }; };
const seconds = (samples: Float32Array | undefined): number => (samples?.length ?? 0) / RATE;
const heardAt = (samples: Float32Array, level: number): number => samples.filter((value) => Math.abs(Math.abs(value) - level) < 1e-6).length / RATE;
const ROOM = 0.0015;

describe('partir por las pausas', () => {
  it('una pausa cierra la frase sin esperar a que se pare de dictar, y lo de antes y después entra', () => {
    const { out, phrases } = listen();
    feed(phrases, 2, ROOM);
    feed(phrases, 1.5, 0.1);
    feed(phrases, 0.6, ROOM);
    expect(out).toHaveLength(0);
    feed(phrases, 0.2, ROOM);
    expect(out).toHaveLength(1);
    expect(heardAt(out[0]!, 0.1)).toBeCloseTo(1.5, 1);
    // Ni los dos segundos de espera ni toda la pausa: un poco de cada lado.
    expect(seconds(out[0])).toBeGreaterThan(1.9);
    expect(seconds(out[0])).toBeLessThan(2.3);
  });

  it('cada frase sale una vez y en orden, y parar entrega lo que quede', () => {
    const { out, phrases } = listen();
    for (const level of [0.1, 0.2]) { feed(phrases, 1, level); feed(phrases, 1, ROOM); }
    feed(phrases, 0.5, 0.3);
    phrases.end();
    expect(out).toHaveLength(3);
    [0.1, 0.2, 0.3].forEach((level, index) => {
      for (const [other, samples] of out.entries()) expect(heardAt(samples, level) > 0).toBe(other === index);
    });
    expect(heardAt(out[2]!, 0.3)).toBeCloseTo(0.5, 1);
  });

  it('quien no hace pausas se corta en lo más callado y no se pierde nada', () => {
    const { out, phrases } = listen();
    feed(phrases, 22, 0.1);
    feed(phrases, 0.1, 0.02);
    feed(phrases, 8, 0.2);
    phrases.end();
    expect(out).toHaveLength(2);
    expect(heardAt(out[0]!, 0.1)).toBeCloseTo(22, 1);
    expect(heardAt(out[0]!, 0.2)).toBe(0);
    expect(heardAt(out[1]!, 0.2)).toBeCloseTo(8, 1);
  });

  it('un golpe no es una frase, y el silencio no se manda', () => {
    const { out, phrases } = listen();
    feed(phrases, 1, 0.1);
    feed(phrases, 1, ROOM);
    feed(phrases, 0.06, 0.4);
    feed(phrases, 20, ROOM);
    phrases.end();
    expect(out).toHaveLength(1);
    expect(phrases.silence).toBeGreaterThan(19.9);
  });

  it('si parece que nadie ha hablado, se manda por si acaso; con el micrófono apagado, no', () => {
    const quiet = listen();
    feed(quiet.phrases, 3, 0.002);
    quiet.phrases.end();
    expect(quiet.out).toHaveLength(1);
    expect(seconds(quiet.out[0])).toBeCloseTo(3, 1);

    const dead = listen();
    feed(dead.phrases, 3, 0);
    dead.phrases.end();
    expect(dead.out).toHaveLength(0);
  });

  it('el ruido fijo de un ventilador deja de contar como voz', () => {
    const { out, phrases } = listen();
    feed(phrases, 15, 0.01);
    const before = out.length;
    feed(phrases, 1, 0.1);
    feed(phrases, 1, 0.01);
    expect(out.length).toBe(before + 1);
    expect(heardAt(out.at(-1)!, 0.1)).toBeCloseTo(1, 1);
  });
});
