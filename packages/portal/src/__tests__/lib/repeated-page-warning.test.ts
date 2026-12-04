import { describe, expect, it } from 'vitest';
import type { Block, ContentType, Page } from '@typeroll/shared';
import { repeatedPageWarning } from '../../lib/missing-template';

const blocks = (...types: string[]) => types.map((type, index) => ({ id: `b${index}`, type, data: {} })) as Block[];
const page = (path: string, body: Block[], extra: Partial<Page> = {}) => ({ id: path, title: path, slug: path, path, content_mode: 'blocks', status: 'draft', blocks: body, ...extra }) as Page;
const type = (id: string, extra: Partial<ContentType> = {}) => ({ id, name: id, ...extra }) as ContentType;
const ask = (subject: Page, others: Page[], kind = type('page')) => repeatedPageWarning(subject, kind, others, item => item.path ?? null);

describe('repeated page warning', () => {
  it('asks at the third ordinary page in one folder', () => {
    const others = [page('/events/a', blocks('core/heading'))];
    expect(ask(page('/events/b', blocks('core/prose')), others)).toBeNull();
    others.push(page('/events/b', blocks('core/prose')));
    const found = ask(page('/events/c', blocks('core/image')), others);
    expect(found).toMatchObject({ code: 'repeated_page_without_type', similar_page_ids: ['/events/a', '/events/b'] });
    expect(found!.message).toContain('/events/');
  });
  it('asks at the fourth ordinary page with one layout, in any folder', () => {
    const layout = blocks('core/heading', 'core/image', 'core/prose');
    const others = ['/a', '/b'].map(path => page(path, layout));
    expect(ask(page('/c', layout), others)).toBeNull();
    others.push(page('/c', [...layout, ...blocks('core/prose')]));
    expect(ask(page('/d', layout), others)?.code).toBe('repeated_page_without_type');
  });
  it('is quiet for different top-level pages, templates and HTML pages', () => {
    const others = ['/a', '/b', '/c', '/d'].map((path, index) => page(path, blocks('core/hero', index % 2 ? 'core/grid' : 'core/prose', `x/${index}`)));
    expect(ask(page('/e', blocks('core/hero', 'core/form', 'core/prose')), others)).toBeNull();
    const series = ['/e/a', '/e/b'].map(path => page(path, blocks('core/prose')));
    expect(ask(page('/e/c', blocks('core/prose'), { template: 'event' }), series)).toBeNull();
    expect(ask(page('/e/c', blocks('core/prose'), { content_mode: 'html' }), series)).toBeNull();
    expect(ask(page('/e/c', blocks('core/prose')), series.map(item => ({ ...item, template: 'event' })))).toBeNull();
  });
  it('asks for a template at the third page of another type', () => {
    const layout = blocks('core/heading', 'core/image', 'core/prose');
    const others = ['/x/a', '/x/b'].map(path => page(path, layout, { content_type: 'event' }));
    const subject = page('/x/c', layout, { content_type: 'event' });
    expect(ask(subject, others, type('event'))?.code).toBe('repeated_layout_without_template');
    expect(ask(subject, others, type('event', { template: 'event' }))).toBeNull();
  });
});
