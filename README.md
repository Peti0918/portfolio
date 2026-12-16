# Portfólió

Személyes portfólió oldal: projektek, könyv (Necromancer). Élőben: https://horvathpeter.dev

**Technológia:** [Astro](https://astro.build) (statikus oldal) · TypeScript · Cloudflare Workers (statikus fájlok)

A böngészős játék (Falling to Hell) a ranglistával és a fiókokkal külön alkalmazás:
[jatek.horvathpeter.dev](https://jatek.horvathpeter.dev), forráskód: [Peti0918/falling-to-hell](https://github.com/Peti0918/falling-to-hell).
A régi címek (`/jatek`, `/ranglista`, `/fiok`, `/adatvedelem`) a `public/_redirects` szerint oda irányítanak át.

## Parancsok

| Parancs           | Mit csinál                                          |
| ----------------- | --------------------------------------------------- |
| `npm install`     | Függőségek telepítése                               |
| `npm run dev`     | Helyi fejlesztői szerver: http://localhost:4321     |
| `npm run build`   | Az oldal elkészítése a `dist/` mappába              |
| `npm run preview` | A kész build megnézése helyben                      |
| `npm run deploy`  | Build + feltöltés a Cloudflare-re (`wrangler deploy`) |
