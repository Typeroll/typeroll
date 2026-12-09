// Visitor filters, date conditions and hiding the section of an empty list.
import { Window } from 'happy-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildCoreBlockRegistry, collectBlockAssets, createPageSource, dateInstant, LIST_VIEW_RUNTIME, renderBlocks, type Block, type ContentType, type Page } from '../index.js';

const registry = buildCoreBlockRegistry();
const now = new Date('2026-12-03T11:00:00Z'); // 12:00 in Stockholm
const type = (id: string, fields: ContentType['fields']): ContentType => ({ id, name: id, label_singular: id, label_plural: id, fields, route_template: `/${id}/{slug}`, created_at: '2026-01-01T00:00:00Z' });
const page = (id: string, content_type: string, title: string, fields: Record<string, unknown> = {}, status = 'published') =>
  ({ id, content_type, title, slug: id, status, fields, created_at: '2026-01-01T00:00:00Z' }) as unknown as Page;
const types = [
  type('area', []),
  type('coworker', [{ name: 'areas', type: 'page_ref_list', label: 'Areas', ref_content_type: 'area' }, { name: 'team', type: 'text', label: 'Team' }] as ContentType['fields']),
  type('event', [{ name: 'starts', type: 'datetime', label: 'Starts' }, { name: 'ends', type: 'datetime', label: 'Ends' }, { name: 'city', type: 'text', label: 'City' }] as ContentType['fields']),
];
const pages = [
  page('skane', 'area', 'Skåne'), page('ostergotland', 'area', 'Östergötland'), page('dold', 'area', 'Dold', {}, 'draft'),
  page('anna', 'coworker', 'Anna', { areas: ['skane', 'ostergotland'], team: 'Sälj' }),
  page('bo', 'coworker', 'Bo', { areas: ['skane', 'dold'], team: 'Ekonomi' }),
  page('cim', 'coworker', 'Cim', { areas: [], team: 'Sälj' }),
  page('gone', 'event', 'Gone', { starts: '2026-12-01T18:00', city: 'Malmö' }),
  page('today', 'event', 'Today', { starts: '2026-12-03', city: 'Malmö' }),
  page('running', 'event', 'Running', { starts: '2026-12-03T10:00', ends: '2026-12-03T16:00', city: 'Lund' }),
  page('later', 'event', 'Later', { starts: '2026-12-20T18:00', city: 'Lund' }),
  page('undated', 'event', 'Undated'),
];
const options = (extra: Record<string, unknown> = {}) => ({ registry, renderVersion: 22, now, pageSource: createPageSource(types, pages), context: { site: { language: 'sv' }, page: { language: 'sv' } }, ...extra }) as never;
const list = (data: Record<string, unknown>): Block => ({ id: 'list', type: 'core/page_list', data: { sort_by: '', ...data } });
const coworkers = (extra: Record<string, unknown> = {}) => list({ content_type: 'coworker', visitor_filters: [{ field: 'areas', label: 'Län' }, { field: 'team', label: 'Team', control: 'buttons' }], ...extra });
const events = (extra: Record<string, unknown> = {}) => list({ content_type: 'event', date_condition: 'upcoming', date_start_field: 'starts', date_end_field: 'ends', ...extra });

const windows: Window[] = [];
function browser(html: string, at = now.getTime(), address = 'https://example.test/personal/') {
  const clock = { now: at };
  // The runtime runs in this realm, so its clock is the test's.
  vi.spyOn(Date, 'now').mockImplementation(() => clock.now);
  const opened = new Window({ url: address });
  windows.push(opened);
  const window = opened as unknown as globalThis.Window & typeof globalThis;
  window.document.body.innerHTML = html;
  new Function('document', 'window', 'location', 'history', 'CustomEvent', 'URL', 'setTimeout', 'clearTimeout', LIST_VIEW_RUNTIME)(
    window.document, window, window.location, window.history, window.CustomEvent, window.URL, () => 0, () => {});
  const visible = () => [...window.document.querySelectorAll<HTMLElement>('[data-tr-item]')].filter(item => !item.hidden).map(item => item.dataset.trItem);
  return { window, document: window.document, clock, visible, refresh: () => window.document.dispatchEvent(new window.Event('visibilitychange')) };
}
const shown = (html: string) => [...html.matchAll(/<[a-z]+[^>]*\sdata-tr-item="([^"]+)"([^>]*)>/g)].filter(match => !/\shidden(?=[\s>]|$)/.test(match[2]!)).map(match => match[1]);

afterEach(async () => { vi.restoreAllMocks(); for (const opened of windows.splice(0)) await opened.happyDOM.close(); });

describe('visitor filters', () => {
  it('list the values of the records, with titles of referenced public pages', () => {
    const html = renderBlocks([coworkers()], options());
    expect(shown(html)).toHaveLength(3);
    expect(html).toContain('<select data-tr-filter="0" autocomplete="off"><option value="">Alla</option><option value="skane">Skåne</option><option value="ostergotland">Östergötland</option></select>');
    expect(html).toContain('data-value="Ekonomi" aria-pressed="false">Ekonomi</button>');
    expect(html).not.toMatch(/Dold|"dold"/);
    expect(html).toContain('<div class="tr-list-filters" hidden>');
  });
  it('leave a list without settings unchanged and ship nothing', () => {
    const plain = list({ content_type: 'coworker' });
    expect(renderBlocks([plain], options())).not.toContain('data-tr-');
    expect(collectBlockAssets([plain], registry, { renderVersion: 22 }).js).not.toContain('typeroll:list-filter');
    const assets = collectBlockAssets([coworkers()], registry, { renderVersion: 22 });
    expect(assets.js).toContain('typeroll:list-filter');
    expect(assets.css).toContain('.tr-list-filters');
  });
  it('do nothing on a paginated list', () => {
    expect(renderBlocks([coworkers({ paginate: 2 })], options())).not.toContain('data-tr-filter');
  });
  it('combine in the browser and say when nothing matches', () => {
    const { document, window, visible } = browser(renderBlocks([coworkers()], options()));
    expect(document.querySelector<HTMLElement>('.tr-list-filters')!.hidden).toBe(false);
    const select = document.querySelector('select')!;
    select.value = 'ostergotland';
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(visible()).toEqual(['anna']);
    expect(window.location.search).toBe('?areas=ostergotland');
    document.querySelector<HTMLButtonElement>('[data-value="Ekonomi"]')!.click();
    expect(visible()).toEqual([]);
    expect(document.querySelector<HTMLElement>('.tr-list-no-matches > span')!.hidden).toBe(false);
    document.querySelector<HTMLButtonElement>('button[data-value=""]')!.click();
    expect(visible()).toEqual(['anna']);
    expect(document.querySelector('button[data-value=""]')!.getAttribute('aria-pressed')).toBe('true');
  });
  it('read as no choice when the sanitizer has dropped the empty value', () => {
    const { document, window, visible } = browser(renderBlocks([coworkers()], options()).replace('<option value="">', '<option>'));
    const select = document.querySelector('select')!;
    expect(select.selectedIndex).toBe(0);
    for (const value of ['ostergotland', '']) { select.value = value; select.dispatchEvent(new window.Event('change', { bubbles: true })); }
    expect(visible()).toHaveLength(3);
    expect(select.selectedIndex).toBe(0);
  });
  it('start from the page address and ignore a value the list does not have', () => {
    const html = renderBlocks([coworkers()], options());
    expect(browser(html, now.getTime(), 'https://example.test/?areas=ostergotland').visible()).toEqual(['anna']);
    expect(browser(html, now.getTime(), 'https://example.test/?areas=__proto__').visible()).toHaveLength(3);
  });
  it('can be driven by the site\'s own control', () => {
    const { document, window, visible } = browser(renderBlocks([coworkers()], options()));
    const changes: unknown[] = [];
    document.addEventListener('typeroll:list-change', event => changes.push((event as CustomEvent).detail));
    document.dispatchEvent(new window.CustomEvent('typeroll:list-filter', { detail: { field: 'areas', value: 'ostergotland' } }));
    expect(visible()).toEqual(['anna']);
    expect(changes).toEqual([{ list: 'list', choices: { areas: 'ostergotland' }, visible: 1 }]);
  });
  it('take a button style', () => {
    expect(renderBlocks([coworkers({ filter_button_style_id: 'button-secondary' })], options())).toContain('class="tr-list-filter-button s-button-secondary"');
    expect(renderBlocks([coworkers({ filter_button_style_id: '"><x' })], options())).not.toContain('<x');
  });
  it('hide a label from sight only, style the menus and keep pages in their order, when asked', () => {
    const ordered = pages.map(entry => entry.id === 'skane' ? { ...entry, sort_order: 2 } : entry.id === 'ostergotland' ? { ...entry, sort_order: 1 } : entry) as Page[];
    const html = renderBlocks([coworkers({
      visitor_filters: [{ field: 'areas', label: 'Län', label_visibility: 'hidden', order: 'list' }, { field: 'team', label: 'Team', control: 'buttons', label_visibility: 'hidden', order: 'list' }],
      filter_select_style_id: 'field',
    })], options({ pageSource: createPageSource(types, ordered) }));
    // Hidden from sight, still the label screen readers read out.
    expect(html).toMatch(/<label class="tr-list-filter"><span class="tr-list-filter-label" style="position:absolute;[^"]*clip-path:inset\(50%\)[^"]*">Län<\/span><select class="s-field" data-tr-filter="0"/);
    expect(html).toMatch(/<span class="tr-list-filter-label" id="list-f1" style="position:absolute;[^"]*">Team<\/span>/);
    // Pages by their sort order; plain values as the records first show them (Anna: Sälj, Bo: Ekonomi).
    expect(html).toContain('<option value="">Alla</option><option value="ostergotland">Östergötland</option><option value="skane">Skåne</option></select>');
    expect(html.indexOf('data-value="Sälj"')).toBeLessThan(html.indexOf('data-value="Ekonomi"'));
    // Without the settings the controls are as before: alphabetical, no style, no hidden label.
    const plain = renderBlocks([coworkers()], options({ pageSource: createPageSource(types, ordered) }));
    expect(plain).toContain('<option value="skane">Skåne</option><option value="ostergotland">Östergötland</option>');
    expect(plain).not.toContain('style="position:absolute');
    expect(plain.indexOf('data-value="Ekonomi"')).toBeLessThan(plain.indexOf('data-value="Sälj"'));
  });
  it('escape values and labels', () => {
    const evil = { id: 'r', type: 'core/repeater', data: { source_type: 'static', item_block: 'core/testimonial', visitor_filters: [{ field: 'g', label: '<b>"x' }], items: [{ quote: 'a', g: '"><img src=x onerror=1>' }, { quote: 'b', g: 'B' }] } } as Block;
    const html = renderBlocks([evil], options());
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<b>"x');
  });
});

describe('dates', () => {
  it('are read in the site\'s time zone, a date alone lasting its whole day', () => {
    expect(dateInstant('2026-12-03', 'Europe/Stockholm')).toBe(Date.parse('2026-12-03T23:00:00Z'));
    expect(dateInstant('2026-07-01T18:00', 'Europe/Stockholm')).toBe(Date.parse('2026-07-01T16:00:00Z'));
    expect(dateInstant('2026-07-01T18:00:00Z', 'Europe/Stockholm')).toBe(Date.parse('2026-07-01T18:00:00Z'));
    expect(dateInstant('2026-12-31', 'America/New_York')).toBe(Date.parse('2027-01-01T05:00:00Z'));
    // The day clocks go forward has 23 hours.
    expect(dateInstant('2026-03-29', 'Europe/Stockholm')).toBe(Date.parse('2026-03-29T22:00:00Z'));
    for (const bad of ['', 'soon', '2026-02-31', null, 5, {}]) expect(dateInstant(bad, 'Europe/Stockholm')).toBeNull();
  });
  it('keep upcoming records, soonest first, and leave out passed and undated ones', () => {
    const html = renderBlocks([events()], options());
    expect(shown(html)).toEqual(['running', 'today', 'later']);
    expect(html).not.toMatch(/Gone|Undated/);
  });
  it('hide a record in the browser when its time passes and refill the limit', () => {
    const { clock, visible, refresh } = browser(renderBlocks([events({ limit: 2 })], options()));
    expect(visible()).toEqual(['running', 'today']);
    clock.now = Date.parse('2026-12-03T15:00:01Z'); refresh();
    expect(visible()).toEqual(['today', 'later']);
    clock.now = Date.parse('2026-12-03T23:00:01Z'); refresh();
    expect(visible()).toEqual(['later']);
  });
  it('show a record in the past list once it has passed', () => {
    const { clock, visible, refresh } = browser(renderBlocks([events({ date_condition: 'past' })], options()));
    expect(visible()).toEqual(['gone']);
    clock.now = Date.parse('2026-12-04T00:00:00Z'); refresh();
    expect(visible()).toEqual(['today', 'running', 'gone']);
  });
  it('apply at build time to a paginated archive', () => {
    const html = renderBlocks([events({ paginate: 10 })], options());
    expect(html).toContain('Later');
    expect(html).not.toMatch(/Gone|data-tr-passes/);
  });
  it('show the empty text when the last record passes', () => {
    const { clock, document, refresh } = browser(renderBlocks([events({ empty_state: '<p>Inget planerat</p>' })], options()));
    const empty = document.querySelector<HTMLElement>('.tr-list-empty')!;
    expect(empty.hidden).toBe(true);
    clock.now = Date.parse('2027-01-01T00:00:00Z'); refresh();
    expect(empty.hidden).toBe(false);
  });
});

describe('hiding the section of an empty list', () => {
  const section = (...children: Block[]): Block => ({ id: 's', type: 'core/section', data: {}, children: [{ id: 'h', type: 'core/heading', data: { text: 'Event' } }, ...children] });
  const later = new Date('2027-01-01T00:00:00Z');
  it('hides heading and all at build time, only where the setting is on', () => {
    expect(renderBlocks([section(events({ hide_section_when_empty: true }))], options({ now: later }))).toMatch(/^<section[^>]* hidden[\s>]/);
    expect(renderBlocks([section(events({ hide_section_when_empty: true }))], options())).not.toMatch(/^<section[^>]* hidden[\s>]/);
    expect(renderBlocks([section(events())], options({ now: later }))).not.toMatch(/^<section[^>]* hidden[\s>]/);
  });
  it('follows only the closest section', () => {
    const outer: Block = { id: 'o', type: 'core/section', data: {}, children: [section(events({ hide_section_when_empty: true }))] };
    const { document } = browser(renderBlocks([outer], options({ now: later })), later.getTime());
    const [first, second] = [...document.querySelectorAll<HTMLElement>('section')];
    expect([first!.hidden, second!.hidden]).toEqual([false, true]);
  });
  it('hides in the browser when the last record passes, but not for a visitor\'s choice', () => {
    const { clock, document, window, refresh } = browser(renderBlocks([section(events({ hide_section_when_empty: true, visitor_filters: [{ field: 'city', label: 'Ort' }] }))], options()));
    const root = document.querySelector<HTMLElement>('section')!;
    const select = document.querySelector('select')!;
    select.value = 'Lund'; select.dispatchEvent(new window.Event('change', { bubbles: true }));
    expect(root.hidden).toBe(false);
    clock.now = later.getTime(); refresh();
    expect(root.hidden).toBe(true);
  });
  it('hides a related list without records', () => {
    const related: Block = { id: 'r', type: 'core/repeater', data: { source_type: 'related', field: 'areas', content_type: 'area', item_block: 'core/post_card', hide_section_when_empty: true } };
    expect(renderBlocks([section(related)], options({ context: { page: { id: 'cim', areas: [] }, site: {} } }))).toMatch(/^<section[^>]* hidden[\s>]/);
  });
  it('keeps a section with another list that has records', () => {
    const html = renderBlocks([section(events({ hide_section_when_empty: true }), { ...list({ content_type: 'area', hide_section_when_empty: true }), id: 'other' })], options({ now: later }));
    expect(html).not.toMatch(/^<section[^>]* hidden[\s>]/);
  });
});
