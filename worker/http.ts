// Közös HTTP-segédek: JSON válasz és kérés, CSRF-védelem (Origin), munkamenet-süti.

import { fromBase64Url, randomToken, sha256 } from './crypto';

export function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      // Az API válasza soha nem oldal: ha valaki mégis megnyitja, semmit ne töltsön be és ne legyen beágyazható
      'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      ...headers,
    },
  });
}

/** Hibás kérés: a hívó ezt dobja, az útválasztó alakítja válasszá. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    /** további mezők a válaszba (pl. captchaRequired, retryAfter) */
    readonly extra: Record<string, unknown> = {},
  ) {
    super(code);
  }
}

/**
 * JSON törzs beolvasása. Csak `application/json` jöhet: egy idegen oldal sima <form>-mal ilyet nem tud
 * küldeni, a fetch() pedig ehhez előzetes CORS-kérést (preflight) kérne, amit nem engedünk. Ez a második
 * védvonal a CSRF ellen az Origin-ellenőrzés mellett.
 */
export async function readJson(request: Request, maxBytes = 8192): Promise<Record<string, unknown>> {
  if (!(request.headers.get('Content-Type') ?? '').startsWith('application/json')) throw new HttpError(415, 'json_required');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large');
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'bad_json');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'bad_json');
  return body as Record<string, unknown>;
}

/**
 * CSRF ellen: a böngésző minden POST kéréshez elküldi az Origin fejlécet, és azt a weboldal nem tudja
 * meghamisítani. Ha van Origin, és nem a saját oldalunk, elutasítjuk. Ha nincs (curl, szkript), az nem
 * egy áldozat böngészője, tehát nem CSRF (a süti úgysem kerül bele, csak ha a támadó maga adja meg).
 */
export function originAllowed(request: Request, env: Env): boolean {
  const origin = request.headers.get('Origin');
  if (origin === null) return true;
  if (origin === new URL(request.url).origin) return true;
  // Fejlesztés közben az Astro (localhost:4321) proxyn át hívja a Workert (localhost:8787)
  return env.API_DEV === '1' && /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin);
}

// --- munkamenet --------------------------------------------------------------------------------

export const SESSION_COOKIE = '__Host-session';
export const SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30 nap

/**
 * __Host- előtag: a böngésző csak akkor fogadja el, ha Secure, Path=/ és nincs Domain. Így aldomainről
 * sem lehet felülírni. HttpOnly: JavaScript nem olvashatja (XSS esetén sem lopható el).
 * SameSite=Lax: idegen oldalról indított POST kéréshez nem küldi el a böngésző.
 */
export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${SESSION_TTL / 1000}`;
}
export const CLEAR_COOKIE = `${SESSION_COOKIE}=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0`;

/** Új munkamenet: a sütibe a nyers token kerül, az adatbázisba csak a hashe. */
export async function createSession(env: Env, userId: number): Promise<string> {
  const token = randomToken();
  const now = Date.now();
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256(token), userId, now, now + SESSION_TTL)
    .run();
  return sessionCookie(token);
}

export interface Session {
  userId: number;
  tokenHash: Uint8Array;
}

export async function getSession(request: Request, env: Env): Promise<Session | null> {
  const token = readCookie(request, SESSION_COOKIE);
  if (!token || token.length !== 43 || !fromBase64Url(token)) return null;
  const tokenHash = await sha256(token);
  const row = await env.DB.prepare('SELECT user_id, expires_at FROM sessions WHERE token_hash = ?')
    .bind(tokenHash)
    .first<{ user_id: number; expires_at: number }>();
  if (!row) return null;
  if (row.expires_at <= Date.now()) {
    await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(tokenHash).run();
    return null;
  }
  return { userId: row.user_id, tokenHash };
}

function readCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get('Cookie') ?? '').split(';')) {
    const eq = part.indexOf('=');
    if (eq > 0 && part.slice(0, eq).trim() === name) return part.slice(eq + 1).trim();
  }
  return null;
}
