// Server render of the site's "Categories and tags" screen, a content type
// field's taxonomy link and their helpers. The taxonomy routes themselves are
// covered in the lib tests.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ContentType } from '@typeroll/shared';
import TaxonomiesScreen from '../../components/TaxonomiesScreen';
import FieldTaxonomyLink from '../../components/FieldTaxonomyLink';
import ContentTypeEditor from '../../components/ContentTypeEditor';
import { fieldLinkUrl, redirectText, taxonomiesUrl, taxonomyScreenHref, type TaxonomyView } from '../../components/taxonomy-ui';

const topics: TaxonomyView = {
  id: 'topics', label: 'Topics', archive_path: '/topics/{term}/',
  fields: [{ content_type: 'news', field: 'category', multiple: false, content_type_label: 'News', field_label: 'Category' }, { content_type: 'event', field: 'topic', multiple: false }],
  terms: [{ id: 'sport', label: 'Sport', slug: 'sport', usage: 2 }, { id: 'culture', label: 'Culture', slug: 'culture', usage: 0 }],
};
const tags: TaxonomyView = { id: 'tags', label: 'Tags', archive_path: '/tags/{term}/', fields: [], terms: [] };

const news: ContentType = {
  id: 'news', name: 'news', label_singular: 'News item', label_plural: 'News', route_template: '/news/{slug}', created_at: '2026-12-01T00:00:00.000Z',
  fields: [
    { name: 'category', type: 'select', label: 'Category', options: ['sport', 'culture'], option_labels: ['Sport', 'Culture'], taxonomy: 'topics' },
    { name: 'mood', type: 'select', label: 'Mood', options: ['happy', 'sad'] },
  ],
};

describe('taxonomy routes and texts', () => {
  it('addresses the site taxonomy routes and the screen', () => {
    expect(taxonomiesUrl('site')).toBe('/api/sites/site/taxonomies');
    expect(fieldLinkUrl('site', 'topics', 'news', 'category')).toBe('/api/sites/site/taxonomies/topics/fields/news/category');
    expect(taxonomyScreenHref('site', 'topics')).toBe('/app/sites/site/taxonomies?taxonomy=topics');
  });

  it('says which redirects were written and which were not', () => {
    expect(redirectText([
      { from_path: '/topics/sport', to_path: '/news/', action: 'created' },
      { from_path: '/topics/sport/page/*', to_path: '/news/', action: 'created' },
    ])).toBe('Redirected /topics/sport → /news/.');
    expect(redirectText([{ from_path: '/topics/sport', to_path: '', action: 'skipped', reason: 'nothing to redirect to' }])).toBe('No redirect from /topics/sport (nothing to redirect to).');
    expect(redirectText(undefined)).toBe('');
  });
});

describe('TaxonomiesScreen', () => {
  it('lists each taxonomy with its address, terms and fields, and offers to create one', () => {
    const html = renderToString(createElement(TaxonomiesScreen, { siteId: 'site', initialTaxonomies: [topics, tags] }));
    expect(html).toContain('Categories and tags (2)');
    expect(html).toContain('/topics/{term}/ · 2 terms');
    // Names people know, the id as the hover title; a link without labels falls back to the ids.
    expect(html).toContain('title="news.category">News › Category</span>');
    expect(html).toContain('title="event.topic">event › topic</span>');
    expect(html).toContain('No field uses it yet.');
    expect(html).toContain('New taxonomy');
    expect(html).not.toMatch(/<style>[^<]*&gt;/);
  });

  it('leaves the create form out for viewers', () => {
    const html = renderToString(createElement(TaxonomiesScreen, { siteId: 'site', initialTaxonomies: [topics], canEdit: false }));
    expect(html).not.toContain('New taxonomy');
  });

  it('opens the taxonomy named in the address', () => {
    const html = renderToString(createElement(TaxonomiesScreen, { siteId: 'site', initialTaxonomies: [topics], initialSelected: 'topics' }));
    expect(html).toContain('All categories and tags');
    expect(html).not.toContain('New taxonomy');
  });
});

describe('FieldTaxonomyLink', () => {
  it('shows a linked field with a link to its terms and Unlink', () => {
    const html = renderToString(createElement(FieldTaxonomyLink, { siteId: 'site', type: news, field: news.fields[0]!, onChanged: () => {} }));
    expect(html).toContain('Linked to <strong>topics</strong>');
    expect(html).toContain('href="/app/sites/site/taxonomies?taxonomy=topics"');
    expect(html).toContain('Unlink');
  });

  it('offers to link or convert a plain choice field', () => {
    const html = renderToString(createElement(FieldTaxonomyLink, { siteId: 'site', type: news, field: news.fields[1]!, onChanged: () => {} }));
    expect(html).toContain('Link to an existing taxonomy…');
    expect(html).toContain('Manage these choices as categories…');
  });

  it('hides the choices of a linked field in the content type editor', () => {
    const html = renderToString(createElement(ContentTypeEditor, { siteId: 'site', contentType: news, templates: [] }));
    expect(html.match(/Choices, one per line/g)).toHaveLength(1);
    expect(html).toContain('Linked to <strong>topics</strong>');
    expect(html).toContain('Link to an existing taxonomy…');
  });
});

describe('portal source', () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
  it('links the screen from the site navigation', () => {
    expect(fs.readFileSync(path.join(root, 'layouts/AppLayout.astro'), 'utf8')).toContain("siteLink('/taxonomies', 'Categories and tags'");
  });
  it('no longer calls the per-field taxonomy routes', () => {
    for (const file of fs.readdirSync(path.join(root, 'components')).filter(name => /\.(tsx?|astro)$/.test(name)))
      expect(fs.readFileSync(path.join(root, 'components', file), 'utf8'), file).not.toMatch(/content-types\/[^`'"]*\/taxonomies\//);
  });
});
