// Segédfüggvények a projektekhez.
import { getCollection, type CollectionEntry } from 'astro:content';

export type Project = CollectionEntry<'projektek'>;

/** Az összes (nem piszkozat) projekt, az "order" mező szerint rendezve. */
export async function getProjects(): Promise<Project[]> {
  const projects = await getCollection('projektek', ({ data }) => !data.draft);
  return projects.sort((a, b) => a.data.order - b.data.order);
}
