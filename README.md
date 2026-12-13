# Portfólió

Személyes portfólió oldal: projektek, könyv (Necromancer), böngészős játék.

**Technológia:** [Astro](https://astro.build) (statikus oldal) · TypeScript · Cloudflare Workers (statikus fájlok + API) · D1 (SQLite)

## Parancsok

| Parancs           | Mit csinál                                          |
| ----------------- | --------------------------------------------------- |
| `npm install`     | Függőségek telepítése                               |
| `npm run dev`     | Helyi fejlesztői szerver: http://localhost:4321     |
| `npm run build`   | Az oldal elkészítése a `dist/` mappába              |
| `npm run preview` | A kész build megnézése helyben                      |
| `npm run deploy`  | Build + feltöltés a Cloudflare-re (`wrangler deploy`) |
| `npm run dev:api` | Build online módban (`.env.online`) + a helyi Worker (API) a 8787-es porton. Az `npm run dev` az `/api` kéréseket ide továbbítja |
| `npm run db:migrate:local` | Az adatbázis-migrációk lefuttatása a helyi D1-en |
| `npm run types`   | A Worker típusainak újragenerálása (`wrangler.jsonc` módosítása után) |

## Helyi API (ranglista, fiókok)

1. Hozd létre a `.dev.vars` fájlt (nem kerül a gitbe):
   ```
   API_ENABLED=1
   API_DEV=1
   RUN_SECRET=<hosszú véletlen szöveg>
   PASSWORD_PEPPER=<hosszú véletlen szöveg>
   EMAIL_KEY=<hosszú véletlen szöveg>
   EMAIL_INDEX_KEY=<hosszú véletlen szöveg>
   TURNSTILE_SECRET=1x0000000000000000000000000000000AA
   ```
   (A Turnstile titkos kulcsa itt a Cloudflare tesztkulcsa: mindig elfogadja az `XXXX.DUMMY.TOKEN.XXXX` tokent.)
   Véletlen szöveg: `node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"`
2. `npm run db:migrate:local`
3. `npm run dev:api`, utána http://localhost:8787 (a teljes oldal a ranglistával, fiókkal, adatvédelmi oldallal).
   Gyors fejlesztéshez egy második terminálban `npm run dev` is (http://localhost:4321, az `/api` a 8787-re megy).
4. Csalólabor: http://localhost:4321/teszt/fizika/csalas
5. Fiókrendszer-teszt (80 eset: regisztráció, belépés, jelszó, törlés, enumeration, Turnstile, korlátok, HIBP, Cron, ranglista, gyorsítótár): `npm run test:auth`
   (magától indít és állít le egy helyi Workert a 8788-as porton)

Helyben a levelek nem mennek ki: a `wrangler dev` konzolján látszanak (az ellenőrző kóddal együtt), a tartalmuk pedig a `.wrangler/tmp/email` mappába kerül.

Az online rész (ranglista, fiók, adatvédelmi oldal, megosztás a játékban) kapcsolóval működik: a `PUBLIC_ONLINE=1`
build-változó nélkül ezek az oldalak el sem készülnek, a Workerben pedig az API-t az `API_ENABLED` változó
(`wrangler.jsonc`) kapcsolja: ha nem `"1"`, minden API-kérés 404. Az éles buildhez kell egy `.env.production`
(nem kerül a gitbe):
```
PUBLIC_ONLINE=1
PUBLIC_TURNSTILE_SITE_KEY=<a Turnstile widget site key-e>
```
