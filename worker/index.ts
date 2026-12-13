// A Worker: csak az /api/* kéréseket kapja meg (wrangler.jsonc: run_worker_first), az oldal
// többi része statikus fájl marad. Itt nincs keretrendszer: egy fetch függvény és egy kis útválasztó.
//
// Élesben az API ki van kapcsolva, amíg el nem készül (API_ENABLED nincs beállítva → minden 404).
// Helyben a .dev.vars kapcsolja be.

import { verifyBytes } from '../src/game/verify';
import { issueToken, readToken } from './token';

const TOKEN_TTL = 24 * 60 * 60 * 1000; // a token 24 óráig érvényes (a halál után még lehessen regisztrálni)
const MAX_BYTES = 1_000_000; // a felvétel legnagyobb mérete (~1,5 óra játék)

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (env.API_ENABLED !== '1') return json({ error: 'not_found' }, 404);

    try {
      const route = `${request.method} ${url.pathname}`;
      switch (route) {
        case 'GET /api/health':
          return json({ ok: true });
        case 'POST /api/run/start':
          return await startRun(env);
        case 'POST /api/run/submit':
          return await submitRun(request, env);
        case 'POST /api/dev/verify':
          if (env.API_DEV === '1') return await devVerify(request);
          break;
      }
      return json({ error: 'not_found' }, 404);
    } catch (e) {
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

  // A token elhasználása: ha a nonce már szerepel, ezt a futást már beküldték
  const inserted = await env.DB.prepare(
    `INSERT INTO runs (nonce, seed, status, issued_at, created_at) VALUES (?, ?, 'pending', ?, ?)
     ON CONFLICT (nonce) DO NOTHING`,
  )
    .bind(claims.nonce, claims.seed, claims.issuedAt, now)
    .run();
  if (inserted.meta.changes === 0) return json({ error: 'already_submitted' }, 409);

  const t0 = performance.now();
  const verdict = verifyBytes(bytes, { expectedSeed: claims.seed });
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}
