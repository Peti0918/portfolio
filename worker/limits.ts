// Kérésszám-korlátozás.
//
// 1) IP-címenként: a Workers Rate Limiting binding (wrangler.jsonc: ratelimits). Gyors, a Cloudflare
//    adott helyszínén számol, ezért közelítő (nem globálisan pontos), de egy bot tömeges kéréseit megfogja.
//    Az IP-cím csak a memóriában számlálóként él, nem tároljuk. Bőkezű korlátok: egy IP-n (mobilnet,
//    kollégium) sokan lehetnek, a valódi védelem a Turnstile.
//
// 2) Fiókonként (belépés): a D1 login_failures táblája, lásd auth.ts.

import { HttpError } from './http';

export function clientIp(request: Request): string {
  // A Cloudflare minden kéréshez beállítja; helyben nincs ilyen fejléc
  return request.headers.get('CF-Connecting-IP') ?? '127.0.0.1';
}

/** Ha a kulcs túllépte a korlátot, 429-et dob. A csoport (pl. "login") és az IP együtt a kulcs. */
export async function rateLimit(binding: RateLimit, group: string, ip: string): Promise<void> {
  const { success } = await binding.limit({ key: `${group}:${ip}` });
  if (!success) throw new HttpError(429, 'rate_limited');
}
