// @ts-check
import { defineConfig } from 'astro/config';

export default defineConfig({
  // Ha megvan a domain, ide kerül (kell az RSS-hez és a megosztási linkekhez)
  site: 'https://horvathpeter.dev',
  // Az oldalcímek perjel nélkül végződnek: /rolam, nem /rolam/
  trailingSlash: 'never',
  // Az Astro fejlesztői eszköztár (alul középen) kikapcsolása
  devToolbar: {
    enabled: false,
  },
  build: {
    format: 'file',
  },
});
