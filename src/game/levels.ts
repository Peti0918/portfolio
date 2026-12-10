// A szintek (torony emeletei) generálása.
// Szögek: radiánban, 0..2π, a torony saját koordinátarendszerében.

import { reachableAngle } from './config';
import { difficultyAt, paramsFor } from './difficulty';
import type { Rng } from './rng';

export const TAU = Math.PI * 2;

export interface Arc {
  start: number; // kezdőszög (0..2π)
  length: number; // ívhossz (radián)
}

export interface LevelData {
  index: number;
  difficulty: number;
  bouncePeriod: number;
  gap: Arc; // a lyuk
  dangers: Arc[]; // piros zónák (érintésre azonnali halál)
}

/** Szög normalizálása 0..2π közé. */
export function norm(a: number): number {
  return ((a % TAU) + TAU) % TAU;
}

/** Benne van-e az `a` szög az íven (a margó tágítja, negatív margó szűkíti az ívet). */
export function arcContains(arc: Arc, a: number, margin = 0): boolean {
  const len = arc.length + 2 * margin;
  if (len <= 0) return false;
  return norm(a - (arc.start - margin)) <= len;
}

/** Átfedi-e egymást a két ív (margóval). */
export function arcsOverlap(a: Arc, b: Arc, margin = 0): boolean {
  return arcContains(a, b.start, margin) || arcContains(b, a.start, margin);
}

const SAFE_MARGIN = 12 * (Math.PI / 180); // a piros zónák legalább ennyire legyenek a lyukaktól

/**
 * Egy szint legenerálása. Két igazságossági szabály:
 * 1. A lyuk nem lehet messzebb attól a ponttól, ahová a labda leesik (a felső
 *    szint lyuka alá), mint amennyit egy pattanás alatt el lehet forgatni.
 * 2. A piros zóna nem kerülhet a felső szint lyuka alá, mert oda esik le
 *    a labda, és azt nem lehetne elkerülni.
 */
export function generateLevel(index: number, above: LevelData | null, rng: Rng): LevelData {
  const difficulty = difficultyAt(index);
  const p = paramsFor(difficulty);

  let gapCenter: number;
  if (above === null) {
    gapCenter = rng() * TAU;
  } else {
    const landing = above.gap.start + above.gap.length / 2;
    const reach = reachableAngle(p.bouncePeriod);
    gapCenter = landing + (rng() * 2 - 1) * reach; // bármelyik irányba, elérhető távolságon belül
  }
  const gap: Arc = { start: norm(gapCenter - p.gap / 2), length: p.gap };

  const dangers: Arc[] = [];
  for (let i = 0; i < p.dangerCount; i++) {
    for (let attempt = 0; attempt < 30; attempt++) {
      const d: Arc = { start: rng() * TAU, length: p.danger };
      const blocked =
        arcsOverlap(d, gap, SAFE_MARGIN) ||
        (above !== null && arcsOverlap(d, above.gap, SAFE_MARGIN)) ||
        dangers.some((o) => arcsOverlap(d, o, SAFE_MARGIN / 2));
      if (!blocked) {
        dangers.push(d);
        break;
      }
    }
  }

  return { index, difficulty, bouncePeriod: p.bouncePeriod, gap, dangers };
}
