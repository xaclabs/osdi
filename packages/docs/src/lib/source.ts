import { getCollection } from 'astro:content';
import { toFumadocsSource } from '@fumadocs/astro/source';
import { loader } from 'fumadocs-core/source';

const docs = await getCollection('docs');
const meta = await getCollection('meta');

export const source = loader({
  baseUrl: '/reference',
  source: toFumadocsSource(docs, meta),
});

export const referencePages = source.getPages();
export const hasCliReference = referencePages.some((page) => page.slugs[0] === 'cli');
