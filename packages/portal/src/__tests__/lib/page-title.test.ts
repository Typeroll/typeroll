import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { PORTAL_CATALOGS } from '../../i18n';
import { pageTitleIn } from '../../lib/page-title';

describe('a page title', () => {
  it('stays as the page wrote it in English', () => {
    expect(pageTitleIn('en', 'Pages — Acme')).toBe('Pages — Acme');
    expect(pageTitleIn('en', 'Main menu — Menus — Acme')).toBe('Main menu — Menus — Acme');
    expect(pageTitleIn('sv', 'Typeroll')).toBe('Typeroll');
  });

  it('is joined with the dash of the reader’s language', () => {
    expect(pageTitleIn('sv', 'Sidor — Acme')).toBe('Sidor – Acme');
    expect(pageTitleIn('de', 'Hauptmenü — Menüs — Acme')).toBe('Hauptmenü – Menüs – Acme');
    expect(pageTitleIn('nl', 'Pagina’s — Acme')).toBe('Pagina’s – Acme');
    expect(pageTitleIn('fr', 'Pages — Acme')).toBe('Pages — Acme');
    expect(pageTitleIn('es', 'Páginas — Acme')).toBe('Páginas — Acme');
  });

  it('reads like the titles the catalog has whole', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const whole = PORTAL_CATALOGS[language]['forms.list.page_title']!.replace('{site}', 'Acme');
      const [page] = whole.split(/ [—–] /);
      expect(pageTitleIn(language, `${page} — Acme`), language).toBe(whole);
    }
  });

  it('is joined by the layout, for every page', () => {
    const layout = fs.readFileSync(fileURLToPath(new URL('../../layouts/AppLayout.astro', import.meta.url)), 'utf8');
    expect(layout).toContain('const title = pageTitleIn(language, givenTitle);');
    expect(layout).toContain('<title>{title}</title>');
  });
});
