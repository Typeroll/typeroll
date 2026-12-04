import { describe, expect, it } from 'vitest';
import { createPageSource, type ContentType, type Page } from '../index.js';

const types: ContentType[] = [{ id: 'advisor', name: 'advisor', label_singular: 'Advisor', label_plural: 'Advisors', fields: [], route_template: '/advisors/{slug}' } as unknown as ContentType];
const page = (id: string, status: Page['status']) => ({ id, slug: id, title: id, status, content_type: 'advisor', blocks: [] }) as unknown as Page;
const pages = [page('published', 'published'), page('draft', 'draft'), page('archived', 'archived' as Page['status'])];

describe('lists in a preview', () => {
  it('show published records only, as a publication does', () => {
    expect(createPageSource(types, pages)({ content_type: 'advisor' }).map(row => row.id)).toEqual(['published']);
  });

  it('show drafts too when the preview asks for it, never other states', () => {
    const ids = createPageSource(types, pages, 'ignore', { includeDrafts: true })({ content_type: 'advisor' }).map(row => row.id);
    expect(ids.sort()).toEqual(['draft', 'published']);
  });
});
