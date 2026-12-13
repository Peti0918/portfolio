// Futás beküldése a szerverre, és a "beküldésre váró futás" megőrzése oldalváltáson át.
//
// Ha valaki kijelentkezve hal meg, a futás (seed-token + felvétel) a böngészőlap sessionStorage-ába kerül.
// Így ha a játékból átmegy a fiókoldalra, és ott regisztrál vagy belép, a futás onnan is beküldhető.
// A sessionStorage csak ebben a lapban él, és a lap bezárásakor törlődik. A token 24 óráig érvényes.

import { fromBase64, toBase64 } from '../game/replay';
import { ApiError, FLAG_TEXT } from './api';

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

interface Pending {
  token: string;
  bytes: Uint8Array;
  score: number;
}

/** Megjegyzi a futást (mindig a legutóbbit: azt, amelyiket a halál utáni ablak is felajánlotta). */
export function savePending(token: string, bytes: Uint8Array, score: number): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify({ token, rec: toBase64(bytes), score }));
  } catch {
    // tele a tárhely vagy le van tiltva: ilyenkor csak a játékon belüli beküldés marad
  }
}

export function peekPending(): Pending | null {
  try {
    const raw = sessionStorage.getItem(KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as { token: string; rec: string; score: number };
    return { token: p.token, bytes: fromBase64(p.rec), score: p.score };
  } catch {
    return null;
  }
}

export function clearPending(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    // nincs mit tenni
  }
}
