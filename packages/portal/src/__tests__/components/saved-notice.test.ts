import { describe, expect, it } from 'vitest';
import { savedMessage, showsNotice } from '../../components/saved-notice';
import { publicationVisibility, visibleTime, type Visibility } from '../../lib/visibility';

const publisher = { canPublish: true };
describe('what a person is told after a save', () => {
  it('says that published content shows when the site is published', () => {
    for (const status of [undefined, 'published', 'unlisted']) {
      expect(savedMessage({ status }, publisher)).toEqual({ text: 'Saved. Visitors see it when the site is published.', publish: true });
    }
  });
  it('does not offer to publish a draft, which publishing leaves out', () => {
    expect(savedMessage({ status: 'draft' }, publisher)).toEqual({ text: expect.stringContaining('Saved as a draft.'), publish: false });
    expect(savedMessage({ status: 'review' }, publisher).publish).toBe(false);
    expect(savedMessage({ status: 'draft', was: 'review' }, publisher).publish).toBe(false);
  });
  it('says that removed content stays until the next publication', () => {
    expect(savedMessage({ status: 'draft', was: 'published' }, publisher)).toEqual({ text: 'Saved. Visitors can see it until the site is published.', publish: true });
    expect(savedMessage({ action: 'deleted' }, publisher)).toEqual({ text: 'Deleted. Visitors can see it until the site is published.', publish: true });
  });
  it('says what the save found out about visitors, and offers to publish only what waits for that', () => {
    const at = new Date().toISOString();
    const seen = (change: Partial<Visibility>): Visibility => ({ ...publicationVisibility({ status: 'published', publishedAt: at }), ...change });
    const fixtures = { kind: 'page' as const, id: 'fixtures', title: 'Fixtures', address: '/fixtures' }, search = { kind: 'search' as const, id: 'search', title: 'Search', address: null };
    const say = (change: Partial<Visibility>, context = publisher) => savedMessage({ status: 'published', visibility: seen(change) }, context);
    expect(say({ state: 'visible', shown_in: [fixtures], waits_for_publication: [search] })).toEqual({ text: `Visible on the site since ${visibleTime(at)} in Fixtures.`, publish: false });
    expect(say({ state: 'visible', shown_in: [fixtures], earlier_version_visible: true, waits_for_publication: [{ ...fixtures, id: 'archive', title: 'Archive' }, search] }))
      .toEqual({ text: `Visible on the site since ${visibleTime(at)} in Fixtures. Archive keeps the earlier version until the site is published.`, publish: true });
    expect(say({ state: 'updating', visible_since: null, settled: false })).toEqual({ text: 'Saved. It is being shown on the live site now, which takes about a minute.', publish: false });
    expect(say({ state: 'failed', visible_since: null, problem: { message: 'It was refused.', what_to_do: 'Try again.' } }).text).toBe('Saved, but not shown on the live site. It was refused. Try again.');
    expect(say({ state: 'waiting', visible_since: null, earlier_version_visible: true, waits_for_publication: [fixtures] }, { canPublish: false }))
      .toEqual({ text: 'Saved. Waits until the site is published. Visitors see the earlier version until then. Someone who may publish this site can do that.', publish: false });
  });
  it('names the version, and offers no publication to people who may not publish', () => {
    expect(savedMessage({}, { ...publisher, version: 'Spring' }).text).toBe('Saved. Visitors see it at the address of the version “Spring” when the site is published.');
    expect(savedMessage({}, { canPublish: false })).toEqual({ text: 'Saved. Visitors see it when the site is published. Someone who may publish this site can do that.', publish: false });
  });
  it('does not bring back a closed notice for an autosave', () => {
    expect([showsNotice({ auto: true }, false), showsNotice({ auto: true }, true), showsNotice({}, true)]).toEqual([true, false, true]);
  });
});
