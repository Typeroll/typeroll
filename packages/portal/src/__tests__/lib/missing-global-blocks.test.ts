import { describe, expect, it } from 'vitest';
import { assertContentExportable, publicationGlobalBlockWarnings } from '../../lib/publishing/content-preflight';

const reference = (id: string) => [{ id: 'one', type: 'core/container', data: {}, children: [{ id: 'two', type: 'core/global_block', data: { global_block_id: id } }] }];
const page = (extra: Record<string, unknown> = {}) => ({ id: 'home', status: 'published', content_mode: 'blocks', blocks: reference('quote'), ...extra });
const partial = (id: string, extra: Record<string, unknown> = {}) => ({ id, kind: 'free', status: 'published', content_mode: 'blocks', blocks: [], ...extra });
const content = (extra: Record<string, unknown> = {}) => ({ pages: [page()], partials: [partial('quote')], pageTemplates: [], blockTypes: [], contentTypes: [], ...extra }) as Parameters<typeof assertContentExportable>[0];

describe('references to global blocks before publishing', () => {
  it('lets existing blocks through and stops a page that shows one that does not exist', () => {
    expect(() => assertContentExportable(content())).not.toThrow();
    expect(() => assertContentExportable(content({ partials: [] }))).toThrow(/pages\/home shows the global block "quote"/);
  });
  it('names every place in one message', () => {
    const pages = [page(), page({ id: 'about', blocks: reference('team') })];
    expect(() => assertContentExportable(content({ pages, partials: [] }))).toThrow(/pages\/home .*"quote".*pages\/about .*"team"/);
  });
  it('ignores drafts of pages and unused templates', () => {
    const template = { id: 'unused', status: 'published', blocks: reference('gone') };
    expect(() => assertContentExportable(content({ pages: [page({ status: 'draft' })], partials: [], pageTemplates: [template] }))).not.toThrow();
  });
  it('checks nested blocks, used templates, and includes in HTML', () => {
    const nested = partial('quote', { blocks: reference('gone') });
    expect(() => assertContentExportable(content({ partials: [nested] }))).toThrow(/partials\/quote shows the global block "gone"/);
    const template = { id: 'layout', status: 'published', blocks: reference('gone') };
    expect(() => assertContentExportable(content({ pages: [page({ template: 'layout' })], pageTemplates: [template] }))).toThrow(/page_templates\/layout shows/);
    const html = page({ content_mode: 'html', blocks: undefined, html_content: '<x-include name="gone" />' });
    expect(() => assertContentExportable(content({ pages: [html] }))).toThrow(/pages\/home shows the global block "gone"/);
    const header = { id: 'header', kind: 'header', status: 'published', content_mode: 'html', html_content: '<x-include name="gone" />' };
    expect(() => assertContentExportable(content({ partials: [partial('quote'), header] }))).toThrow(/partials\/header shows/);
  });
  it('only warns about a block that exists as a draft', () => {
    const partials = [partial('quote', { status: 'draft' })];
    expect(() => assertContentExportable(content({ partials }))).not.toThrow();
    expect(publicationGlobalBlockWarnings({ pages: [page()], partials })).toEqual([expect.stringContaining('"quote", which is not published')]);
    expect(publicationGlobalBlockWarnings({ pages: [page()], partials: [partial('quote')] })).toEqual([]);
  });
});

describe('repeaters before publishing', () => {
  const list = (data: Record<string, unknown>, children?: unknown[]) => [{ id: 'list', type: 'core/repeater', data, ...(children ? { children } : {}) }];
  it('publishes a repeater whose children are its item template, as the preview renders it', () => {
    const children = [{ id: 'title', type: 'core/heading', data: { text: '{{item.title}}' } }];
    expect(() => assertContentExportable(content({ pages: [page({ blocks: list({ source_type: 'static', items: [{ title: 'One' }] }, children) })] }))).not.toThrow();
  });
  it('still stops a repeater without an item block or children', () => {
    expect(() => assertContentExportable(content({ pages: [page({ blocks: list({ source_type: 'static', items: [] }) })] }))).toThrow(/item_block: Referenced block type is missing/);
    expect(() => assertContentExportable(content({ pages: [page({ blocks: list({ item_block: 'site/gone' }, [{ id: 'x', type: 'core/prose', data: {} }]) })] }))).toThrow(/Referenced block type is missing/);
  });
});
