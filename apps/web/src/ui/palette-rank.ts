/**
 * Qué se parece más a lo escrito.
 *
 * Todas las palabras tienen que estar, sin tildes ni mayúsculas. Empezar por lo escrito vale más que
 * llevarlo en medio, y el nombre más que lo que lo rodea: «trabajo» es la pantalla Trabajo antes que
 * una sesión donde se habló de trabajo. Nada de letras sueltas en orden: «salud» encontraba cosas
 * que no tenían nada que ver.
 */
export interface Candidate {
  key: string;
  label: string;
  /** Con qué más se le puede encontrar. */
  words: string;
  /** Ya lo encontró quien sabe buscar dentro: se enseña aunque aquí no se vea por qué. */
  matched?: boolean;
}

const plain = (text: string): string => text.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase();
const split = (text: string): string[] => plain(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);

function score(candidate: Candidate, query: string, terms: string[]): number {
  const label = plain(candidate.label);
  const own = split(candidate.label);
  const other = split(candidate.words);
  let total = 0;
  for (const term of terms) {
    const points = own.includes(term) ? 80 : own.some((word) => word.startsWith(term)) ? 60 : other.some((word) => word.startsWith(term)) ? 35
      : label.includes(term) ? 25 : other.some((word) => word.includes(term)) ? 10 : 0;
    if (!points) return candidate.matched ? 5 : 0;
    total += points;
  }
  return total / terms.length + (label === query ? 40 : label.startsWith(query) ? 30 : 0);
}

export function rank<T extends Candidate>(candidates: readonly T[], query: string): T[] {
  const terms = split(query);
  if (!terms.length) return [...candidates];
  const asked = terms.join(' ');
  return candidates.map((candidate) => ({ candidate, points: score(candidate, asked, terms) }))
    .filter((entry) => entry.points > 0)
    // `sort` conserva el orden de los empates, que es del más reciente al más viejo.
    .sort((a, b) => b.points - a.points)
    .map((entry) => entry.candidate);
}
