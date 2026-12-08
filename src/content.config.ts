// Tartalomgyűjtemények: itt írjuk elő, milyen adatnak KELL lennie
// a Markdown fájlok elején (a --- jelek közötti részben).
// Ha egy fejezetből hiányzik pl. a "number", a build hibát ad.
import { defineCollection } from 'astro:content';
import { glob } from 'astro/loaders';
import { z } from 'astro/zod';

const konyv = defineCollection({
  // Az összes .md fájl a src/content/konyv mappából.
  // Az azonosító (id) a fájlnév kiterjesztés nélkül: "01-a-place-worth-keeping"
  loader: glob({ pattern: '**/*.md', base: './src/content/konyv' }),
  schema: z.object({
    title: z.string(),                 // a fejezet címe
    number: z.number().int().positive(), // a fejezet sorszáma
    date: z.coerce.date(),             // megjelenés dátuma (2026-11-20 formában)
    royalroad: z.url().optional(),     // a fejezet Royal Road linkje (nem kötelező)
    draft: z.boolean().default(false), // ha true, nem jelenik meg az oldalon
  }),
});

const projektek = defineCollection({
  loader: glob({ pattern: '**/*.md', base: './src/content/projektek' }),
  // Az image() segítségével a borítókép útvonalát is ellenőrzi és optimalizálja
  schema: ({ image }) =>
    z.object({
      title: z.string(),                   // a projekt neve
      summary: z.string(),                 // 1-2 mondatos leírás a kártyára
      tags: z.array(z.string()),           // technológiák: ['Python', 'NetworkX']
      status: z.enum(['kész', 'fejlesztés alatt']).default('kész'),
      github: z.url().optional(),          // GitHub repó linkje
      demo: z.url().optional(),            // élő demó linkje
      cover: image().optional(),           // borítókép (src/assets/... útvonal)
      order: z.number().default(100),      // sorrend a listában (kisebb = előrébb)
      draft: z.boolean().default(false),   // ha true, nem jelenik meg
    }),
});

export const collections = { konyv, projektek };
