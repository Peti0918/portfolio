// Determinisztikus véletlenszám-generátor (mulberry32).
// Ugyanabból a seedből mindig ugyanaz a számsor jön ki, így ugyanaz a torony.
// Erre épül a ranglista ellenőrzése: a szerver ugyanabból a seedből ugyanazt a tornyot kapja.

export type Rng = () => number; // 0 <= x < 1

export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
