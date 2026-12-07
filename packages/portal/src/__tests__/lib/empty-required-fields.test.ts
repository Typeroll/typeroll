// Blocks published with a required field empty (an Image or Audio block
// without a file, a Button without a link, a Form block without a form) are
// listed from the block types' field definitions, with the page and block
// named and a link to the editor. They warn; nothing blocks the publication.
import { describe, expect, it } from 'vitest';
import type { Block } from '@typeroll/shared';
import {
  emptyRequiredFieldFindings, emptyRequiredFieldHref, emptyRequiredFieldLine, emptyRequiredFieldLinks, publicationEmptyFields, publicationEmptyFieldWarnings,
} from '../../lib/publishing/empty-required-fields';

const page = (id: string, blocks: Block[], extra: Record<string, unknown> = {}) => ({ id, title: id[0]!.toUpperCase() + id.slice(1), path: `/${id}/`, status: 'published', content_mode: 'blocks', blocks, ...extra });

describe('emptyRequiredFieldFindings', () => {
  it('finds core media, button and form blocks without their required value', () => {
    // Video sources (several sizes) render from render version 14.
    const found = emptyRequiredFieldFindings({ settings: { render_version: 30 }, pages: [page('about', [
      { id: 'img', type: 'core/image', data: { src: '' } },
      { id: 'audio', type: 'core/audio', data: { title: 'Podcast' } },
      { id: 'btn', type: 'core/button', data: { label: 'Book now' } },
      { id: 'form', type: 'core/form', data: {} },
      { id: 'video', type: 'core/video', data: { source: 'url', video_url: ' ', sources: [{ src: '', width: 640 }] } },
      { id: 'ok-img', type: 'core/image', data: { src: 'https://media.example.test/a.jpg' } },
      { id: 'ok-video', type: 'core/video', data: { source: 'url', sources: [{ src: 'https://media.example.test/a.mp4', width: 640 }] } },
    ])] });
    expect(found.map(entry => [entry.block_id, entry.field])).toEqual([
      ['img', 'src'], ['audio', 'src'], ['btn', 'href'], ['form', 'form_id'], ['video', 'video_url'],
    ]);
    expect(found[2]).toMatchObject({ kind: 'page', id: 'about', label: 'About', path: '/about/', block_type: 'core/button', block_label: 'Button "Book now"', field_label: 'Link to' });
    expect(emptyRequiredFieldLine(found[2]!)).toBe('About (/about/): the Button block "Book now" has no "Link to"');
    expect(emptyRequiredFieldLine(found[0]!)).toBe('About (/about/): the Image block has no "Image"');
  });

  it('names a record at its content type address and leaves out a record without its own page', () => {
    const button = { id: 'b1', type: 'core/button', data: { label: 'Read' } } as Block;
    const news = { id: 'news', name: 'News', route_template: '/news/{slug}', fields: [] };
    const found = emptyRequiredFieldFindings({
      contentTypes: [news],
      pages: [
        { ...page('post', [button]), path: undefined, slug: 'my-post', content_type: 'news' },
        { ...page('hidden', [{ ...button, id: 'b2' }]), path: undefined, slug: 'hidden', content_type: 'news', own_page: false },
      ],
    });
    expect(found.map(item => item.path)).toEqual(['/news/my-post', undefined]);
  });

  it('looks inside containers and slots, and counts a default as a value', () => {
    const found = emptyRequiredFieldFindings({ pages: [page('home', [
      { id: 'cols', type: 'core/columns', data: {}, slots: [[{ id: 'deep', type: 'core/button', data: {} }], []] },
      { id: 'group', type: 'core/group', data: {}, children: [{ id: 'inner', type: 'core/image', data: {} }] },
    ])] });
    // The button's text has a default ("Learn more"); only its link is empty.
    expect(found.map(entry => `${entry.block_id}.${entry.field}`)).toEqual(['deep.href', 'inner.src']);
  });

  it('checks published global blocks and page templates, and skips drafts and HTML pages', () => {
    const button: Block = { id: 'cta', type: 'core/button', data: { label: 'Read more' } };
    const found = emptyRequiredFieldFindings({
      pages: [page('draft', [button], { status: 'draft' }), page('html', [button], { content_mode: 'html' }), page('hidden', [button], { status: 'unlisted' })],
      partials: [{ id: 'footer', name: 'Footer', kind: 'footer', status: 'published', content_mode: 'blocks', blocks: [button] },
        { id: 'promo', name: 'Promo', kind: 'free', status: 'draft', content_mode: 'blocks', blocks: [button] }],
      pageTemplates: [{ id: 'campaign', label: 'Campaign', status: 'published', blocks: [button, { id: 'slot', type: 'template_content_slot', data: {} }] },
        { id: 'old', label: 'Old', status: 'draft', blocks: [button] }],
    });
    expect(found.map(entry => `${entry.kind}:${entry.id}`)).toEqual(['page:hidden', 'global_block:footer', 'page_template:campaign']);
    expect(emptyRequiredFieldHref('s 1', found[0]!)).toBe('/app/sites/s%201/pages/hidden?block=cta');
    expect(emptyRequiredFieldHref('s', found[1]!)).toBe('/app/sites/s/partials/footer?block=cta');
    expect(emptyRequiredFieldHref('s', found[2]!)).toBe('/app/sites/s/templates/campaign?block=cta');
    expect(emptyRequiredFieldLine(found[2]!)).toBe('Page template Campaign: the Button block "Read more" has no "Link to"');
  });

  it('reads the site\'s own block types generically, including required list item fields', () => {
    const blockTypes = [{ id: 'team_card', label: 'Team card', schema: [
      { name: 'photo', type: 'image', label: 'Photo', required: true },
      { name: 'role', type: 'text', label: 'Role', required: true, default: 'Staff' },
      { name: 'links', type: 'array', label: 'Links', fields: [{ name: 'href', type: 'url', label: 'Address', required: true }] },
      { name: 'note', type: 'text', label: 'Note' },
    ] }];
    const found = emptyRequiredFieldFindings({ blockTypes, pages: [page('team', [
      { id: 'ada', type: 'team_card', data: { links: [{ href: 'https://example.test' }, { href: '' }] } },
    ])] });
    expect(found.map(entry => [entry.field, entry.field_label])).toEqual([['photo', 'Photo'], ['links[1].href', 'Address (Links, item 2)']]);
  });

  it('ignores fields the site\'s render version does not render, blocks hidden everywhere and checks other warnings cover', () => {
    const blockTypes = [{ id: 'later', label: 'Later', schema: [{ name: 'x', type: 'text', label: 'X', required: true, min_render_version: 99 }] }];
    const found = emptyRequiredFieldFindings({ blockTypes, settings: { render_version: 15 }, pages: [page('p', [
      { id: 'later', type: 'later', data: {} },
      { id: 'hidden', type: 'core/button', data: {}, hidden_on: ['mobile', 'tablet', 'laptop', 'desktop', 'wide'] as never },
      { id: 'field', type: 'core/site_field', data: {} },
      { id: 'snippet', type: 'core/snippet', data: {} },
      { id: 'unknown', type: 'gone/type', data: {} },
    ])] });
    expect(found).toEqual([]);
  });
});

describe('publicationEmptyFieldWarnings', () => {
  it('is one plain warning naming the first places, or nothing', () => {
    expect(publicationEmptyFieldWarnings({ pages: [page('about', [{ id: 'b', type: 'core/button', data: { href: '/contact/' } }])] })).toEqual([]);
    const blocks: Block[] = Array.from({ length: 6 }, (_, index) => ({ id: `a${index}`, type: 'core/audio', data: {} }));
    const [warning] = publicationEmptyFieldWarnings({ pages: [page('about', blocks)] });
    expect(warning).toMatch(/^6 blocks have a required field left empty and are published without it \(About \(\/about\/\): the Audio block has no "Audio file \(MP3, M4A, OGG\)"; /);
    expect(warning).toMatch(/; …\)\. Fill in the field or remove the block\.$/);
  });
});

describe('publicationEmptyFields', () => {
  it('records each block on the job next to the warning, with editor links for the portal', () => {
    const result = publicationEmptyFields({ pages: [page('about', [{ id: 'f', type: 'core/form', data: {} }])] });
    expect(result.warnings).toHaveLength(1);
    expect(result.job.empty_required_fields).toEqual([expect.objectContaining({ kind: 'page', id: 'about', block_id: 'f', field: 'form_id', field_label: 'Form' })]);
    expect(emptyRequiredFieldLinks('s', result.job.empty_required_fields)).toEqual({
      items: [{ text: 'About (/about/): the Form block has no "Form"', href: '/app/sites/s/pages/about?block=f' }], more: 0,
    });
    expect(publicationEmptyFields({ pages: [] })).toEqual({ warnings: [], job: {} });
  });
});
