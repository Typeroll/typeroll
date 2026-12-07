import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import ContentTypeEditor from '../../components/ContentTypeEditor';
import {
  CONTENT_TYPE_ID_INPUT_PATTERN, CONTENT_TYPE_ID_PATTERN, FIELD_ID_INPUT_PATTERN, FIELD_TYPE_OPTIONS,
  contentTypeIdError, contentTypeIdFrom, fieldIdError, fieldIdFrom, fieldIndexOfError, suggestedRoute,
} from '../../components/content-type-editor-model';

describe('content type form suggestions', () => {
  it('makes the ID from the name and the URL pattern from the plural name', () => {
    expect(contentTypeIdFrom('Nyhet ÅÄ')).toBe('nyhet-aa');
    expect(contentTypeIdFrom('2026 events')).toBe('type-2026-events');
    expect(contentTypeIdFrom('')).toBe('');
    expect(suggestedRoute('Nyheter')).toBe('/nyheter/{slug}');
    expect(suggestedRoute('')).toBe('/{slug}');
    expect(fieldIdFrom('Cover image')).toBe('cover_image');
    expect(fieldIdFrom('Omslagsbild')).toBe('omslagsbild');
    expect(fieldIdFrom('Title')).toBe('title_field');
  });

  it('checks IDs like the server and explains what is wrong', () => {
    expect(contentTypeIdError('nyhet-aa')).toBeNull();
    expect(contentTypeIdError('Nyhet ÅÄ')).toContain('lowercase');
    expect(fieldIdError('cover_image')).toBeNull();
    expect(fieldIdError('slug')).toContain('built-in');
  });

  it('uses input patterns that browsers accept with the v flag and match the server rule', () => {
    const id = new RegExp(`^(?:${CONTENT_TYPE_ID_INPUT_PATTERN})$`, 'v');
    for (const value of ['article', 'news-post', 'a_b', 'Nyhet ÅÄ', '1x', 'x'.repeat(64)]) expect(id.test(value)).toBe(CONTENT_TYPE_ID_PATTERN.test(value));
    expect(new RegExp(`^(?:${FIELD_ID_INPUT_PATTERN})$`, 'v').test('cover_image')).toBe(true);
  });

  it('names field types for people and finds the field a server error is about', () => {
    expect(FIELD_TYPE_OPTIONS.find(option => option.value === 'page_ref_list')?.label).toBe('Links to several pages');
    expect(fieldIndexOfError('fields[1]: use a lowercase field name starting with a letter', ['a', ''])).toBe(1);
    expect(fieldIndexOfError('cover: duplicate field name', ['title_x', 'cover'])).toBe(1);
    expect(fieldIndexOfError('Singular and plural labels are required', ['cover'])).toBe(-1);
  });
});

it('server-renders its styles without entities that break CSS and hydration', () => {
  const html = renderToString(createElement(ContentTypeEditor, { siteId: 'site', templates: [] }));
  const css = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)].map(match => match[1]).find(text => text.includes('.content-type-editor'));
  expect(css).toContain('.content-type-editor > label');
  expect(css).not.toMatch(/&(?:gt|lt|quot|amp);|&#(?:x27|39);/);
  // The name comes first; the technical ID follows it.
  expect(html.indexOf('Singular name')).toBeLessThan(html.indexOf('Content type ID'));
});
