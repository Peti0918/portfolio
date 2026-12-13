// Fiókrendszer: regisztráció (előbb e-mail-ellenőrzés), belépés, jelszó-visszaállítás, fiókműveletek.
//
// Alapelvek:
// - User enumeration ellen: a válasz és a válaszidő ugyanaz, akár létezik a fiók, akár nem.
//   (A levél a válasz után megy ki, és nem létező fióknál is lefut egy ál-jelszóellenőrzés.)
// - Semmi érzékeny nincs olvashatóan az adatbázisban: cím titkosítva, jelszó Argon2id-vel,
//   kódok és munkamenet-tokenek hashelve.
// - Minden SQL paraméterezett (bind), a felhasználói szöveg soha nem kerül a lekérdezés szövegébe.

import {
  codeHash,
  decryptEmail,
  emailIndex,
  encryptEmail,
  equalBytes,
  normalizeEmail,
  normalizeNickname,
  normalizePassword,
  randomCode,
  randomToken,
  sha256,
  toBase64Url,
} from './crypto';
import { type Mail, reserveEmail, sendMail } from './email';
import { isPwnedPassword } from './hibp';
import { CLEAR_COOKIE, createSession, getSession, HttpError, json, readJson, type Session } from './http';
import { invalidateLeaderboard, rankOf } from './leaderboard';
import { clientIp, rateLimit } from './limits';
import { burnPasswordCheck, hashPassword, needsRehash, verifyPassword } from './password';
import { requireTurnstile } from './turnstile';

const MIN = 60 * 1000;
const CODE_TTL = { register: 10 * MIN, reset: 15 * MIN } as const;
const TICKET_TTL = 30 * MIN; // a helyes kód után ennyi idő van a jelszó és a becenév megadására
const MAX_ATTEMPTS = 5;
const RESEND_AFTER = 1 * MIN; // ugyanarra a címre legfeljebb percenként egy levél
const NICKNAME_COOLDOWN = 24 * 60 * MIN;
// Sikertelen belépések címenként: ennyi után kell Turnstile, ennyi után kell várni (1, 2, 4 … 60 perc)
const CAPTCHA_AFTER = 3;
const LOCK_AFTER = 10;
const MAX_LOCK = 60 * MIN;

type Purpose = keyof typeof CODE_TTL;

// --- segédek -----------------------------------------------------------------------------------

function requireEmail(body: Record<string, unknown>): string {
  const email = normalizeEmail(body.email);
  if (!email) throw new HttpError(400, 'bad_email');
  return email;
}

function requirePassword(value: unknown): string {
  const pw = normalizePassword(value);
  if (!pw) throw new HttpError(400, 'bad_password'); // 10–128 karakter
  return pw;
}

/** Új jelszónál: ne legyen benne ismert kiszivárgott listában (HIBP, k-anonimitással). */
async function requireUnpwned(password: string): Promise<void> {
  if ((await isPwnedPassword(password)) === true) throw new HttpError(400, 'pwned_password');
}

function requireNickname(value: unknown): { display: string; key: string } {
  const nick = normalizeNickname(value);
  if (!nick) throw new HttpError(400, 'bad_nickname');
  return nick;
}

async function requireSession(request: Request, env: Env): Promise<Session> {
  const session = await getSession(request, env);
  if (!session) throw new HttpError(401, 'not_logged_in');
  return session;
}

/** Levél a válasz után: a napi keretből foglal, és ha belefér, elküldi. */
async function queueMail(env: Env, ctx: ExecutionContext, to: string, mail: Mail): Promise<boolean> {
  if (!(await reserveEmail(env))) {
    console.warn('A napi levélkeret elfogyott', mail.kind);
    return false;
  }
  ctx.waitUntil(sendMail(env, to, mail));
  return true;
}

/**
 * Új kód egy címre. Ugyanazt csináljuk, akár van fiók, akár nincs (ugyanazok a lekérdezések), csak a
 * levél tartalma más. Ha percen belül már kértek kódot, nem küldünk újat, de a válasz ugyanaz.
 * Visszaadja a kódot, vagy null-t, ha most nem kell levelet küldeni.
 */
async function issueCode(env: Env, idx: Uint8Array, purpose: Purpose, emailEnc: Uint8Array | null): Promise<string | null> {
  const now = Date.now();
  const prev = await env.DB.prepare('SELECT created_at FROM codes WHERE email_idx = ? AND purpose = ?')
    .bind(idx, purpose)
    .first<{ created_at: number }>();
  if (prev && now - prev.created_at < RESEND_AFTER) return null;

  const code = randomCode();
  await env.DB.prepare(
    `INSERT INTO codes (email_idx, purpose, code_hash, email_enc, attempts, ticket_hash, created_at, expires_at)
     VALUES (?1, ?2, ?3, ?4, 0, NULL, ?5, ?6)
     ON CONFLICT (email_idx, purpose) DO UPDATE SET
       code_hash = excluded.code_hash, email_enc = excluded.email_enc, attempts = 0,
       ticket_hash = NULL, created_at = excluded.created_at, expires_at = excluded.expires_at`,
  )
    .bind(idx, purpose, await codeHash(env.PASSWORD_PEPPER, purpose, code), emailEnc, now, now + CODE_TTL[purpose])
    .run();
  return code;
}

/**
 * Kód ellenőrzése. A próbálkozások számát az összehasonlítás ELŐTT, egy atomi UPDATE-tel növeljük:
 * így párhuzamos kérésekkel sem lehet 5-nél többször próbálkozni.
 */
async function checkCode(env: Env, idx: Uint8Array, purpose: Purpose, code: unknown): Promise<void> {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new HttpError(400, 'invalid_code');
  const row = await env.DB.prepare(
    `UPDATE codes SET attempts = attempts + 1
     WHERE email_idx = ? AND purpose = ? AND ticket_hash IS NULL AND expires_at > ? AND attempts < ?
     RETURNING code_hash, attempts`,
  )
    .bind(idx, purpose, Date.now(), MAX_ATTEMPTS)
    .first<{ code_hash: ArrayBuffer; attempts: number }>();
  if (!row) throw new HttpError(400, 'invalid_code'); // nincs, lejárt, vagy elfogytak a próbálkozások
  const ok = equalBytes(new Uint8Array(row.code_hash), await codeHash(env.PASSWORD_PEPPER, purpose, code));
  if (!ok) {
    if (row.attempts >= MAX_ATTEMPTS) {
      await env.DB.prepare('DELETE FROM codes WHERE email_idx = ? AND purpose = ?').bind(idx, purpose).run();
    }
    throw new HttpError(400, 'invalid_code');
  }
}

function isUniqueError(e: unknown, column: string): boolean {
  return e instanceof Error && e.message.includes('UNIQUE') && e.message.includes(column);
}

// --- regisztráció ------------------------------------------------------------------------------

/** 1. lépés: cím → kód e-mailben. A válasz mindig `{ ok: true }`, akár van már fiók, akár nincs. */
export async function registerStart(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const ip = clientIp(request);
  await rateLimit(env.AUTH_LIMIT, 'register', ip);
  const body = await readJson(request);
  const email = requireEmail(body);
  await requireTurnstile(env, body.turnstile, ip, 'register');
  const idx = await emailIndex(env.EMAIL_INDEX_KEY, email);
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email_idx = ?').bind(idx).first();

  // Ha már van fiók, akkor is létrejön egy kódsor (egy senki által nem ismert kóddal): így a percenkénti
  // korlát ugyanúgy működik, és az ellenőrzés is ugyanúgy "hibás kód"-dal bukik el.
  const code = await issueCode(env, idx, 'register', await encryptEmail(env.EMAIL_KEY, email));
  if (code !== null) {
    const sent = await queueMail(env, ctx, email, exists ? { kind: 'already-registered' } : { kind: 'register-code', code });
    if (!sent) throw new HttpError(503, 'email_paused');
  }
  return json({ ok: true });
}

/** 2. lépés: cím + kód → regisztrációs jegy (30 percig érvényes). */
export async function registerVerify(request: Request, env: Env): Promise<Response> {
  await rateLimit(env.AUTH_LIMIT, 'code', clientIp(request));
  const body = await readJson(request);
  const idx = await emailIndex(env.EMAIL_INDEX_KEY, requireEmail(body));
  await checkCode(env, idx, 'register', body.code);

  const ticket = randomToken();
  await env.DB.prepare(`UPDATE codes SET ticket_hash = ?, expires_at = ? WHERE email_idx = ? AND purpose = 'register'`)
    .bind(await sha256(ticket), Date.now() + TICKET_TTL, idx)
    .run();
  return json({ ok: true, ticket });
}

/** 3. lépés: jegy + jelszó + becenév + beleegyezés → fiók, és rögtön be is jelentkezik. */
export async function registerFinish(request: Request, env: Env): Promise<Response> {
  await rateLimit(env.AUTH_LIMIT, 'finish', clientIp(request));
  const body = await readJson(request);
  if (body.age16 !== true || body.privacy !== true) throw new HttpError(400, 'consent_required');
  const password = requirePassword(body.password);
  const nick = requireNickname(body.nickname);
  if (typeof body.ticket !== 'string' || body.ticket.length !== 43) throw new HttpError(400, 'bad_ticket');

  const ticketHash = await sha256(body.ticket);
  const row = await env.DB.prepare(
    `SELECT email_idx, email_enc FROM codes WHERE ticket_hash = ? AND purpose = 'register' AND expires_at > ?`,
  )
    .bind(ticketHash, Date.now())
    .first<{ email_idx: ArrayBuffer; email_enc: ArrayBuffer }>();
  if (!row) throw new HttpError(400, 'bad_ticket');

  const taken = await env.DB.prepare('SELECT 1 FROM users WHERE nickname_key = ?').bind(nick.key).first();
  if (taken) throw new HttpError(409, 'nickname_taken');
  await requireUnpwned(password);

  const now = Date.now();
  let userId: number;
  try {
    const user = await env.DB.prepare(
      `INSERT INTO users (email_enc, email_idx, nickname, nickname_key, pw_hash, created_at, pw_changed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
      .bind(row.email_enc, row.email_idx, nick.display, nick.key, await hashPassword(env.PASSWORD_PEPPER, password), now, now)
      .first<{ id: number }>();
    userId = user!.id;
  } catch (e) {
    // Versenyhelyzet: két kérés egyszerre. Ide csak az jut el, aki igazolta a címét, így ez nem szivárogtat.
    if (isUniqueError(e, 'nickname_key')) throw new HttpError(409, 'nickname_taken');
    if (isUniqueError(e, 'email_idx')) throw new HttpError(409, 'already_registered');
    throw e;
  }
  await env.DB.prepare(`DELETE FROM codes WHERE email_idx = ? AND purpose = 'register'`).bind(row.email_idx).run();
  return json({ ok: true, nickname: nick.display }, 200, { 'Set-Cookie': await createSession(env, userId) });
}

// --- belépés, kilépés --------------------------------------------------------------------------

/**
 * Belépés. Jelszópróbálgatás ellen (T9) három réteg:
 * 1. IP-címenként percenként legfeljebb 20 próbálkozás (Rate Limiting binding);
 * 2. címenként 3 hiba után Turnstile kell (egy bot nem tud tömegesen próbálkozni);
 * 3. címenként 10 hiba után egyre hosszabb várakozás (1, 2, 4 … 60 perc).
 * A hibaszámláló a vak indexhez tartozik, nem a fiókhoz: nem létező címnél ugyanígy működik,
 * így ebből sem derül ki, kinek van fiókja. Sikeres belépés nullázza.
 */
export async function login(request: Request, env: Env): Promise<Response> {
  const ip = clientIp(request);
  await rateLimit(env.AUTH_LIMIT, 'login', ip);
  const body = await readJson(request);
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password.normalize('NFC') : '';
  if (!email || password.length === 0 || password.length > 512) throw new HttpError(401, 'invalid_credentials');
  const idx = await emailIndex(env.EMAIL_INDEX_KEY, email);

  const now = Date.now();
  const prev = await env.DB.prepare('SELECT failures, last_failed_at FROM login_failures WHERE email_idx = ?')
    .bind(idx)
    .first<{ failures: number; last_failed_at: number }>();
  const failures = prev?.failures ?? 0;
  if (prev && failures >= LOCK_AFTER) {
    const wait = Math.min(2 ** (failures - LOCK_AFTER) * MIN, MAX_LOCK);
    const left = prev.last_failed_at + wait - now;
    if (left > 0) throw new HttpError(429, 'login_locked', { retryAfter: Math.ceil(left / 1000) });
  }
  let captchaChecked = false;
  if (failures >= CAPTCHA_AFTER) {
    await requireTurnstile(env, body.turnstile, ip, 'login');
    captchaChecked = true;
  }

  // A próbálkozást az ellenőrzés ELŐTT, atomi UPDATE-tel számoljuk (mint a kódoknál): így egyszerre
  // indított sok kéréssel sem lehet a Turnstile-t megkerülni. Sikeres belépés után a sort töröljük.
  const counted = await env.DB.prepare(
    `INSERT INTO login_failures (email_idx, failures, last_failed_at) VALUES (?1, 1, ?2)
     ON CONFLICT (email_idx) DO UPDATE SET failures = failures + 1, last_failed_at = ?2
     RETURNING failures`,
  )
    .bind(idx, now)
    .first<{ failures: number }>();
  const attempts = counted!.failures;
  // Ha közben párhuzamos kérések átlépték a küszöböt, ennek a kérésnek is kell Turnstile
  if (attempts > CAPTCHA_AFTER && !captchaChecked) await requireTurnstile(env, body.turnstile, ip, 'login');

  const user = await env.DB.prepare('SELECT id, nickname, pw_hash FROM users WHERE email_idx = ?')
    .bind(idx)
    .first<{ id: number; nickname: string; pw_hash: string }>();
  const ok = user
    ? await verifyPassword(env.PASSWORD_PEPPER, user.pw_hash, password)
    : (await burnPasswordCheck(env.PASSWORD_PEPPER, password), false); // ugyanannyi idő, mint egy valódi ellenőrzés
  if (!ok || !user) throw new HttpError(401, 'invalid_credentials', { captchaRequired: attempts >= CAPTCHA_AFTER });
  await env.DB.prepare('DELETE FROM login_failures WHERE email_idx = ?').bind(idx).run();

  if (needsRehash(user.pw_hash)) {
    await env.DB.prepare('UPDATE users SET pw_hash = ? WHERE id = ?')
      .bind(await hashPassword(env.PASSWORD_PEPPER, password), user.id)
      .run();
  }
  return json({ ok: true, nickname: user.nickname }, 200, { 'Set-Cookie': await createSession(env, user.id) });
}

export async function logout(request: Request, env: Env): Promise<Response> {
  const session = await getSession(request, env);
  if (session) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(session.tokenHash).run();
  return json({ ok: true }, 200, { 'Set-Cookie': CLEAR_COOKIE });
}

// --- elfelejtett jelszó ------------------------------------------------------------------------

/** Kód kérése. Nem létező címre nem küldünk levelet (az spam lenne), de a válasz ugyanaz. */
export async function resetStart(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const ip = clientIp(request);
  await rateLimit(env.AUTH_LIMIT, 'reset', ip);
  const body = await readJson(request);
  const email = requireEmail(body);
  await requireTurnstile(env, body.turnstile, ip, 'reset');
  const idx = await emailIndex(env.EMAIL_INDEX_KEY, email);
  const exists = await env.DB.prepare('SELECT 1 FROM users WHERE email_idx = ?').bind(idx).first();
  const code = await issueCode(env, idx, 'reset', null);
  if (code !== null) {
    // A keretből mindkét esetben foglalunk, így az "elfogyott" válasz sem árulja el, van-e fiók
    if (!(await reserveEmail(env))) throw new HttpError(503, 'email_paused');
    if (exists) ctx.waitUntil(sendMail(env, email, { kind: 'reset-code', code }));
  }
  return json({ ok: true });
}

/** Kód + új jelszó. Minden munkamenet kijelentkezik, és egy új indul ezen az eszközön. */
export async function resetFinish(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  await rateLimit(env.AUTH_LIMIT, 'code', clientIp(request));
  const body = await readJson(request);
  const email = requireEmail(body);
  const password = requirePassword(body.password);
  const idx = await emailIndex(env.EMAIL_INDEX_KEY, email);
  await checkCode(env, idx, 'reset', body.code);
  await requireUnpwned(password);

  const user = await env.DB.prepare('SELECT id, nickname FROM users WHERE email_idx = ?')
    .bind(idx)
    .first<{ id: number; nickname: string }>();
  if (!user) throw new HttpError(400, 'invalid_code'); // időközben törölt fiók
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pw_hash = ?, pw_changed_at = ? WHERE id = ?').bind(
      await hashPassword(env.PASSWORD_PEPPER, password),
      now,
      user.id,
    ),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    env.DB.prepare(`DELETE FROM codes WHERE email_idx = ? AND purpose = 'reset'`).bind(idx),
    env.DB.prepare('DELETE FROM login_failures WHERE email_idx = ?').bind(idx), // a jogos tulajdonos visszakapja a fiókját
  ]);
  await queueMail(env, ctx, email, { kind: 'password-changed' });
  return json({ ok: true, nickname: user.nickname }, 200, { 'Set-Cookie': await createSession(env, user.id) });
}

// --- saját fiók --------------------------------------------------------------------------------

interface UserRow {
  id: number;
  email_enc: ArrayBuffer;
  nickname: string;
  pw_hash: string;
  created_at: number;
  nickname_changed_at: number | null;
}

async function loadUser(env: Env, session: Session): Promise<UserRow> {
  const user = await env.DB.prepare(
    'SELECT id, email_enc, nickname, pw_hash, created_at, nickname_changed_at FROM users WHERE id = ?',
  )
    .bind(session.userId)
    .first<UserRow>();
  if (!user) throw new HttpError(401, 'not_logged_in');
  return user;
}

export async function me(request: Request, env: Env): Promise<Response> {
  const user = await loadUser(env, await requireSession(request, env));
  return json({
    nickname: user.nickname,
    email: await decryptEmail(env.EMAIL_KEY, new Uint8Array(user.email_enc)),
    createdAt: user.created_at,
    nicknameChangedAt: user.nickname_changed_at,
    best: await rankOf(env, user.id), // { score, rank } vagy null, ha még nincs elfogadott futása
  });
}

export async function changeNickname(request: Request, env: Env): Promise<Response> {
  const session = await requireSession(request, env);
  const nick = requireNickname((await readJson(request)).nickname);
  const user = await loadUser(env, session);
  const now = Date.now();
  if (user.nickname_changed_at !== null && now - user.nickname_changed_at < NICKNAME_COOLDOWN) {
    throw new HttpError(429, 'nickname_too_soon');
  }
  try {
    await env.DB.prepare('UPDATE users SET nickname = ?, nickname_key = ?, nickname_changed_at = ? WHERE id = ?')
      .bind(nick.display, nick.key, now, user.id)
      .run();
  } catch (e) {
    if (isUniqueError(e, 'nickname_key')) throw new HttpError(409, 'nickname_taken');
    throw e;
  }
  await invalidateLeaderboard(request); // a ranglistán az új név látszódjon
  return json({ ok: true, nickname: nick.display });
}

/** A régi jelszó kell hozzá. Ez a munkamenet megmarad, a többi kijelentkezik. */
export async function changePassword(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  await rateLimit(env.AUTH_LIMIT, 'password', clientIp(request));
  const session = await requireSession(request, env);
  const body = await readJson(request);
  const next = requirePassword(body.newPassword);
  const user = await loadUser(env, session);
  const old = typeof body.oldPassword === 'string' ? body.oldPassword.normalize('NFC') : '';
  if (!(await verifyPassword(env.PASSWORD_PEPPER, user.pw_hash, old))) throw new HttpError(403, 'wrong_password');
  // A régi jelszót csak most, a sikeres ellenőrzés után hasonlítjuk az újhoz: így a "hibás jelszó" az erősebb üzenet.
  // Korábbi jelszavakat (jelszótörténetet) nem tárolunk: a NIST SP 800-63B sem írja elő, és plusz adat lenne.
  if (next === old) throw new HttpError(400, 'same_password');
  await requireUnpwned(next);

  await env.DB.batch([
    env.DB.prepare('UPDATE users SET pw_hash = ?, pw_changed_at = ? WHERE id = ?').bind(
      await hashPassword(env.PASSWORD_PEPPER, next),
      Date.now(),
      user.id,
    ),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').bind(user.id, session.tokenHash),
  ]);
  await queueMail(env, ctx, await decryptEmail(env.EMAIL_KEY, new Uint8Array(user.email_enc)), { kind: 'password-changed' });
  return json({ ok: true });
}

/** Fióktörlés a jelszó újbóli megadásával. Minden adat törlődik, egyetlen tranzakcióban (batch). */
export async function deleteAccount(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  await rateLimit(env.AUTH_LIMIT, 'password', clientIp(request));
  const session = await requireSession(request, env);
  const body = await readJson(request);
  const user = await loadUser(env, session);
  const pw = typeof body.password === 'string' ? body.password.normalize('NFC') : '';
  if (!(await verifyPassword(env.PASSWORD_PEPPER, user.pw_hash, pw))) throw new HttpError(403, 'wrong_password');

  const email = await decryptEmail(env.EMAIL_KEY, new Uint8Array(user.email_enc));
  const idx = await emailIndex(env.EMAIL_INDEX_KEY, email);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM best_scores WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM runs WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(user.id),
    env.DB.prepare('DELETE FROM codes WHERE email_idx = ?').bind(idx),
    env.DB.prepare('DELETE FROM login_failures WHERE email_idx = ?').bind(idx),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(user.id),
  ]);
  await invalidateLeaderboard(request);
  await queueMail(env, ctx, email, { kind: 'account-deleted' });
  return json({ ok: true }, 200, { 'Set-Cookie': CLEAR_COOKIE });
}

/** GDPR 15. és 20. cikk: minden tárolt adat géppel olvasható formában (a felvételek base64-ben). */
export async function exportData(request: Request, env: Env): Promise<Response> {
  const session = await requireSession(request, env);
  const user = await loadUser(env, session);
  const runs = await env.DB.prepare(
    'SELECT id, seed, status, score, ticks, reject_reason, flags, created_at, replay FROM runs WHERE user_id = ? ORDER BY id',
  )
    .bind(user.id)
    .all<{ id: number; seed: number; status: string; score: number | null; ticks: number | null; reject_reason: string | null; flags: string | null; created_at: number; replay: ArrayBuffer | null }>();
  const sessions = await env.DB.prepare('SELECT created_at, expires_at FROM sessions WHERE user_id = ? ORDER BY created_at')
    .bind(user.id)
    .all<{ created_at: number; expires_at: number }>();

  const iso = (ms: number | null) => (ms === null ? null : new Date(ms).toISOString());
  const data = {
    exportedAt: new Date().toISOString(),
    account: {
      email: await decryptEmail(env.EMAIL_KEY, new Uint8Array(user.email_enc)),
      nickname: user.nickname,
      createdAt: iso(user.created_at),
      nicknameChangedAt: iso(user.nickname_changed_at),
      // A jelszó-hasht szándékosan nem adjuk ki: nem személyes adat, csak egy támadónak lenne hasznos
    },
    leaderboard: await rankOf(env, user.id),
    sessions: sessions.results.map((s) => ({ createdAt: iso(s.created_at), expiresAt: iso(s.expires_at) })),
    runs: runs.results.map((r) => ({
      id: r.id,
      seed: r.seed,
      status: r.status,
      score: r.score,
      ticks: r.ticks,
      rejectReason: r.reject_reason,
      flags: r.flags ? r.flags.split(',') : [],
      submittedAt: iso(r.created_at),
      replayBase64Url: r.replay ? toBase64Url(new Uint8Array(r.replay)) : null,
    })),
  };
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': 'attachment; filename="falling-to-hell-adataim.json"',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
