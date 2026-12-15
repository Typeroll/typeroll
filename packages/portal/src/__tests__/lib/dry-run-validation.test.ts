import { describe, expect, it } from 'vitest';
import { assertDryRunValidation, dryRunValidationIssues, publicationLanguageWarnings } from '../../lib/publishing/dry-run-validation';
import { publicationCookieReopenWarnings } from '../../lib/publishing/content-preflight';

it('finds unnamed image links in image blocks and stored HTML, including nested blocks', () => {
  const pages = [
    { id: 'a', path: '/a', blocks: [{ type: 'core/columns', data: {}, children: [{ type: 'core/image', data: { src: '/x.png', link: 'https://partner.example', alt: ' ' } }] }] },
    { id: 'b', path: '/b', blocks: [{ type: 'core/prose', data: { html: '<a href="/c"><img src="/c.png" alt=""></a><a href="/d"><img src="/d.png" alt="Named"></a><a href="/e" aria-label="Label"><img src="/e.png" alt=""></a>' } }] },
    { id: 'c', path: '/c', html_content: '<a href="/f"><img src="/f.png"> Visible text</a>', blocks: [{ type: 'core/image', data: { src: '/x.png', link: '/g', alt: 'Described' } }] },
  ];
  expect(dryRunValidationIssues(pages)).toEqual([
    { code: 'image_link_unnamed', page: '/a', href: 'https://partner.example', source: 'image_block', page_id: 'a', block_id: null, block_type: 'core/image', field: 'alt' },
    { code: 'image_link_unnamed', page: '/b', href: '/c', source: 'html', page_id: 'b', block_id: null, block_type: 'core/prose', field: 'html' },
  ]);
});

it('names the page, block and field of every finding and lists them all on the failure', () => {
  const pages = Array.from({ length: 120 }, (_, index) => ({ id: `p${index}`, path: `/p${index}`, html_content: '<a href="/x"><img src="/x.png" alt=""></a>',
    blocks: [{ id: `b${index}`, type: 'core/columns', data: {}, children: [{ id: `img${index}`, type: 'core/image', data: { src: '/i.png', link: '/partner' } }] }] }));
  const issues = dryRunValidationIssues(pages);
  expect(issues.slice(0, 2)).toEqual([
    { code: 'image_link_unnamed', page: '/p0', href: '/x', source: 'html', page_id: 'p0', block_id: null, block_type: null, field: 'html_content' },
    { code: 'image_link_unnamed', page: '/p0', href: '/partner', source: 'image_block', page_id: 'p0', block_id: 'img0', block_type: 'core/image', field: 'alt' },
  ]);
  let error: any;
  try { assertDryRunValidation(pages); } catch (caught) { error = caught; }
  expect(error.message).toMatch(/^Publication validation failed: Image link has no accessible name: \/x \(\/p0\) and 239 more\./);
  expect(error.details.validation_issues_total).toBe(240);
  expect(error.details.validation_issues).toHaveLength(100);
  expect(error.details.validation_issues[1]).toEqual({ code: 'image_link_unnamed', message: 'Image link has no accessible name: /partner', page_id: 'p0', path: '/p0',
    block_id: 'img0', block_type: 'core/image', field: 'alt' });
});

describe('publication language warnings', () => {
  const labels = { title: 'Cwcis ar y wefan hon', reject: 'Gwrthod', necessary: 'Rhai angenrheidiol yn unig', accept_all: 'Derbyn y cyfan', privacy_link: 'Polisi preifatrwydd', manage: 'Rheoli cwcis', manage_button: 'Cwcis' };

  it('stays quiet for languages with built-in text', () => {
    expect(publicationLanguageWarnings({ settings: { language: 'nl-NL', cookie_consent: { enabled: true } }, pages: [{ language: 'de' }, { language: 'en-GB' }, { language: 'nb-NO' }, { language: 'fi' }, { language: 'fr-FR' }, { language: 'ja' }, { language: 'zh-TW' }, { language: 'ar' }] })).toEqual([]);
  });

  it('lists the English fallbacks of an untranslated language, including missing banner wording', () => {
    const warnings = publicationLanguageWarnings({ settings: { language: 'cy', cookie_consent: { enabled: true, labels: { title: 'Cwcis ar y wefan hon' } } }, pages: [{ language: 'cy' }] });
    expect(warnings).toHaveLength(2);
    expect(warnings[0]).toContain('no built-in cy interface text');
    expect(warnings[1]).toContain('cookie_consent.text, cookie_consent.labels.reject');
    expect(warnings[1]).not.toContain('labels.title');
  });

  it('does not ask for the floating button labels when the button is off', () => {
    const { manage: _manage, manage_button: _button, ...shown } = labels;
    const warnings = publicationLanguageWarnings({ settings: { language: 'cy', cookie_consent: { enabled: true, manage_button: 'none', text: '<p>Rydym yn defnyddio cwcis.</p>', labels: shown } } });
    expect(warnings).toHaveLength(1);
    expect(publicationLanguageWarnings({ settings: { language: 'cy', cookie_consent: { enabled: true, text: '<p>Rydym yn defnyddio cwcis.</p>', labels: shown } } })[1])
      .toContain('cookie_consent.labels.manage, cookie_consent.labels.manage_button');
  });

  it('asks for the footer link label instead of the floating button labels in footer mode', () => {
    const { manage: _manage, manage_button: _button, ...shown } = labels;
    const consent = { enabled: true, text: '<p>Rydym yn defnyddio cwcis.</p>', labels: shown };
    const footer = publicationLanguageWarnings({ settings: { language: 'cy', render_version: 19, cookie_consent: consent } });
    expect(footer).toHaveLength(2);
    expect(footer[1]).toContain('for cookie_consent.labels.footer_link.');
    expect(publicationLanguageWarnings({ settings: { language: 'cy', cookie_consent: { ...consent, manage_button: 'footer', labels: { ...shown, footer_link: 'Gosodiadau cwcis' } } } })).toHaveLength(1);
    expect(publicationLanguageWarnings({ settings: { language: 'cy', render_version: 19, cookie_consent: { ...consent, manage_button: 'floating' } } })[1])
      .toContain('cookie_consent.labels.manage, cookie_consent.labels.manage_button.');
  });

  it('drops the banner warning once every label and the text are saved', () => {
    const warnings = publicationLanguageWarnings({ settings: { language: 'cy', cookie_consent: { enabled: true, text: '<p>Rydym yn defnyddio cwcis.</p>', labels } } });
    expect(warnings).toHaveLength(1);
  });
});

describe('publication cookie reopen warnings', () => {
  const settings = { cookie_consent: { enabled: true, manage_button: 'none' } };

  it('reports a banner without the floating button and without a reopen link', () => {
    const warnings = publicationCookieReopenWarnings({ settings, partials: [{ id: 'footer', kind: 'footer', html_content: '<a href="/privacy/">Privacy</a>' }], menus: [] });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/^cookie_reopen_link_missing: /);
  });

  it('stays quiet with a footer link, a menu item or the floating button', () => {
    expect(publicationCookieReopenWarnings({ settings, partials: [{ id: 'footer', kind: 'footer', blocks: [{ type: 'core/navigation_links', data: { links: [{ label: 'Cookie settings', href: '#cookie-settings' }] } }] }] })).toEqual([]);
    expect(publicationCookieReopenWarnings({ settings, menus: [{ id: 'footer', items: [{ id: 'c', type: 'url', href: '#cookie-settings', label: 'Cookies' }] }] })).toEqual([]);
    expect(publicationCookieReopenWarnings({ settings: { cookie_consent: { enabled: true } } })).toEqual([]);
    // The platform's footer link, explicit or the render version 19 default, needs no link of the site's own.
    expect(publicationCookieReopenWarnings({ settings: { cookie_consent: { enabled: true, manage_button: 'footer' } }, partials: [], menus: [] })).toEqual([]);
    expect(publicationCookieReopenWarnings({ settings: { render_version: 19, cookie_consent: { enabled: true } }, partials: [], menus: [] })).toEqual([]);
    expect(publicationCookieReopenWarnings({ settings: { cookie_consent: { enabled: false, manage_button: 'none' } } })).toEqual([]);
  });
});

