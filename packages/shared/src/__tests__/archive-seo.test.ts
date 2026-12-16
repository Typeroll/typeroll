// Render version 37: numbered archive pages (/page/N/) get their own title.
import { describe, expect, it } from 'vitest';
import { archivePageLabel, archivePageTitle, rendersArchivePageSeo, UI_LANGUAGES } from '../index.js';

describe('numbered archive page titles', () => {
  it('add the page number from render version 37, from page 2', () => {
    expect(archivePageTitle('Sport', 2, 'en', 37)).toBe('Sport – Page 2');
    expect(archivePageTitle('Sport', 1, 'en', 37)).toBe('Sport');
    expect(archivePageTitle('Sport', undefined, 'en', 37)).toBe('Sport');
    expect(archivePageTitle('Sport', 3, 'en', 36)).toBe('Sport');
    expect(rendersArchivePageSeo(36)).toBe(false);
    expect(rendersArchivePageSeo(37)).toBe(true);
  });
  it('name the page in the site’s language', () => {
    expect(archivePageTitle('Sport', 4, 'sv', 37)).toBe('Sport – Sida 4');
    expect(archivePageLabel(2, 'de')).toBe('Seite 2');
    for (const language of UI_LANGUAGES) expect(archivePageLabel(7, language)).toContain('7');
  });
});
