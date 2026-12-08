// Segédfüggvények a könyvhöz, hogy ne kelljen minden oldalon újraírni őket.
import { getCollection, type CollectionEntry } from 'astro:content';

export type Chapter = CollectionEntry<'konyv'>;

/** Az összes (nem piszkozat) fejezet, sorszám szerint növekvő sorrendben. */
export async function getChapters(): Promise<Chapter[]> {
  const chapters = await getCollection('konyv', ({ data }) => !data.draft);
  return chapters.sort((a, b) => a.data.number - b.data.number);
}

/** Becsült olvasási idő percben (kb. 230 szó / perc). */
export function readingTime(text: string | undefined): number {
  const words = (text ?? '').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 230));
}

/** Magyar dátumformátum: 2026. 11. 20. */
export function formatDate(date: Date): string {
  return date.toLocaleDateString('hu-HU', { year: 'numeric', month: '2-digit', day: '2-digit' });
}

/** Új-e a fejezet (az elmúlt 14 napban jelent meg). */
export function isNew(date: Date): boolean {
  const fourteenDays = 14 * 24 * 60 * 60 * 1000;
  return Date.now() - date.getTime() < fourteenDays;
}
