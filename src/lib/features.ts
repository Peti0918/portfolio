// Funkciókapcsoló: a ranglista, a fiókok és az adatvédelmi oldal csak akkor kerül a buildbe, ha be van kapcsolva.
// Így ami még nincs kész, az élesben nem jelenik meg (a Workerben pedig az API_ENABLED kapcsolja az API-t).
//   - fejlesztés (npm run dev): mindig be
//   - helyi teljes próba (npm run dev:api): .env.online
//   - éles build: .env.production (PUBLIC_ONLINE=1 és a valódi PUBLIC_TURNSTILE_SITE_KEY)

export const ONLINE = import.meta.env.DEV || import.meta.env.PUBLIC_ONLINE === '1';

/** A Turnstile widget nyilvános kulcsa. Fejlesztésben a Cloudflare tesztkulcsa (mindig átengedi). */
export const TURNSTILE_SITE_KEY: string =
  import.meta.env.PUBLIC_TURNSTILE_SITE_KEY || (import.meta.env.DEV ? '1x00000000000000000000AA' : '');
