// A Worker: csak az /api/* kéréseket kapja meg (wrangler.jsonc: run_worker_first), az oldal
// többi része statikus fájl marad. Itt nincs keretrendszer: egy fetch függvény és egy kis útválasztó.
//
// Élesben az API ki van kapcsolva, amíg el nem készül (API_ENABLED nincs beállítva → minden 404).
// Helyben a .dev.vars kapcsolja be.

import { verifyBytes } from '../src/game/verify';
import * as auth from './auth';
import { getSession, HttpError, json, originAllowed } from './http';
import { issueToken, readToken } from './token';

const TOKEN_TTL = 24 * 60 * 60 * 1000; // a token 24 óráig érvényes (a halál után még lehessen regisztrálni)
const MAX_BYTES = 1_000_000; // a felvétel legnagyobb mérete (~1,5 óra játék)

export default {
  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url);
    if (env.API_ENABLED !== '1') return json({ error: 'not_found' }, 404);
    // CSRF ellen: módosító kérés csak a saját oldalunkról jöhet (lásd http.ts)
    if (request.method !== 'GET' && !originAllowed(request, env)) return json({ error: 'bad_origin' }, 403);

    try {
      const route = `${request.method} ${url.pathname}`;
      switch (route) {
        case 'GET /api/health':
          return json({ ok: true });
        case 'POST /api/run/start':
          return await startRun(env);
        case 'POST /api/run/submit':
          return await submitRun(request, env);

        case 'POST /api/auth/register/start':
          return await auth.registerStart(request, env, ctx);
        case 'POST /api/auth/register/verify':
          return await auth.registerVerify(request, env);
        case 'POST /api/auth/register/finish':
          return await auth.registerFinish(request, env);
        case 'POST /api/auth/login':
          return await auth.login(request, env);
        case 'POST /api/auth/logout':
          return await auth.logout(request, env);
        case 'POST /api/auth/reset/start':
          return await auth.resetStart(request, env, ctx);
        case 'POST /api/auth/reset/finish':
          return await auth.resetFinish(request, env, ctx);

        case 'GET /api/me':
          return await auth.me(request, env);
        case 'POST /api/me/nickname':
          return await auth.changeNickname(request, env);
        case 'POST /api/me/password':
          return await auth.changePassword(request, env, ctx);
        case 'POST /api/me/delete':
          return await auth.deleteAccount(request, env, ctx);
        case 'GET /api/me/export':
          return await auth.exportData(request, env);

        case 'POST /api/dev/verify':
          if (env.API_DEV === '1') return await devVerify(request);
          break;
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) {
      if (e instanceof HttpError) return json({ error: e.code }, e.status);
      console.error('Váratlan hiba', e); // a naplóba kerül, a kliens nem látja a részleteket
      return json({ error: 'internal' }, 500);
    }
  },
} satisfies ExportedHandler<Env>;

/** Egy új játék: véletlen seed, aláírt tokennel. Adatbázis nélkül. */
async function startRun(env: Env): Promise<Response> {
  const { token, claims } = await issueToken(env.RUN_SECRET, Date.now());
  return json({ token, seed: claims.seed });
}

/**
 * A futás beküldése. Fejléc: X-Run-Token, törzs: a felvétel bájtjai (application/octet-stream).
 * Sorrend: olcsó ellenőrzések → a token "elhasználása" az adatbázisban → drága ellenőrzés.
 * A tokent az ellenőrzés ELŐTT használjuk el: így egy csaló nem küldheti be ugyanazt újra és újra,
 * hogy addig sorsoljon szúrópróbát, amíg egyszer átmegy.
 */
async function submitRun(request: Request, env: Env): Promise<Response> {
  const declared = Number(request.headers.get('Content-Length'));
  if (!(declared > 0) || declared > MAX_BYTES) return json({ error: 'bad_size' }, 413);

  const claims = await readToken(env.RUN_SECRET, request.headers.get('X-Run-Token'));
  if (!claims) return json({ error: 'bad_token' }, 401);
  const now = Date.now();
  if (now - claims.issuedAt > TOKEN_TTL || claims.issuedAt > now + 60_000) return json({ error: 'expired_token' }, 401);

  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return json({ error: 'bad_size' }, 413);

  // Ha be van jelentkezve, a futás a fiókjához kerül (névtelenül is beküldhető, de akkor nem kerül ranglistára)
  const session = await getSession(request, env);

  // A token elhasználása: ha a nonce már szerepel, ezt a futást már beküldték
  const inserted = await env.DB.prepare(
    `INSERT INTO runs (nonce, user_id, seed, status, issued_at, created_at) VALUES (?, ?, ?, 'pending', ?, ?)
     ON CONFLICT (nonce) DO NOTHING`,
  )
    .bind(claims.nonce, session?.userId ?? null, claims.seed, claims.issuedAt, now)
    .run();
  if (inserted.meta.changes === 0) return json({ error: 'already_submitted' }, 409);

  const t0 = performance.now();
  // Teljes ellenőrzés: minden szeletet újraszámolunk (Workers Paid: 30 s CPU/kérés, egy 3 perces futás ~7 ms)
  const verdict = verifyBytes(bytes, { expectedSeed: claims.seed, full: true });
  const serverMs = performance.now() - t0;

  await env.DB.prepare(
    `UPDATE runs SET status = ?, score = ?, ticks = ?, replay = ?, reject_reason = ? WHERE nonce = ?`,
  )
    .bind(
      verdict.ok ? 'accepted' : 'rejected',
      verdict.ok ? verdict.score : null,
      verdict.ticks,
      bytes,
      verdict.reason ?? null,
      claims.nonce,
    )
    .run();

  return json({
    ok: verdict.ok,
    score: verdict.score,
    reason: verdict.reason,
    // fejlesztés közben a teljes napló és a mérés is látszik
    ...(env.API_DEV === '1' && { log: verdict.log, serverMs, segments: verdict.segments }),
  });
}

/** Csak fejlesztéshez: token nélküli ellenőrzés (a csalólabor és a CPU-mérés használja). */
async function devVerify(request: Request): Promise<Response> {
  const bytes = new Uint8Array(await request.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_BYTES) return json({ error: 'bad_size' }, 413);
  const full = new URL(request.url).searchParams.get('full') === '1';
  const t0 = performance.now();
  const verdict = verifyBytes(bytes, { full });
  return json({ ...verdict, serverMs: performance.now() - t0 });
}
