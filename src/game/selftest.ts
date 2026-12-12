// Determinizmus-önteszt: ugyanaz a forgatókönyv Node-ban és bármelyik böngészőben.
// Ha a kapott ujjlenyomat (SHA-256) mindenhol ugyanaz, a fizika bitre egyformán számol.
// Csak a fejlesztői próbaoldal (/teszt/fizika/determinizmus) és a tesztek használják, élesbe nem kerül.

import { Game, LevelSource } from './game';
import { norm } from './levels';
import { Recorder, encodeRecording, verifySegment, type Recording } from './replay';
import { createRng } from './rng';

/**
 * Egy "okos" teszt-játékos: a lyukat a labda alá forgatja, néha húzással, néha téved.
 * Változó képkockákkal fut (60, 144, 30 Hz, akadozás), mint egy valódi böngészőben.
 */
export function botRun(seed: number, seconds: number, beforeFrame?: (g: Game, t: number) => void): Recording {
  const g = new Game(seed);
  const recorder = new Recorder(g.seed);
  g.recorder = recorder;
  const r = createRng(seed * 7 + 1);
  const frames = [1 / 60, 1 / 144, 1 / 30, 0.0071, 0.05, 1 / 90];
  const sloppy = 0.02 + (seed % 5) * 0.03;
  let t = 0;
  let i = 0;
  while (t < seconds && g.status === 'playing') {
    const gap = g.levels[g.level].gap;
    let diff = norm(gap.start + gap.length / 2 - g.ballLocalAngle());
    if (diff > Math.PI) diff -= 2 * Math.PI;
    const dir = Math.abs(diff) < 0.1 ? 0 : diff > 0 ? -1 : 1;
    if (r() < sloppy) g.setInput(r() < 0.5 ? -1 : 1);
    else if (Math.floor(t * 2) % 3 === 0) {
      g.setInput(0);
      g.rotateBy(dir * 0.02 + (r() - 0.5) * 0.01);
    } else g.setInput(dir);
    beforeFrame?.(g, t); // (a csalólabor ezen keresztül "nyúl bele" a játékba, mint egy csaló a DevToolsban)
    const dt = frames[i++ % frames.length];
    t += dt;
    g.update(dt);
  }
  if (!recorder.recording.end) recorder.recording.end = g.snapshot();
  return recorder.recording;
}

export interface SelfTestResult {
  hash: string; // a felvételek bájtjainak SHA-256 ujjlenyomata
  runs: number;
  segments: number;
  maxLevel: number;
  mismatches: number; // ennyi szelet nem egyezett az újraszámoláskor (0 kell)
  bytes: number;
  recordMs: number; // a játékok lefuttatása és felvétele
  verifyUsPerSegment: number; // egy szelet ellenőrzésének ideje (µs)
}

export async function runSelfTest(runs = 40, seconds = 120): Promise<SelfTestResult> {
  const t0 = performance.now();
  const recs = Array.from({ length: runs }, (_, i) => botRun(i + 1, seconds));
  const recordMs = performance.now() - t0;

  let segments = 0;
  let mismatches = 0;
  let maxLevel = 0;
  const t1 = performance.now();
  for (const rec of recs) {
    const source = new LevelSource(rec.seed);
    for (let k = 0; k < rec.segments.length; k++) if (!verifySegment(rec, k, source)) mismatches++;
    segments += rec.segments.length;
    maxLevel = Math.max(maxLevel, rec.end![7]);
  }
  const verifyUsPerSegment = ((performance.now() - t1) / segments) * 1000;

  const parts = recs.map(encodeRecording);
  const bytes = parts.reduce((n, p) => n + p.length, 0);
  const all = new Uint8Array(bytes);
  let off = 0;
  for (const p of parts) {
    all.set(p, off);
    off += p.length;
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', all));
  const hash = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  return { hash, runs, segments, maxLevel, mismatches, bytes, recordMs, verifyUsPerSegment };
}
