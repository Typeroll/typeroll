// @vitest-environment happy-dom
// Where a record is shown, in its form: links, reasons and the empty state.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import RecordAppearancesPanel, { appearancesSummary, placeNote } from '../../components/RecordAppearancesPanel';
import type { AppearancePlace, RecordAppearances } from '../../lib/record-appearances';

const target = (id: string, status = 'published') => ({ page_id: id, title: id, address: `/${id}`, status, editor_path: `/app/sites/club/pages/${id}`, preview_path: `/api/sites/club/preview/browse/${id}` });
const place = (extra: Partial<AppearancePlace> = {}): AppearancePlace => ({ kind: 'page', id: 'fixtures', title: 'Fixtures', via: 'list', state: 'shown', pages_total: 1, pages: [target('fixtures')], ...extra });
const result = (extra: Partial<RecordAppearances> = {}): RecordAppearances => {
  const places = extra.places ?? [], referenced_by = extra.referenced_by ?? [];
  return { page_id: 'home-game', content_type: 'matches', status: 'published', places, places_total: places.length, referenced_by, referenced_by_total: referenced_by.length, complete: true, pages_checked: 4, pages_total: 4, ...extra };
};

let root: Root | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); });
async function show(responses: Array<() => Response>): Promise<HTMLElement> {
  vi.stubGlobal('fetch', vi.fn(async () => (responses.shift() ?? (() => new Response('', { status: 500 })))()));
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  await act(async () => root!.render(createElement(RecordAppearancesPanel, { siteId: 'club', pageId: 'home-game', kind: 'match' })));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return container;
}

describe('where a record is shown', () => {
  it('links to each page, and names a shared place with examples', async () => {
    const container = await show([() => Response.json(result({ places: [place(), place({ kind: 'footer', id: 'footer', title: 'Footer', pages_total: 1240, pages: [target('home')] })] }))]);
    expect(container.querySelector('[data-record-places] a')?.getAttribute('href')).toBe('/api/sites/club/preview/browse/fixtures');
    expect(container.textContent).toContain('On 1,240 pages. Shown in a list.');
    expect(container.textContent).toContain('For example home');
  });

  it('has an honest empty state, also when pages were left out', () => {
    expect(appearancesSummary(result(), 'match')).toBe('No list on a page shows this match. Add a list of its content type to a page to show it.');
    expect(appearancesSummary(result({ complete: false, pages_checked: 300, pages_total: 4200 }), 'match')).toContain('Only 300 pages of 4,200 were checked, so there may be more.');
    expect(appearancesSummary(result({ status: 'draft', places: [place()] }), 'match')).toContain('Visitors do not see this match.');
    expect(appearancesSummary(result({ places: [place({ state: 'outside_limit' })] }), 'match')).toContain('none of them shows it now');
  });

  it('says why a list leaves the record out', () => {
    expect(placeNote(place({ state: 'outside_limit' }), 'match')).toContain('only the first ones');
    expect(placeNote(place({ state: 'other_dates' }), 'match')).toContain('not among them now');
    expect(placeNote(place({ state: 'missing_image' }), 'match')).toContain('has none');
    expect(placeNote(place({ pages: [target('fixtures', 'draft')] }), 'match')).toContain('Visitors do not see this page.');
  });

  it('offers another try when the lookup fails', async () => {
    const container = await show([() => new Response('', { status: 500 }), () => Response.json(result())]);
    expect(container.querySelector('[role="alert"]')).not.toBeNull();
    await act(async () => { container.querySelector('button')!.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('No list on a page shows this match');
  });
});
