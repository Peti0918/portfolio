// Heurisztikák: olyan csalások ellen, amelyeket a visszajátszás nem foghat meg, mert a futás
// a játék szabályai szerint teljesen érvényes (T4: lassított idő, T6: bot, amely tökéletesen nyomja a gombokat).
//
// Ezek nem bizonyítékok, csak gyanújelek. Ezért a futást NEM utasítjuk el, csak megjelöljük (flags),
// és a statisztikát eltároljuk. Ebből lehet a küszöböket valódi játékok alapján hangolni.
//
// Mit lehet a felvételből látni?
// - Fali idő és játékidő: a token kiadása és a beküldés között legalább annyi valódi időnek el kell telnie,
//   amennyi a játékidő. Ha kevesebb, a játékot felgyorsították (vagy a felvétel nem élő játékból jött).
//   A lassítást (T4) így nem lehet észrevenni: aki lassít, annak egyszerűen több idő telik el.
// - Bemenet: egy ember billentyűlenyomása ritkán rövidebb 30–40 ms-nál, és másodpercenként legfeljebb
//   kb. 10 irányváltásra képes huzamosan. Egy bot akár minden lépésben (4,2 ms) válthat.

import { SEGMENT_TICKS, type Recording } from './replay';
import { TICK } from './game';

export interface RunStats {
  gameSeconds: number;
  wallSeconds: number;
  /** irányváltások (billentyű) másodpercenként, az egész futásra */
  dirChangesPerSecond: number;
  /** a legtöbb irányváltás egy 2 másodperces szeletben */
  maxDirChangesPerSegment: number;
  /** hány irány-lenyomás tartott legfeljebb 2 lépésig (~8 ms) */
  veryShortPresses: number;
  /** a húzásos (egér, ujj) lépések aránya */
  dragShare: number;
}

export const HEURISTIC_LIMITS = {
  /** a fali idő legalább ennyi része a játékidőnek (kis tűrés az óra pontatlansága miatt) */
  minWallRatio: 0.97,
  maxDirChangesPerSecond: 8,
  maxDirChangesPerSegment: 40, // 20/s 2 másodpercig
  veryShortPressTicks: 2,
  maxVeryShortPresses: 10,
} as const;

export function runStats(rec: Recording, wallMs: number): RunStats {
  let ticks = 0;
  let dirChanges = 0;
  let maxSeg = 0;
  let veryShort = 0;
  let dragTicks = 0;

  let prevDir = 0;
  let pressStart = -1; // a jelenlegi (nem 0) irány kezdete, abszolút lépésben

  rec.segments.forEach((seg, k) => {
    const base = k * SEGMENT_TICKS;
    const ev = seg.events;
    let segChanges = 0;
    for (let i = 0; i < ev.length; i += 3) {
      const at = base + ev[i];
      const dir = ev[i + 1];
      const q = ev[i + 2];
      const next = i + 3 < ev.length ? base + ev[i + 3] : base + SEGMENT_TICKS;
      if (q !== 0) dragTicks += next - at;
      if (dir !== prevDir) {
        dirChanges++;
        segChanges++;
        if (prevDir !== 0 && pressStart >= 0 && at - pressStart <= HEURISTIC_LIMITS.veryShortPressTicks) veryShort++;
        pressStart = dir !== 0 ? at : -1;
        prevDir = dir;
      }
    }
    maxSeg = Math.max(maxSeg, segChanges);
  });

  ticks = rec.end ? rec.end[0] : rec.segments.length * SEGMENT_TICKS;
  const gameSeconds = ticks * TICK;
  return {
    gameSeconds: round(gameSeconds),
    wallSeconds: round(wallMs / 1000),
    dirChangesPerSecond: round(gameSeconds > 0 ? dirChanges / gameSeconds : 0),
    maxDirChangesPerSegment: maxSeg,
    veryShortPresses: veryShort,
    dragShare: round(ticks > 0 ? Math.min(1, dragTicks / ticks) : 0),
  };
}

/** A gyanújelek listája (üres, ha semmi gyanús). */
export function runFlags(s: RunStats): string[] {
  const L = HEURISTIC_LIMITS;
  const flags: string[] = [];
  if (s.wallSeconds < s.gameSeconds * L.minWallRatio) flags.push('faster_than_real_time');
  // a 10 másodpercnél rövidebb futásoknál az átlag nem mond sokat
  if (s.gameSeconds >= 10 && s.dirChangesPerSecond > L.maxDirChangesPerSecond) flags.push('inhuman_input_rate');
  if (s.maxDirChangesPerSegment > L.maxDirChangesPerSegment) flags.push('inhuman_input_burst');
  if (s.veryShortPresses > L.maxVeryShortPresses) flags.push('inhuman_short_presses');
  return flags;
}

function round(x: number): number {
  return Math.round(x * 100) / 100;
}
