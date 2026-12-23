// The note about what the live pages lack must fit the site: a site that was
// never published has no live pages to upgrade, so it is not told that they
// were "published before Typeroll recorded their render version".
import { describe, expect, it } from 'vitest';
import { spamUpgradeNote } from '../../components/FormSpamProtection';

const state = (extra: Partial<Parameters<typeof spamUpgradeNote>[0]>) => ({ live_pages_published: true, site_render_version: 44, live_render_version: null, live_pages_have_ticket: false, ...extra });

describe('spam protection note about the live pages', () => {
  it('tells a new site that publishing is all it takes', () => {
    const note = spamUpgradeNote(state({ live_pages_published: false }));
    expect(note).toBe('This site has not been published yet. Its forms get the page-view ticket and the Turnstile check when you publish it.');
    expect(note).not.toMatch(/live pages|Upgrade/);
  });

  it('asks for the upgrade first when a site that was never published is on an earlier render version', () => {
    expect(spamUpgradeNote(state({ live_pages_published: false, site_render_version: 34 })))
      .toBe('This site has not been published yet. Upgrade it to render version 35 before you publish it to add the page-view ticket and the Turnstile check to its forms.');
  });

  it('names the render version of live pages that lack the ticket', () => {
    expect(spamUpgradeNote(state({ live_render_version: 34 })))
      .toBe('The live pages use render version 34. Upgrade the site to render version 35 and publish it to add the page-view ticket and the Turnstile check to its forms.');
  });

  it('says that the render version is unknown only for pages that were published', () => {
    const unrecorded = 'The live pages were published before Typeroll recorded their render version. Upgrade the site to render version 35 and publish it to add the page-view ticket and the Turnstile check to its forms.';
    expect(spamUpgradeNote(state({}))).toBe(unrecorded);
    // A server from before the field: as before.
    expect(spamUpgradeNote({ live_render_version: null, live_pages_have_ticket: false })).toBe(unrecorded);
  });

  it('says nothing when the live pages have the ticket', () => {
    expect(spamUpgradeNote(state({ live_render_version: 35, live_pages_have_ticket: true }))).toBeNull();
  });
});
