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
  // Fejlesztés közben az /api kéréseket a helyi Workernek (npm run dev:api, 8787-es port) adjuk tovább
  vite: {
    server: {
      proxy: { '/api': 'http://localhost:8787' },
    },
  },
});
