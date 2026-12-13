// @ts-check
import { defineConfig, fontProviders } from 'astro/config';

export default defineConfig({
  // Ha megvan a domain, ide kerül (kell az RSS-hez és a megosztási linkekhez)
  site: 'https://horvathpeter.dev',
  // Az oldalcímek perjel nélkül végződnek: /rolam, nem /rolam/
  trailingSlash: 'never',
  // Az Astro fejlesztői eszköztár (alul középen) kikapcsolása
  devToolbar: {
    enabled: false,
  },
  // Egyedi betűtípusok: a build letölti őket, és az oldal saját maga szolgálja ki
  fonts: [
    {
      provider: fontProviders.google(),
      name: 'Fraunces', // a betűtípus neve a Google Fonts-on
      cssVariable: '--font-display', // ezzel a CSS-változóval lehet használni
      weights: [700, 900],
      styles: ['normal'],
      subsets: ['latin', 'latin-ext'], // a latin-ext kell az ő és ű betűkhöz
      fallbacks: ['Georgia', 'serif'], // amíg betölt, vagy ha nem tölt be
    },
  ],
  build: {
    format: 'file',
  },
  // Content Security Policy: a böngésző csak azt futtatja és tölti be, amit itt engedünk. XSS esetén egy
  // beinjektált <script> nem fut le, mert a hashe nincs a listában. Az Astro minden oldal szkriptjeinek és
  // stílusainak hashét kiszámolja, és egy <meta> elembe írja. A többi fejléc a public/_headers fájlban van.
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data:",
        "font-src 'self'",
        "connect-src 'self'",
        // a Turnstile robotellenőrzés egy iframe-ben fut a Cloudflare domainjéről
        'frame-src https://challenges.cloudflare.com',
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
      ],
      // a saját szkriptek hash alapján, a Turnstile szkriptje a Cloudflare domainjéről (csak ha kell, lusta betöltéssel)
      scriptDirective: {
        resources: ["'self'", 'https://challenges.cloudflare.com'],
      },
      styleDirective: {
        resources: [
          { resource: "'self'", kind: 'element' },
          // a kódrészletek színezése (Shiki) style="" attribútumot használ: csak ezt engedjük, <style> elemet nem
          { resource: "'unsafe-inline'", kind: 'attribute' },
        ],
      },
    },
  },
  // Fejlesztés közben az /api kéréseket a helyi Workernek (npm run dev:api, 8787-es port) adjuk tovább
  vite: {
    server: {
      proxy: { '/api': 'http://localhost:8787' },
    },
  },
});
