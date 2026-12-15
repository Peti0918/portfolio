// A beküldött felvétel ellenőrzése: ezt futtatja a szerver (Worker) a `run/submit`-nál.
// Itt nincs hálózat és adatbázis, csak tiszta logika, ezért böngészőben és Node-ban is kipróbálható.
//
// Három réteg, a legolcsóbbtól a legdrágábbig:
//   1. Szerkezet: olvasható-e a felvétel, jó-e a kezdőállapot, sorban vannak-e a szeletek.
//   2. Határok MINDEN szeletre, szimuláció nélkül: lehetséges-e fizikailag az egyik
//      ellenőrzőpontból a következőbe jutni (sebességek, esés, szint és magasság összhangja).
//   3. Szúrópróba: a kiválasztott szeleteket a játék saját kódjával újraszámoljuk, és bitre
//      egyeznie kell. A választás a TELJES beküldés megérkezése UTÁN, kriptográfiai véletlennel
//      történik, így a csaló nem tudhatja előre, melyik szeletet nézzük meg.
//      A szerver jelenleg `full: true`-val hívja: MINDEN szeletet újraszámol, mert ez is olcsó.

import { BALL_RADIUS, BOUNCE_HEIGHT, LEVEL_SPACING, PLATFORM_HEIGHT, ROT_MAX_SPEED } from './config';
import { DRAG_QUANTUM, GRAVITY, Game, LevelSource, TICK, platformTop } from './game';
import { SEGMENT_TICKS, decodeRecording, verifySegment, type Recording } from './replay';

// Állapot indexei (Game.snapshot sorrendje)
const TICKS = 0, ROT_VEL = 2, BALL_Y = 4, BALL_VX = 5, BALL_VY = 6, LEVEL = 7, ALIVE = 8;

// A határok bőkezűek (a valódi játékban mért legnagyobb értékek többszörösei), hogy becsületes
// játékost soha ne utasítsunk el miattuk. A finom csalást úgyis a szimuláció kapja el.
const MAX_VY = 80; // mért legnagyobb: ~27
const MAX_VX = 40; // mért legnagyobb: ~14
const MAX_DRAG_Q = 1 / DRAG_QUANTUM; // 1 radián / lépés (mért legnagyobb: ~0,025)
const RANDOM_CHECKS = 20; // ennyi véletlen szelet
const TARGETED_CHECKS = 5; // + ennyi "legtöbb szintet hozó" szelet (+ mindig az utolsó)

export interface Verdict {
  ok: boolean;
  score: number;
  /** Miért utasítottuk el (ember által olvasható), ha ok = false */
  reason?: string;
  /** Lépésenkénti napló: mit néztünk meg és mi lett az eredménye (a próbaoldal ezt mutatja) */
  log: string[];
  checked: number[]; // az újraszámolt szeletek sorszámai
  segments: number;
  ticks: number | null; // a futás hossza lépésekben (ha olvasható volt)
  ms: number;
}

/** Véletlen egész 0..n-1 között. A szerveren kriptográfiai véletlen (a kliens nem jósolhatja meg). */
export type RandomInt = (n: number) => number;

export const cryptoRandomInt: RandomInt = (n) => {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0] % n;
};

export interface VerifyOptions {
  /** A szerver által kiadott seed (a tokenből): a felvételnek ezzel kell játszódnia */
  expectedSeed?: number;
  /** Véletlenforrás a szúrópróbához (alapból kriptográfiai) */
  random?: RandomInt;
  /** Minden szeletet újraszámol (a top 10-nél; alapból szúrópróba, ami minden beküldésnél belefér a CPU-keretbe) */
  full?: boolean;
}

export function verifyBytes(
  bytes: Uint8Array,
  { expectedSeed, random = cryptoRandomInt, full = false }: VerifyOptions = {},
): Verdict {
  const t0 = performance.now();
  const log: string[] = [];
  let ticks: number | null = null;
  const reject = (reason: string, checked: number[] = [], segments = 0): Verdict => {
    log.push(`✗ ELUTASÍTVA: ${reason}`);
    return { ok: false, score: 0, reason, log, checked, segments, ticks, ms: performance.now() - t0 };
  };

  // ---------- 1. Szerkezet ----------
  let rec: Recording;
  try {
    rec = decodeRecording(bytes);
  } catch (e) {
    return reject(`a felvétel nem olvasható (${(e as Error).message})`);
  }
  const n = rec.segments.length;
  ticks = rec.end?.[0] ?? null;
  log.push(`✓ olvasható: seed ${rec.seed}, ${n} szelet, ${bytes.length} bájt`);
  if (expectedSeed !== undefined && rec.seed !== expectedSeed >>> 0) {
    return reject('a felvétel nem azzal a toronnyal (seeddel) játszódik, amit a szerver kiadott', [], n);
  }
  if (n === 0 || rec.end === null) return reject('üres vagy lezáratlan felvétel', [], n);

  const states = [...rec.segments.map((s) => s.start), rec.end];
  for (const [i, s] of states.entries()) {
    if (!s.every(Number.isFinite)) return reject(`${i}. állapot: nem véges szám (NaN/∞)`, [], n);
  }
  if (rec.end[ALIVE] !== 0) return reject('a futás nem halállal ért véget', [], n);

  const fresh = new Game(rec.seed).snapshot();
  if (!fresh.every((v, i) => Object.is(v, rec.segments[0].start[i]))) {
    return reject('a kezdőállapot nem egy új játék kezdőállapota', [], n);
  }
  for (let k = 0; k < n; k++) {
    if (rec.segments[k].start[TICKS] !== k * SEGMENT_TICKS) return reject(`${k}. szelet: rossz lépésszám`, [], n);
    if (rec.segments[k].start[ALIVE] !== 1) return reject(`${k}. szelet: halott állapotból indul`, [], n);
  }
  const lastStart = (n - 1) * SEGMENT_TICKS;
  if (!(rec.end[TICKS] > lastStart && rec.end[TICKS] <= lastStart + SEGMENT_TICKS)) {
    return reject('a végállapot lépésszáma nem az utolsó szeletbe esik', [], n);
  }
  log.push(`✓ szerkezet: a kezdőállapot friss játék, a szeletek sorban vannak, a futás halállal ért véget`);

  // ---------- 2. Határok minden szeletre (szimuláció nélkül) ----------
  for (const [i, s] of states.entries()) {
    const level = s[LEVEL];
    const y = s[BALL_Y];
    if (!Number.isInteger(level) || level < 0) return reject(`${i}. állapot: lehetetlen szint (${level})`, [], n);
    // A szint és a magasság összhangja (a játék szabálya: a labda közepe a szint alja és a felső szint alja között)
    const below = platformTop(level) - PLATFORM_HEIGHT;
    const above = level === 0 ? platformTop(0) + BALL_RADIUS + BOUNCE_HEIGHT + 50 : platformTop(level - 1) - PLATFORM_HEIGHT;
    if (y < below || y >= above) return reject(`${i}. állapot: a labda magassága nem illik a ${level}. szinthez`, [], n);
    if (Math.abs(s[BALL_VY]) > MAX_VY || Math.abs(s[BALL_VX]) > MAX_VX) {
      return reject(`${i}. állapot: lehetetlenül gyors labda`, [], n);
    }
    if (Math.abs(s[ROT_VEL]) > ROT_MAX_SPEED + 1e-9) return reject(`${i}. állapot: túl gyors forgás`, [], n);
  }
  for (let k = 0; k < n; k++) {
    const a = states[k];
    const b = states[k + 1];
    const t = (b[TICKS] - a[TICKS]) * TICK;
    // Egy szelet alatt a labda legfeljebb ennyit mozdulhat függőlegesen: a kezdősebessége (+ tartalék
    // a pattanásokra) és a gravitáció együtt. Ez lazább, mint a valóság, de az ugrást kiszűri.
    const maxMove = (Math.abs(a[BALL_VY]) + 15) * t + 0.5 * GRAVITY * t * t + LEVEL_SPACING;
    if (Math.abs(b[BALL_Y] - a[BALL_Y]) > maxMove) {
      return reject(`${k}. szelet: a labda ${(Math.abs(b[BALL_Y] - a[BALL_Y]) / LEVEL_SPACING).toFixed(1)} szintnyit ugrott ${t.toFixed(1)} s alatt`, [], n);
    }
    if (Math.abs(b[BALL_VY] - a[BALL_VY]) > GRAVITY * t + 30) return reject(`${k}. szelet: lehetetlen sebességváltozás`, [], n);
    const ev = rec.segments[k].events;
    for (let i = 2; i < ev.length; i += 3) {
      if (Math.abs(ev[i]) > MAX_DRAG_Q) return reject(`${k}. szelet: lehetetlenül gyors húzás`, [], n);
    }
  }
  log.push(`✓ határok: mind a ${n} szelet fizikailag lehetséges (szimuláció nélkül)`);

  // ---------- 3. Szúrópróba ----------
  const chosen = new Set<number>();
  if (full || n <= RANDOM_CHECKS + TARGETED_CHECKS + 1) {
    for (let k = 0; k < n; k++) chosen.add(k);
    log.push(full ? `• teljes ellenőrzés: mind a ${n} szeletet újraszámoljuk` : `• rövid futás: mind a ${n} szeletet újraszámoljuk`);
  } else {
    // célzott: ahol a legtöbb szintet zuhant (ott éri meg a legjobban csalni), és az utolsó
    const gains = rec.segments.map((_, k) => ({ k, gain: states[k + 1][LEVEL] - states[k][LEVEL] }));
    gains.sort((x, y) => y.gain - x.gain);
    gains.slice(0, TARGETED_CHECKS).forEach((g) => chosen.add(g.k));
    chosen.add(n - 1);
    const targeted = chosen.size;
    while (chosen.size < targeted + RANDOM_CHECKS) chosen.add(random(n));
    log.push(`• szúrópróba: ${targeted} célzott + ${RANDOM_CHECKS} véletlen szelet a ${n}-ből`);
  }

  const checked = [...chosen].sort((a, b) => a - b);
  const source = new LevelSource(rec.seed);
  for (const k of checked) {
    if (!verifySegment(rec, k, source)) {
      return reject(`a ${k}. szelet újraszámolva nem ugyanaz (a fizika vagy a bemenet meg van hamisítva)`, checked, n);
    }
  }
  log.push(`✓ újraszámolás: ${checked.length} szelet bitre egyezik (${checked.join(', ')})`);

  const score = rec.end[LEVEL];
  const ms = performance.now() - t0;
  log.push(`✓ ELFOGADVA: ${score} pont (${ms.toFixed(1)} ms)`);
  return { ok: true, score, log, checked, segments: n, ticks, ms };
}
