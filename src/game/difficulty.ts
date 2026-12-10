// A nehézségi görbe és a belőle számolt pályaparaméterek.
//
// 15 szint = 1 fokozat, 6 fokozat = 1 ciklus.
// Minden ciklus első fokozata "pihenő" (olyan könnyű, mint a legelső 15 szint),
// utána a nehézség az előző ciklus csúcsa fölé ugrik:
//
//   fokozat:   1 2 3 4 5 6 | 7 8 9 10 11 12 | 13 14 ...
//   nehézség:  0 1 2 3 4 5 | 0 6 7  8  9 10 |  0 11 ...

export const LEVELS_PER_TIER = 15;
export const TIERS_PER_CYCLE = 6;

const DEG = Math.PI / 180;

/** A szint nehézsége (0 = legkönnyebb). A 0. szint a gyakorlópálya. */
export function difficultyAt(level: number): number {
  if (level <= 0) return 0;
  const tier = Math.floor((level - 1) / LEVELS_PER_TIER); // az 1-15. szint a 0. fokozat
  const cycle = Math.floor(tier / TIERS_PER_CYCLE);
  const phase = tier % TIERS_PER_CYCLE;
  if (phase === 0) return 0; // pihenő
  return cycle * (TIERS_PER_CYCLE - 1) + phase;
}

export interface LevelParams {
  gap: number; // a lyuk szélessége (radián)
  bouncePeriod: number; // két pattanás között eltelt idő (másodperc)
  dangerCount: number; // piros zónák száma
  danger: number; // egy piros zóna szélessége (radián)
}

/** A nehézségből kiszámolt paraméterek. Ezeket a számokat játék közben hangoljuk. */
export function paramsFor(difficulty: number): LevelParams {
  const d = difficulty;
  return {
    gap: Math.max(32, 80 - 6 * d) * DEG,
    bouncePeriod: Math.max(0.45, 0.8 - 0.035 * d),
    dangerCount: d === 0 ? 0 : Math.min(4, Math.ceil(d / 2)),
    danger: Math.min(40, 22 + 2 * d) * DEG,
  };
}
