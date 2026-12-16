---
title: "Ez a portfólió oldal"
summary: "Az oldal, amit most nézel: statikus Astro weboldal TypeScripttel, saját domainen, Cloudflare Workersen, automatikus telepítéssel minden git push után."
tags: ["Astro", "TypeScript", "CSS", "Cloudflare Workers", "Git"]
status: "fejlesztés alatt"
github: "https://github.com/Peti0918/portfolio"
order: 4
draft: false
---

## Miről szól?

Ez konkrétan az az oldal, amit most nézel. :) A fő célja, hogy támogassa az álláskeresésemet, emellett pedig jó gyakorlás is, mert egy weboldal fejlesztése során rengeteg mindent lehet tanulni.

A szakma számos területét egy projektbe foglalom: felhasználói felület, grafika, hálózat. A különböző területeken szerzett tudás itt ér össze igazán. A szerveroldali rész (adatbázis, fiókok, ranglista) a játékhoz tartozik, ezért az külön alkalmazás lett a saját aldomainjén: [jatek.horvathpeter.dev](https://jatek.horvathpeter.dev). Így a portfólió tisztán statikus oldal maradhat.

## Hogyan épül fel?

### Statikus oldal Astróval

Az oldal az [Astro](https://astro.build) keretrendszerrel készül. Az Astro a build során **sima HTML- és CSS-fájlokat** állít elő, így a böngészőbe alapból nem kerül JavaScript-keretrendszer. JavaScript csak ott fut, ahol tényleg kell (pl. a témaváltónál). Ettől az oldal gyors, és a kiszolgálása szinte semmi számítást nem igényel.

```text
src/
  pages/        minden fájlból egy oldal lesz (/, /projektek, /konyv, /rolam)
  layouts/      közös oldalkeret: fejléc, lábléc, fejezetolvasó
  components/   újrahasznosítható részek: menü, projektkártya, témaváltó
  content/      a tartalom Markdownban: projektek és könyvfejezetek
  styles/       közös stílusok, színek, világos és sötét téma
```

- **Tartalom Markdownban:** a projektek és a könyv fejezetei külön `.md` fájlok. Egy séma előírja, milyen adatoknak kell az elejükön szerepelniük (cím, dátum, címkék). Ha valami hiányzik, a build hibát ad. Egy új fejezet vagy projekt közzététele így csak egy új fájl.
- **Dinamikus útvonalak:** egyetlen sablonból készül el az összes projekt- és fejezetoldal.
- **Világos és sötét téma:** a színek CSS-változókban vannak, a témaváltás csak ezek értékét cseréli. A választást a böngésző megjegyzi, és még a megjelenés előtt beállítja, így nem villan fel a rossz téma.
- **Képek és betűtípusok:** az Astro a buildnél WebP formátumba alakítja és kicsinyíti a képeket (2,4 MB → kb. 60 KB), a betűtípust pedig letölti, így azt is az oldal saját maga szolgálja ki.
- **RSS:** a könyv új fejezeteire RSS-sel fel lehet iratkozni.

### Telepítés és üzemeltetés

```text
git push ──▶ GitHub ──▶ Cloudflare Workers Builds ──▶ horvathpeter.dev
                         (npm run build + wrangler deploy)
```

- **Automatikus telepítés:** minden `git push` után a Cloudflare lebuildeli az oldalt, és pár percen belül élesben van. A többi ágról (branch) előnézet készül, ami nem érinti az élő oldalt.
- **Cloudflare Workers:** a kész fájlokat a Cloudflare világszerte elosztott hálózata szolgálja ki, ingyenesen és saját szerver nélkül.
- **Saját domain:** a `horvathpeter.dev` DNS-e a Cloudflare-en van. A `www` címről egy 301-es átirányítási szabály visz a fő címre, a HTTPS-tanúsítványt pedig a Cloudflare automatikusan kezeli.
- **Statisztika:** a forgalmi adatokból látszik, hogy egy új domaint percek alatt megtalálnak a botok, és sebezhető oldalakat (pl. `/wp-admin`) keresnek rajta. Egy statikus oldalon nincs mit feltörniük.

## Mi volt a legnehezebb?

**Átgondolni, mit is akarok igazán.** Az oldal nem haszonszerzés céljából készül, hanem azért, hogy megmutassam a tudásomat, ezért nincs egy konkrét, mérhető célja. Ebből adódik a másik nehézség is: az oldal folyamatosan fejlődik, sosincs igazán „kész”.

Kevés időm miatt a kód jelentős részét az Anthropic Claude Opus 5.5 modellje írta. A filozófiám az, hogy az AI-jal készült munka csak addig ér el, ameddig az azt irányító ember tudása engedi: a modell akkor tud jó megoldást adni, ha én tudom, mit kérjek tőle, és meg tudom ítélni, amit kapok.

## Amit tanultam

- Hogyan lehet jól kinéző statikus weboldalt készíteni a lehető leghatékonyabb technológiával, hogy az oldal a lehető legkevesebb számításból is megéljen
- A webfejlesztés konvencióit: komponensek, verziókezelés Gittel, automatikus telepítés
- A hálózati működést a gyakorlatban: DNS, HTTPS, átirányítások

## Tervek

- Angol nyelvű változat
