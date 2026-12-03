import { describe, expect, it } from 'vitest';
import { savedMessage, showsNotice } from '../../components/saved-notice';

const publisher = { canPublish: true };
describe('what a person is told after a save', () => {
  it('says that published content shows after the next publication', () => {
    for (const status of [undefined, 'published', 'unlisted']) {
      expect(savedMessage({ status }, publisher)).toEqual({ text: 'Saved. Visitors see it after the next publication.', publish: true });
    }
  });
  it('does not offer to publish a draft, which publishing leaves out', () => {
    expect(savedMessage({ status: 'draft' }, publisher)).toEqual({ text: expect.stringContaining('Saved as a draft.'), publish: false });
    expect(savedMessage({ status: 'review' }, publisher).publish).toBe(false);
    expect(savedMessage({ status: 'draft', was: 'review' }, publisher).publish).toBe(false);
  });
  it('says that removed content stays until the next publication', () => {
    expect(savedMessage({ status: 'draft', was: 'published' }, publisher)).toEqual({ text: 'Saved. Visitors can see it until the next publication.', publish: true });
    expect(savedMessage({ action: 'deleted' }, publisher)).toEqual({ text: 'Deleted. Visitors can see it until the next publication.', publish: true });
  });
  it('tells records in live lists apart, only without their own page and on the main version', () => {
    const live = { ...publisher, liveTypes: ['event'] };
    const record = { content_type: 'event', own_page: false };
    expect(savedMessage({ status: 'published', record }, live).text).toContain('within about a minute');
    expect(savedMessage({ status: 'draft', was: 'published', record }, live).text).toContain('leave it out within about a minute');
    for (const [detail, context] of [[{ record: { ...record, own_page: true } }, live], [{ record: { ...record, content_type: 'news' } }, live], [{ record }, publisher], [{ record }, { ...live, version: 'Spring' }]] as const) {
      expect(savedMessage({ status: 'published', ...detail }, context).text).not.toContain('minute');
    }
  });
  it('names the version, and offers no publication to people who may not publish', () => {
    expect(savedMessage({}, { ...publisher, version: 'Spring' }).text).toBe('Saved. Visitors see it at the address of the version “Spring” after the next publication.');
    expect(savedMessage({}, { canPublish: false })).toEqual({ text: 'Saved. Visitors see it after the next publication, by someone who may publish this site.', publish: false });
  });
  it('does not bring back a closed notice for an autosave', () => {
    expect([showsNotice({ auto: true }, false), showsNotice({ auto: true }, true), showsNotice({}, true)]).toEqual([true, false, true]);
  });
});
