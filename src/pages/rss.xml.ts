// RSS feed: az olvasók ezzel feliratkozhatnak, és értesülnek az új fejezetekről.
// A build során ebből egy /rss.xml fájl lesz.
import rss from '@astrojs/rss';
import type { APIContext } from 'astro';
import { BOOK } from '../consts';
import { getChapters } from '../lib/konyv';

export async function GET(context: APIContext) {
  const chapters = await getChapters();

  return rss({
    title: BOOK.title,
    description: BOOK.description,
    site: context.site ?? 'https://example.com', // az astro.config.mjs "site" értéke
    items: chapters
      .slice()
      .reverse() // a legújabb legyen elöl
      .map((ch) => ({
        title: `Chapter ${ch.data.number}: ${ch.data.title}`,
        pubDate: ch.data.date,
        link: `/konyv/${ch.id}`,
      })),
    customData: `<language>${BOOK.lang}</language>`,
    trailingSlash: false, // /konyv/01-... (perjel nélkül, mint az oldalon)
  });
}
