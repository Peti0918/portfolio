// Felvétel és visszajátszás: ebből tudja majd a szerver ellenőrizni egy futás pontszámát.
//
// A felvétel szeletekből áll. Minden szelet SEGMENT_TICKS lépés, és két dolgot tartalmaz:
//   - a játék teljes állapotát a szelet elején (ellenőrzőpont, Game.snapshot)
//   - a szelet bemeneteit, futáshossz-kódolva (csak ott, ahol a bemenet megváltozik)
//
//   állapot₀ ──[bemenet 0–2 s]──► állapot₁ ──[2–4 s]──► állapot₂ ─ … ─► vége
//
// Így bármelyik szelet önállóan ellenőrizhető: az állapotₖ-ból a szelet bemeneteivel
// pontosan az állapotₖ₊₁-nek kell kijönnie. A szerver ezért szúrópróbát vehet.

import { Game, LevelSource, type StepRecorder } from './game';

export const SEGMENT_TICKS = 480; // 2 másodperc (240 lépés/s)
const FORMAT_VERSION = 1;

export interface Segment {
  start: Float64Array; // ellenőrzőpont: az állapot a szelet első lépése előtt
  /** Bemenetváltások laposan: [lépés a szeleten belül, irány, húzás], [..], ... (az első mindig a 0. lépésnél) */
  events: number[];
}

export interface Recording {
  seed: number;
  segments: Segment[];
  end: Float64Array | null; // a végállapot (a halál pillanatában); null, amíg tart a játék
}

/** Rögzíti az élő játékot. A Game minden lépés előtt szól neki (game.recorder = new Recorder(seed)). */
export class Recorder implements StepRecorder {
  readonly recording: Recording;
  private current: Segment | null = null;
  private lastDir = 0;
  private lastQ = 0;

  constructor(seed: number) {
    this.recording = { seed: seed >>> 0, segments: [], end: null };
  }

  beforeStep(game: Game, dir: number, dragQ: number) {
    const rel = game.ticks % SEGMENT_TICKS;
    if (rel === 0 || this.current === null) {
      // új szelet: ellenőrzőpont, és a bemenet "nulláról" indul (a szelet így önmagában is érthető)
      this.current = { start: game.snapshot(), events: [0, dir, dragQ] };
      this.recording.segments.push(this.current);
    } else if (dir !== this.lastDir || dragQ !== this.lastQ) {
      this.current.events.push(rel, dir, dragQ);
    }
    this.lastDir = dir;
    this.lastQ = dragQ;
  }

  finish(game: Game) {
    this.recording.end = game.snapshot();
  }
}

/**
 * Lejátszik egy szeletet a saját ellenőrzőpontjából, és visszaadja a végén kapott állapotot.
 * source: ugyanannak a seednek a szintjei; ha több szeletet ellenőrzünk, adjuk át ugyanazt (gyorsabb).
 */
export function playSegment(
  seed: number,
  segment: Segment,
  source = new LevelSource(seed),
  untilTick = Infinity, // a játék eddig a lépésig tartott (ha a szelet közepén ért véget)
): Float64Array {
  const game = Game.fromSnapshot(seed, segment.start, source);
  const ev = segment.events;
  let e = 0;
  let dir = 0;
  let q = 0;
  for (let rel = 0; rel < SEGMENT_TICKS && game.status === 'playing' && game.ticks < untilTick; rel++) {
    while (e < ev.length && ev[e] === rel) {
      dir = ev[e + 1];
      q = ev[e + 2];
      e += 3;
    }
    game.step(dir, q);
  }
  return game.snapshot();
}

/** Igaz, ha a k. szelet újraszámolva pontosan a következő ellenőrzőpontot (vagy a végállapotot) adja. */
export function verifySegment(rec: Recording, k: number, source = new LevelSource(rec.seed)): boolean {
  const expected = k + 1 < rec.segments.length ? rec.segments[k + 1].start : rec.end;
  if (expected === null) return false;
  return snapshotsEqual(playSegment(rec.seed, rec.segments[k], source, expected[0]), expected);
}

/** Bitre pontos összehasonlítás (a −0 és a +0, illetve a NaN is számít). */
export function snapshotsEqual(a: Float64Array, b: Float64Array): boolean {
  if (a.length !== b.length) return false;
  const x = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
  const y = new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return false;
  return true;
}

// ---------- Bináris kódolás ----------
// A felvételt bájtokká alakítjuk, hogy kicsi legyen (ezt küldi majd a kliens a szervernek).
//   fejléc:  verzió (1 B), seed (4 B), szeletek száma (varint), van-e vége (1 B)
//   szelet:  állapot (9 × 8 B), bemenetváltások száma (varint),
//            váltásonként: lépés-különbség (varint), irány (1 B), húzás (zigzag varint)
//   vége:    állapot (9 × 8 B), ha van
// varint: kis számok 1 bájton, nagyobbak többön (7 bit / bájt). zigzag: a negatív számokat is kicsiként kódolja.

const SNAPSHOT_LEN = 9;

class Writer {
  private buf = new Uint8Array(1024);
  private view = new DataView(this.buf.buffer);
  length = 0;

  private ensure(n: number) {
    if (this.length + n <= this.buf.length) return;
    const next = new Uint8Array(Math.max(this.buf.length * 2, this.length + n));
    next.set(this.buf);
    this.buf = next;
    this.view = new DataView(next.buffer);
  }
  u8(v: number) {
    this.ensure(1);
    this.buf[this.length++] = v;
  }
  u32(v: number) {
    this.ensure(4);
    this.view.setUint32(this.length, v, true);
    this.length += 4;
  }
  f64(v: number) {
    this.ensure(8);
    this.view.setFloat64(this.length, v, true);
    this.length += 8;
  }
  varint(v: number) {
    if (!Number.isInteger(v) || v < 0) throw new RangeError('varint: nemnegatív egész kell');
    while (v >= 0x80) {
      this.u8((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    this.u8(v);
  }
  zigzag(v: number) {
    this.varint(v >= 0 ? v * 2 : -v * 2 - 1);
  }
  bytes() {
    return this.buf.slice(0, this.length);
  }
}

class Reader {
  private view: DataView;
  private pos = 0;
  constructor(private buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  private need(n: number) {
    if (this.pos + n > this.buf.length) throw new RangeError('A felvétel csonka');
  }
  u8() {
    this.need(1);
    return this.buf[this.pos++];
  }
  u32() {
    this.need(4);
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  f64() {
    this.need(8);
    const v = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return v;
  }
  varint() {
    let v = 0;
    let mul = 1;
    for (let i = 0; i < 8; i++) {
      const b = this.u8();
      v += (b & 0x7f) * mul;
      if (b < 0x80) return v;
      mul *= 0x80;
    }
    throw new RangeError('Túl hosszú varint');
  }
  zigzag() {
    const v = this.varint();
    return v % 2 === 0 ? v / 2 : -(v + 1) / 2;
  }
  get done() {
    return this.pos === this.buf.length;
  }
}

export function encodeRecording(rec: Recording): Uint8Array {
  const w = new Writer();
  const snap = (s: Float64Array) => s.forEach((v) => w.f64(v));
  w.u8(FORMAT_VERSION);
  w.u32(rec.seed);
  w.varint(rec.segments.length);
  w.u8(rec.end ? 1 : 0);
  for (const seg of rec.segments) {
    snap(seg.start);
    const ev = seg.events;
    w.varint(ev.length / 3);
    let prev = 0;
    for (let i = 0; i < ev.length; i += 3) {
      w.varint(ev[i] - prev);
      prev = ev[i];
      w.u8(ev[i + 1] + 1); // −1..1 → 0..2
      w.zigzag(ev[i + 2]);
    }
  }
  if (rec.end) snap(rec.end);
  return w.bytes();
}

/**
 * Bájtokból vissza. A bemenet a csalótól is jöhet, ezért mindent ellenőrzünk:
 * hibás vagy túlméretes adatnál kivételt dob, és nem enged át lehetetlen értéket.
 */
export function decodeRecording(bytes: Uint8Array, maxSegments = 100_000): Recording {
  const r = new Reader(bytes);
  if (r.u8() !== FORMAT_VERSION) throw new RangeError('Ismeretlen felvétel-verzió');
  const seed = r.u32();
  const count = r.varint();
  if (count > maxSegments) throw new RangeError('Túl sok szelet');
  const hasEnd = r.u8();
  if (hasEnd > 1) throw new RangeError('Hibás fejléc');

  const snap = () => {
    const s = new Float64Array(SNAPSHOT_LEN);
    for (let i = 0; i < SNAPSHOT_LEN; i++) s[i] = r.f64();
    return s;
  };
  const segments: Segment[] = [];
  for (let k = 0; k < count; k++) {
    const start = snap();
    const n = r.varint();
    if (n < 1 || n > SEGMENT_TICKS) throw new RangeError('Hibás bemenetszám');
    const events: number[] = [];
    let rel = 0;
    for (let i = 0; i < n; i++) {
      const delta = r.varint();
      rel += delta;
      // az első váltás a 0. lépésnél van, a többi szigorúan utána, és mind a szeleten belül
      if (rel >= SEGMENT_TICKS || (i === 0 ? delta !== 0 : delta === 0)) throw new RangeError('Hibás lépésszám');
      const dir = r.u8() - 1;
      if (dir < -1 || dir > 1) throw new RangeError('Hibás irány');
      events.push(rel, dir, r.zigzag());
    }
    segments.push({ start, events });
  }
  const end = hasEnd ? snap() : null;
  if (!r.done) throw new RangeError('Fölösleges bájtok a felvétel végén');
  return { seed, segments, end };
}

// ---------- Szövegként (base64) ----------
// Fejlesztés közben a játék az utolsó felvételt ide teszi (localStorage), a csalólabor innen olvassa.
export const LAST_RECORDING_KEY = 'fth-last-recording';

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export function fromBase64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}
