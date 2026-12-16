import { describe, expect, it } from 'vitest';
import { buildCoreBlockRegistry, composePageWithTemplate, renderBlocks, type Block, type FieldDefinition } from '@typeroll/shared';
import { blocksShowingFields, canShowFieldAutomatically, fieldsMissingFromTemplate, fieldsShownByTemplate, freeIdPrefix, insertBeforePageContent, newTemplateShowingFields } from '../../lib/content-type-field-display';

const fields: FieldDefinition[] = [
  { name: 'datum', label: 'Datum', type: 'date' },
  { name: 'plats', label: 'Plats', type: 'text' },
  { name: 'omslag', label: 'Omslag', type: 'image' },
  { name: 'beskrivning', label: 'Beskrivning', type: 'richtext' },
  { name: 'intern', label: 'Intern', type: 'text', rendered: false },
];

describe('content type fields on the page', () => {
  it('finds the fields a template shows through blocks and bindings', () => {
    const blocks: Block[] = [
      { id: 'img', type: 'template/page_featured_image', data: { field: 'omslag' } },
      { id: 'date', type: 'template/page_date', data: {} },
      { id: 'cols', type: 'core/columns', data: {}, slots: [[{ id: 'list', type: 'core/field_list', data: { fields: [{ field: 'plats' }] } }], [
        { id: 'btn', type: 'core/button', data: { href: '{{page.pdf_url}}', label: 'Ring {{ page.fields.phone }}' } },
      ]] },
    ];
    expect([...fieldsShownByTemplate(blocks)].sort()).toEqual(['date_published', 'omslag', 'pdf_url', 'phone', 'plats']);
    expect(fieldsMissingFromTemplate(fields, { blocks }).map(field => field.name)).toEqual(['datum', 'beskrivning']);
    // Page body only shows none of them; private fields are never listed.
    expect(fieldsMissingFromTemplate(fields, undefined).map(field => field.name)).toEqual(['datum', 'plats', 'omslag', 'beskrivning']);
    expect(canShowFieldAutomatically(fields[3]!)).toBe(false);
  });

  it('adds blocks for the missing fields just before the page content, and they render', () => {
    const template: Block[] = [
      { id: 'title', type: 'template/page_title', data: { level: 'h1' } },
      { id: 'cols', type: 'core/columns', data: {}, slots: [[{ id: 'body', type: 'template_content_slot', data: {} }], []] },
    ];
    const missing = fieldsMissingFromTemplate(fields, { blocks: template }).filter(canShowFieldAutomatically);
    const added = blocksShowingFields(missing, freeIdPrefix(template));
    expect(added).toEqual([
      { id: 'fields_omslag', type: 'template/page_featured_image', data: { field: 'omslag', width: 'wide' } },
      { id: 'fields_list', type: 'core/field_list', data: { fields: [{ field: 'datum' }, { field: 'plats' }], layout: 'stack' } },
    ]);
    const next = insertBeforePageContent(template, added);
    expect(next.map(block => block.id)).toEqual(['title', 'fields_omslag', 'fields_list', 'cols']);
    expect(insertBeforePageContent([{ id: 'title', type: 'template/page_title', data: {} }], added).map(block => block.id)).toEqual(['title', 'fields_omslag', 'fields_list']);
    expect(freeIdPrefix(next)).toBe('fields2');
    expect(fieldsMissingFromTemplate(fields, { blocks: next }).map(field => field.name)).toEqual(['beskrivning']);

    const html = renderBlocks(composePageWithTemplate(next, [{ id: 'p', type: 'core/paragraph', data: { text: 'Body' } }]), {
      registry: buildCoreBlockRegistry(),
      context: { page: { title: 'Vårstädning', language: 'sv', fields: { datum: '2027-04-12', plats: 'Ängsbacken' }, datum: '2027-04-12', plats: 'Ängsbacken' }, content_type: { fields }, site: { language: 'sv' } } as never,
    });
    expect(html).toContain('<dt>Plats</dt><dd>Ängsbacken</dd>');
    expect(html).toMatch(/<dt>Datum<\/dt><dd>12 apr\.? 2027<\/dd>/);
  });

  it('creates a template with the Page title, the page content and the fields', () => {
    const blocks = newTemplateShowingFields(fields.filter(canShowFieldAutomatically));
    expect(blocks.map(block => [block.id, block.type])).toEqual([
      ['breadcrumbs', 'template/page_breadcrumbs'], ['title', 'template/page_title'], ['body', 'template_content_slot'], ['fields_omslag', 'template/page_featured_image'], ['fields_list', 'core/field_list'],
    ]);
    const html = renderBlocks(composePageWithTemplate(blocks, [{ id: 'p', type: 'core/prose', data: { html: '<p>Body</p>' } }]), {
      registry: buildCoreBlockRegistry(),
      context: { page: { title: 'Vårstädning', language: 'sv', fields: { plats: 'Ängsbacken' }, plats: 'Ängsbacken' }, content_type: { fields }, site: { language: 'sv' } } as never,
    });
    expect(html).toMatch(/<h1[^>]*>Vårstädning<\/h1>/);
    expect(html.indexOf('Vårstädning')).toBeLessThan(html.indexOf('<p>Body</p>'));
    expect(html.indexOf('<p>Body</p>')).toBeLessThan(html.indexOf('<dt>Plats</dt>'));
  });
});
