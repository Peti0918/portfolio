// Turnstile: a Cloudflare CAPTCHA-mentes botvédelme. A böngészőben egy widget kiad egy tokent
// (5 percig érvényes, egyszer használható), a szerver pedig a siteverify API-val ellenőrzi.
// A widget önmagában nem véd: a tokent mindig a szerveren kell ellenőrizni.
//
// Fejlesztéshez a Cloudflare tesztkulcsokat ad: a `1x0000000000000000000000000000000AA` titkos kulcs
// mindig elfogadja az `XXXX.DUMMY.TOKEN.XXXX` tokent (a .dev.vars-ban ez van).

import { HttpError } from './http';

const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
const HOSTNAME = 'horvathpeter.dev';

interface SiteverifyResult {
  success: boolean;
  hostname?: string;
  action?: string;
  'error-codes'?: string[];
}

/**
 * Ellenőrzi a tokent; ha hiányzik vagy hibás, HttpError-t dob.
 * action: a widgeten beállított művelet (pl. "register"), hogy egy belépéshez kapott token ne legyen
 * felhasználható regisztrációhoz.
 */
export async function requireTurnstile(env: Env, token: unknown, ip: string, action: string): Promise<void> {
  if (typeof token !== 'string' || token.length === 0) throw new HttpError(400, 'captcha_required');
  if (token.length > 2048) throw new HttpError(400, 'captcha_failed');

  let result: SiteverifyResult;
  try {
    const res = await fetch(SITEVERIFY, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secret: env.TURNSTILE_SECRET, response: token, remoteip: ip, idempotency_key: crypto.randomUUID() }),
      signal: AbortSignal.timeout(5000),
    });
    result = await res.json();
  } catch (e) {
    // Ha a Turnstile nem érhető el, inkább nem engedünk át senkit (fail closed): a védelem a lényeg
    console.error('Turnstile nem érhető el', e);
    throw new HttpError(503, 'captcha_unavailable');
  }

  if (!result.success) throw new HttpError(400, 'captcha_failed');
  // A tesztkulcsok "example.com"-ot adnak vissza és nincs action, ezért ezt csak élesben nézzük
  if (env.API_DEV !== '1' && (result.hostname !== HOSTNAME || result.action !== action)) {
    throw new HttpError(400, 'captcha_failed');
  }
}
