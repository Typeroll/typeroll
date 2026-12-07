// Site settings and the portal shell: the Design section's plain wording,
// the portal's own "page not found" page, and the image fields in General.

import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { COLOR_ROLES, COLOR_ROLE_LABELS, DESIGN_CARDS, renderVersionNote } from '../../lib/design-settings-copy';
import { notFoundWayBack } from '../../lib/portal-not-found';
import SiteImageSetting from '../../components/SiteImageSetting';

describe('Design settings wording', () => {
  it('names every colour role in plain words instead of its token', () => {
    expect(COLOR_ROLES).toEqual(['primary', 'secondary', 'accent', 'background', 'surface', 'text', 'text_light']);
    for (const role of COLOR_ROLES) {
      expect(COLOR_ROLE_LABELS[role]).toMatch(/^[A-Z]/);
      expect(COLOR_ROLE_LABELS[role]).not.toContain('_');
    }
    expect(COLOR_ROLE_LABELS.text_light).toBe('Secondary text');
  });

  it('mentions a rendering version only to a site that is still on an older one', () => {
    expect(renderVersionNote(29, 14)).toBeUndefined();
    expect(renderVersionNote(14, 14)).toBeUndefined();
    expect(renderVersionNote(12, 14)).toBe('This site uses rendering version 12, so this applies once it moves to version 14 or later under Rendering at the end of this page.');
  });

  it('links each Design card once, ending with Rendering', () => {
    const ids = DESIGN_CARDS.map(card => card.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every(id => id.startsWith('design-'))).toBe(true);
    expect(DESIGN_CARDS.at(-1)).toEqual({ id: 'design-rendering', label: 'Rendering' });
  });
});

describe('the portal page not found', () => {
  it('offers the site and its settings for a mistyped site address', () => {
    expect(notFoundWayBack('/app/sites/cafe/page-templates')).toEqual({ plain: false, siteId: 'cafe', settings: false });
    expect(notFoundWayBack('/app/sites/cafe/settings/nope')).toEqual({ plain: false, siteId: 'cafe', settings: true });
    expect(notFoundWayBack('/app/sites/caf%C3%A9/x')).toMatchObject({ siteId: 'café' });
  });

  it('offers only the dashboard elsewhere or for an unusable site id', () => {
    expect(notFoundWayBack('/app/nothing-here')).toEqual({ plain: false });
    expect(notFoundWayBack('/somewhere')).toEqual({ plain: false });
    expect(notFoundWayBack('/app/sites/new/extra')).toEqual({ plain: false });
    expect(notFoundWayBack('/app/sites/%E0%A4%A/x')).toEqual({ plain: false });
    expect(notFoundWayBack('/app/sites/a%22b/x')).toEqual({ plain: false });
  });

  it('answers API clients and isolated preview hosts in plain text', () => {
    expect(notFoundWayBack('/api/sites/x/unknown')).toEqual({ plain: true });
    expect(notFoundWayBack('/api')).toEqual({ plain: true });
    expect(notFoundWayBack('/app/sites/cafe/x', true)).toEqual({ plain: true });
  });
});

describe('an image in General settings', () => {
  const render = (value: string) => renderToStaticMarkup(createElement(SiteImageSetting, {
    siteId: 'site-1', inputId: 'setting-favicon-value', buttonId: 'setting-favicon-choose', label: 'Favicon', value,
  }));

  it('is chosen from the media library, with an address as the alternative', () => {
    const html = render('');
    expect(html).toContain('id="setting-favicon-choose"');
    expect(html).toContain('Choose image');
    expect(html).toContain('Use a URL instead');
    expect(html).toContain('aria-label="Favicon address"');
    // The settings form saves its own named input; the picker adds none.
    expect(html).not.toMatch(/\sname="/);
  });

  it('says once, not under every icon, that originals are prepared for the website', () => {
    const note = 'Upload your original image.';
    expect(render('')).toContain(note);
    expect(renderToStaticMarkup(createElement(SiteImageSetting, { siteId: 'site-1', inputId: 'a', buttonId: 'b', label: 'App icon', value: '', uploadNote: false }))).not.toContain(note);
  });

  it('shows a stored address as a thumbnail and keeps it as the address', () => {
    const html = render('https://cdn.example.com/favicon.png');
    expect(html).toContain('Change image');
    expect(html).toContain('src="https://cdn.example.com/favicon.png"');
    expect(html).toContain('value="https://cdn.example.com/favicon.png"');
  });
});
