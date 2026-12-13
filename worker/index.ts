// A Worker: csak az /api/* kéréseket kapja meg (wrangler.jsonc: run_worker_first), az oldal
// többi része statikus fájl marad. Itt nincs keretrendszer: egy fetch függvény és egy kis útválasztó.
//
// Élesben az API ki van kapcsolva, amíg el nem készül (API_ENABLED nincs beállítva → minden 404).
// Helyben a .dev.vars kapcsolja be.

import { runFlags, runStats } from '../src/game/heuristics';
import { decodeRecording } from '../src/game/replay';
import { verifyBytes } from '../src/game/verify';
import * as auth from './auth';
import { cleanup } from './cleanup';
import { invalidateLeaderboard, leaderboard, rankOf } from './leaderboard';
import { getSession, HttpError, json, originAllowed, readJson } from './http';
import { clientIp, rateLimit } from './limits';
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
          await rateLimit(env.RUN_LIMIT, 'start', clientIp(request));
          return await startRun(env);
        case 'POST /api/run/submit':
          await rateLimit(env.RUN_LIMIT, 'submit', clientIp(request));
          return await submitRun(request, env);
        case 'POST /api/run/report':
          await rateLimit(env.RUN_LIMIT, 'report', clientIp(request));
          return await reportRun(request, env);
        case 'GET /api/leaderboard':
          return await leaderboard(request, env, ctx);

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
      if (e instanceof HttpError) {
        const retry = typeof e.extra.retryAfter === 'number' ? { 'Retry-After': String(e.extra.retryAfter) } : undefined;
        return json({ error: e.code, ...e.extra }, e.status, retry);
      }
      console.error('Váratlan hiba', e); // a naplóba kerül, a kliens nem látja a részleteket
      return json({ error: 'internal' }, 500);
    }
  },

  /** Napi takarítás (Cron Trigger). Helyben: GET /cdn-cgi/local/scheduled */
  async scheduled(_controller, env, ctx): Promise<void> {
    ctx.waitUntil(cleanup(env));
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

  // Heurisztikák (lásd src/game/heuristics.ts): csak megjelölés, nem elutasítás
  let flags: string[] = [];
  let stats: string | null = null;
  if (verdict.ok) {
    const s = runStats(decodeRecording(bytes), now - claims.issuedAt);
    flags = runFlags(s);
    stats = JSON.stringify(s);
  }

  const run = await env.DB.prepare(
    `UPDATE runs SET status = ?, score = ?, ticks = ?, replay = ?, reject_reason = ?, flags = ?, stats = ? WHERE nonce = ?
     RETURNING id`,
  )
    .bind(
      verdict.ok ? 'accepted' : 'rejected',
      verdict.ok ? verdict.score : null,
      verdict.ticks,
      bytes,
      verdict.reason ?? null,
      flags.length ? flags.join(',') : null,
      stats,
      claims.nonce,
    )
    .first<{ id: number }>();

  // Ranglista: ha be van jelentkezve, és ez a legjobb futása, frissül a best_scores sora
  let newBest = false;
  let best: { score: number; rank: number } | null = null;
  if (session) {
    if (verdict.ok) {
      const up = await env.DB.prepare(
        `INSERT INTO best_scores (user_id, run_id, score, achieved_at) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (user_id) DO UPDATE SET run_id = excluded.run_id, score = excluded.score, achieved_at = excluded.achieved_at
         WHERE excluded.score > best_scores.score`,
      )
        .bind(session.userId, run!.id, verdict.score, now)
        .run();
      newBest = up.meta.changes > 0;
      // Adattakarékosság: elfogadott futásnak csak a legjobbjának a felvételét tartjuk meg
      await env.DB.prepare(
        `UPDATE runs SET replay = NULL WHERE user_id = ?1 AND status = 'accepted' AND replay IS NOT NULL
         AND id != (SELECT run_id FROM best_scores WHERE user_id = ?1)`,
      )
        .bind(session.userId)
        .run();
      if (newBest) await invalidateLeaderboard(request);
    }
    best = await rankOf(env, session.userId);
  }

  return json({
    ok: verdict.ok,
    runId: run!.id,
    score: verdict.score,
    reason: verdict.reason,
    newBest,
    best,
    // A gyanújeleket a játékos is látja (D8: nincs titkos büntetés)
    flags,
    // fejlesztés közben a teljes napló és a mérés is látszik
    ...(env.API_DEV === '1' && { log: verdict.log, serverMs, segments: verdict.segments, stats: stats && JSON.parse(stats) }),
  });
}

/**
 * "Szerintem ez hiba" (D8): a játékos jelezheti, ha szerinte tévesen utasítottuk el a futását.
 * Csak a saját, elutasított futására, és csak egyszer. A felvétel 30 napig megmarad, így újra megnézhető.
 */
async function reportRun(request: Request, env: Env): Promise<Response> {
  const session = await getSession(request, env);
  if (!session) throw new HttpError(401, 'not_logged_in');
  const { runId } = await readJson(request);
  if (!Number.isSafeInteger(runId)) throw new HttpError(400, 'bad_run');
  const done = await env.DB.prepare(
    `UPDATE runs SET reported_at = ? WHERE id = ? AND user_id = ? AND status = 'rejected' AND reported_at IS NULL`,
  )
    .bind(Date.now(), runId, session.userId)
    .run();
  if (done.meta.changes === 0) throw new HttpError(404, 'bad_run');
  console.warn('Hibabejelentés elutasított futásra', runId); // a naplóban látszik, ide kell nézni
  return json({ ok: true });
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
