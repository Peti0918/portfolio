// Futás beküldése a szerverre, és a "beküldésre váró futás" megőrzése oldalváltáson át.
//
// Ha valaki kijelentkezve hal meg, a legjobb ilyen futása (seed-token + felvétel) a localStorage-ba kerül.
// Így bárhol lép be vagy regisztrál utána (a játékban, a fiókoldalon, akár másik lapon), a futás
// felkerül a ranglistára, ha rekord. A token 24 óráig érvényes, utána a tárolt futást eldobjuk.

import { fromBase64, toBase64 } from '../game/replay';
import { ApiError, errorText, FLAG_TEXT } from './api';

export interface SubmitResult {
  ok: boolean;
  runId: number;
  score: number;
  reason?: string;
  flags: string[];
  newBest: boolean;
  best: { score: number; rank: number } | null;
}

/** Beküldi a felvételt. Hiba esetén ApiError-t dob (pl. not_logged_in, already_submitted, expired_token). */
export async function submitRecording(token: string, bytes: Uint8Array): Promise<SubmitResult> {
  const res = await fetch('/api/run/submit', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-Run-Token': token },
    body: bytes as BodyInit,
    credentials: 'same-origin',
  });
  const data = (await res.json().catch(() => ({}))) as SubmitResult & { error?: string };
  if (!res.ok) throw new ApiError(res.status, data.error ?? 'internal', data as unknown as Record<string, unknown>);
  return data;
}

/** A szerver válasza emberi nyelven (a játékban és a fiókoldalon is ez jelenik meg). */
export function resultText(r: SubmitResult): string {
  if (!r.ok) return `A szerver nem fogadta el a futást: ${r.reason ?? 'ismeretlen ok'}.`;
  const place = r.best ? `${r.best.rank}. hely a ranglistán` : '';
  let text = r.newBest
    ? `Elfogadva, új rekord! ${place} (${r.score} szint).`
    : `Elfogadva. A rekordod továbbra is ${r.best?.score} szint (${place}).`;
  if (r.flags.length) {
    text += ` A futás megjelölést kapott (${r.flags.map((f) => FLAG_TEXT[f] ?? f).join(', ')}), ez a ranglistán is látszik.`;
  }
  return text;
}

type Best = { score: number; rank: number } | null;

/** Csak a rekordot küldjük be: a ranglistán úgyis csak a legjobb futás számít. */
export function isRecord(score: number, best: Best): boolean {
  return score > (best?.score ?? 0);
}

export function notRecordText(best: Best): string {
  return `Nem döntöttél rekordot, ezért nem küldtük be. A rekordod ${best?.score ?? 0} szint${best ? ` (${best.rank}. hely)` : ''}.`;
}

/** Ezeknél a hibáknál a futást már nem lehet beküldeni, felesleges tovább őrizni. */
export function isFinalError(e: unknown): boolean {
  return e instanceof ApiError && ['already_submitted', 'expired_token', 'bad_token', 'bad_size'].includes(e.code);
}

// --- beküldésre váró futás -----------------------------------------------------------------------

const KEY = 'fth:pending-run';
const KEEP_MS = 23 * 3600_000; // a seed-token 24 óráig érvényes: egy kis ráhagyással előbb dobjuk el

interface Pending {
  token: string;
  bytes: Uint8Array;
  score: number;
}

/** Megjegyzi a futást, ha jobb, mint az eddig várakozó (így a legjobb kijelentkezett futás kerül fel). */
export function savePending(token: string, bytes: Uint8Array, score: number): void {
  const old = peekPending();
  if (old && old.score >= score) return;
  try {
    localStorage.setItem(KEY, JSON.stringify({ token, rec: toBase64(bytes), score, exp: Date.now() + KEEP_MS }));
  } catch {
    // tele a tárhely vagy le van tiltva: ilyenkor csak a játékon belüli beküldés marad
  }
}

export function peekPending(): Pending | null {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { token: string; rec: string; score: number; exp: number };
    if (!(p.exp > Date.now())) {
      clearPending(); // lejárt, már úgysem fogadná el a szerver
      return null;
    }
    return { token: p.token, bytes: fromBase64(p.rec), score: p.score };
  } catch {
    return null;
  }
}

export function clearPending(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    // nincs mit tenni
  }
}

/**
 * Belépés vagy regisztráció után: ha vár egy kijelentkezve játszott futás, és rekord, beküldjük.
 * A visszaadott szöveg a játékosnak szól (null: nem volt várakozó futás).
 */
export async function submitPending(best: Best): Promise<{ text: string; ok: boolean } | null> {
  const p = peekPending();
  if (!p) return null;
  const prefix = `A belépés előtti legjobb futásod (${p.score} szint): `;
  if (!isRecord(p.score, best)) {
    clearPending();
    return { text: prefix + notRecordText(best), ok: true };
  }
  try {
    const r = await submitRecording(p.token, p.bytes);
    clearPending();
    return { text: prefix + resultText(r), ok: r.ok };
  } catch (e) {
    if (isFinalError(e)) clearPending();
    return { text: prefix + 'nem sikerült beküldeni. ' + errorText(e), ok: false };
  }
}
