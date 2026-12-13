// Ranglista: a legjobb 100 fiók, mindegyik a legjobb elfogadott futásával.
//
// Gyorsítótár (Cache API): a ranglista mindenkinek ugyanaz, ezért az első lekérés után 60 másodpercig
// a Cloudflare adott helyszínének gyorsítótárából jön, és nem éri el a D1-et. Ha valaki új rekordot ér
// el (vagy becenevet vált, fiókot töröl), töröljük a gyorsítótárból, így ott azonnal frissül.
// A gyorsítótár helyszínenként külön van: máshol legfeljebb 60 s-ig a régi lista látszik.

import { json } from './http';

const LIMIT = 100;
const TTL_SECONDS = 60;

function cacheKey(request: Request): Request {
  return new Request(new URL('/api/leaderboard', request.url).toString());
}

export async function leaderboard(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  const cache = caches.default;
  const key = cacheKey(request);
  const hit = await cache.match(key);
  if (hit) return withCacheHeader(hit, 'HIT', env);

  const rows = await env.DB.prepare(
    `SELECT u.nickname, b.score, b.achieved_at, r.flags
     FROM best_scores b
     JOIN users u ON u.id = b.user_id
     JOIN runs r ON r.id = b.run_id
     ORDER BY b.score DESC, b.achieved_at ASC
     LIMIT ?`,
  )
    .bind(LIMIT)
    .all<{ nickname: string; score: number; achieved_at: number; flags: string | null }>();

  const body = {
    updatedAt: new Date().toISOString(),
    entries: rows.results.map((r, i) => ({
      rank: i + 1,
      nickname: r.nickname,
      score: r.score,
      achievedAt: new Date(r.achieved_at).toISOString(),
      // A gyanújeles futás is felkerül (nincs titkos büntetés), de jelölve
      flagged: r.flags !== null,
    })),
  };
  // A gyorsítótárba 60 s-ra tesszük; a böngésző viszont mindig kérdezzen rá (no-cache)
  const cached = json(body, 200, { 'Cache-Control': `public, max-age=${TTL_SECONDS}` });
  ctx.waitUntil(cache.put(key, cached.clone()));
  return withCacheHeader(cached, 'MISS', env);
}

/** Törli a ranglistát a gyorsítótárból (új rekord, becenévváltás, fióktörlés után). */
export async function invalidateLeaderboard(request: Request): Promise<void> {
  await caches.default.delete(cacheKey(request));
}

/** A játékos helyezése a ranglistán (1-től), a legjobb eredménye alapján. */
export async function rankOf(env: Env, userId: number): Promise<{ score: number; rank: number } | null> {
  return env.DB.prepare(
    `SELECT b.score,
       (SELECT COUNT(*) FROM best_scores o
        WHERE o.score > b.score OR (o.score = b.score AND o.achieved_at < b.achieved_at)) + 1 AS rank
     FROM best_scores b WHERE b.user_id = ?`,
  )
    .bind(userId)
    .first<{ score: number; rank: number }>();
}

function withCacheHeader(res: Response, state: string, env: Env): Response {
  const out = new Response(res.body, res);
  out.headers.set('Cache-Control', 'no-cache');
  if (env.API_DEV === '1') out.headers.set('X-Cache', state); // a tesztek ebből látják, honnan jött
  return out;
}
