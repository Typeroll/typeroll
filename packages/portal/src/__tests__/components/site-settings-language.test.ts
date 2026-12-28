// Site settings in the person's interface language: the page's own words come
// from the portal's catalogs (site.settings.*), also in its client components
// and in the script that saves a section. What a Site's visitors read (the
// cookie banner's default wording, shown as examples) stays as it is.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS, RENDER_VERSIONS, defaultSiteSettings } from '@typeroll/shared';
import OnColorFields from '../../components/OnColorFields';
import RenderVersionSettings from '../../components/RenderVersionSettings';
import SiteAccessGroup from '../../components/SiteAccessGroup';
import TypographyPreview from '../../components/TypographyPreview';
import { labelsFor, PORTAL_CATALOGS, translator } from '../../i18n';
import { COLOR_ROLES, COLOR_ROLE_LABELS, DESIGN_CARDS, renderVersionNote } from '../../lib/design-settings-copy';
import { SITE_SETTINGS_SECTIONS } from '../../lib/site-settings-sections';
import type { SiteAccessGroupView } from '../../lib/access-provider/site-groups';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const page = read('../../pages/app/sites/[siteId]/settings.astro');
const keys = Object.keys(PORTAL_CATALOGS.en).filter(key => key.startsWith('site.settings.') || key.startsWith('site.common.'));
const sv = translator('sv');
const svLabels = labelsFor('sv', 'site.settings.', 'site.common.');
const view = (over: Partial<SiteAccessGroupView> = {}): SiteAccessGroupView => ({
  access_group: { id: 'client-acme', name: 'Acme' }, targets: [{ id: null, name: 'Pulsello' }], can_move: true, managed_by: 'provider', moves: [
    { id: 'm1', at: '2026-10-12T10:00:00.000Z', from_group: null, to_group: 'client-acme', actor: { kind: 'org_key', id: 'abc' } },
  ], ...over,
} as unknown as SiteAccessGroupView);

describe('the Site settings catalog', () => {
  it('has every text in every interface language', () => {
    expect(keys.length).toBeGreaterThan(400);
    for (const language of INTERFACE_LANGUAGES) for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('names the page, its sections and the Design cards from the shared terms', () => {
    expect(sv('site.common.site_settings')).toBe('Sajtinställningar');
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language), terms = INTERFACE_TERMS[language];
      expect(t('site.common.site_settings').toLowerCase(), language).toContain(terms['term.site'].toLowerCase());
      expect(t('site.settings.section.publishing.label').toLowerCase(), language).toBe(terms['term.publishing'].toLowerCase());
      expect(t('site.settings.deletion.delete_site').toLowerCase(), language).toContain(terms['term.delete'].toLowerCase());
    }
    // English keeps the wording of the section list and of the Design copy.
    for (const section of SITE_SETTINGS_SECTIONS) {
      expect(PORTAL_CATALOGS.en[`site.settings.section.${section.id}.label`]).toBe(section.label);
      expect(PORTAL_CATALOGS.en[`site.settings.section.${section.id}.description`]).toBe(section.description);
      expect(PORTAL_CATALOGS.sv[`site.settings.section.${section.id}.description`]).not.toBe(section.description);
    }
    for (const role of COLOR_ROLES) expect(PORTAL_CATALOGS.en[`site.settings.design.color.${role}`]).toBe(COLOR_ROLE_LABELS[role]);
    for (const card of DESIGN_CARDS) expect(PORTAL_CATALOGS.en[`site.settings.design.${card.id.slice(7).replace(/-/g, '_')}.title`], card.id).toBe(card.label);
  });

  it('says when a Design setting waits for a newer rendering version, in the language given', () => {
    expect(renderVersionNote(12, 14, sv)).toBe('Den här sajten använder renderingsversion 12, så detta gäller först när den går över till version 14 eller senare under Rendering längst ned på sidan.');
    expect(renderVersionNote(12, 14, translator('en'))).toBe(renderVersionNote(12, 14));
    expect(renderVersionNote(14, 14, sv)).toBeUndefined();
  });
});

describe('the Site settings page', () => {
  it('reads its words from the catalog in the person\'s language', () => {
    expect(page).toContain("const t = translator(language);");
    expect(page).toContain("<AppLayout title={t('site.settings.page_title', { site: site.name })} siteId={siteId}>");
    expect(page).toContain("<h1>{t('site.common.site_settings')}</h1>");
    expect(page).toContain('{tk(`site.settings.section.${item.id}.label`)}');
    expect(page).toContain("{t('site.settings.save_changes')}");
    expect(page).toContain("{t('site.settings.deletion.delete_site')}");
    for (const english of ['>Identity<', '>Language and region<', '>Colors<', '>SEO defaults<', '>Advanced<', '>Save changes<', '>Delete this site<', '>Export your content<', 'Open Publishing', 'Manage people →'])
      expect(page, english).not.toContain(english);
  });

  it('gives its components and its script their words', () => {
    for (const component of ['OnColorFields', 'SiteFontSettings', 'TypographyPreview', 'RenderVersionSettings', 'SiteAccessGroup'])
      expect(page, component).toMatch(new RegExp(`<${component} [^>]*labels=\\{settingsLabels\\}`));
    expect(page).toContain("const settingsLabels = labelsFor(language, 'site.settings.', 'site.common.', 'site.shared.fonts.');");
    expect(page).toContain('labels={domainLabels}');
    expect(page).toContain('labels={publishingLabels}');
    expect(page).toContain('data-words={JSON.stringify(scriptWords)}');
    const script = read('../../lib/site-settings-navigation.ts');
    expect(script).toContain('words.descriptions[section] ?? info.description');
    expect(script).toContain('messages.set(section, { text: words.saving });');
    // The script's English is the catalog's English.
    for (const [word, key] of [['unsaved', 'site.settings.save.unsaved_section'], ['failed', 'site.settings.save.failed'], ['savedPublish', 'site.settings.save.saved_publish'], ['savedNewer', 'site.settings.save.saved_newer']] as const)
      expect(script, word).toContain(`${word}: '${PORTAL_CATALOGS.en[key]}'`);
  });

  it('leaves the visitors\' default cookie wording as an example', () => {
    expect(page).toContain("['title', t('site.settings.cookies.label.title'), 'Cookies on this website']");
  });
});

describe('the Site settings components', () => {
  it('show the text colours in Swedish, and in English without labels', () => {
    const colors = defaultSiteSettings.colors;
    const swedish = renderToStaticMarkup(createElement(OnColorFields, { colors, renderVersion: 14, labels: svLabels }));
    expect(swedish).toContain('>Text på primär</label>');
    expect(swedish).toContain('>Välj en färg</option>');
    expect(swedish).toContain('Automatiskt (');
    expect(swedish).not.toMatch(/Text on primary|Choose a colour|Automatic \(/);
    const english = renderToStaticMarkup(createElement(OnColorFields, { colors, renderVersion: 14 }));
    expect(english).toContain('>Text on primary</label>');
    expect(english).toContain('whichever reads better (by APCA). A chosen colour applies on every render version.');
    expect(renderToStaticMarkup(createElement(OnColorFields, { colors, renderVersion: 7 }))).toContain('whichever reads better (by the WCAG 2 ratio; render version 8 uses APCA).');
  });

  it('show the rendering card in Swedish, and in English without labels', () => {
    const props = { siteId: 'cafe', version: 2, latest: RENDER_VERSIONS.at(-1)!.version, versions: [...RENDER_VERSIONS], canChange: true };
    const swedish = renderToStaticMarkup(createElement(RenderVersionSettings, { ...props, labels: svLabels }));
    expect(swedish).toContain('>Rendering</h2>');
    expect(swedish).toContain('Den här sajten renderas med <strong>version 2</strong>');
    expect(swedish).toContain(`Uppgradera till version ${props.latest}`);
    expect(swedish).toContain('Gå tillbaka till version 1');
    expect(swedish).not.toMatch(/Upgrade to|Return to|This site renders/);
    const english = renderToStaticMarkup(createElement(RenderVersionSettings, props));
    expect(english).toContain('This site renders with <strong>version 2</strong>');
    expect(english).toContain(` · version ${props.latest} is available.`);
    expect(english).toContain(`Upgrade to version ${props.latest}`);
    expect(renderToStaticMarkup(createElement(RenderVersionSettings, { ...props, version: props.latest }))).toContain('</strong> (latest).');
  });

  it('show the typography preview in Swedish, and in English without labels', () => {
    const swedish = renderToStaticMarkup(createElement(TypographyPreview, { settings: defaultSiteSettings, labels: svLabels }));
    expect(swedish).toContain('<h3>Typografi på tre bredder</h3>');
    expect(swedish).toContain('Mobil — 375px');
    expect(swedish).toContain('title="Typografi vid 375 px"');
    const english = renderToStaticMarkup(createElement(TypographyPreview, { settings: defaultSiteSettings }));
    expect(english).toContain('<h3>Typography at three widths</h3>');
    expect(english).toContain('Phone — 375px');
    expect(english).toContain('title="Typography at 375px"');
  });

  it('name a workspace in the person\'s language and keep another provider word', () => {
    const props = { siteId: 'cafe', siteName: 'Café', providerName: 'Pulsello', view: view() };
    const swedish = renderToStaticMarkup(createElement(SiteAccessGroup, { ...props, words: { singular: 'workspace', plural: 'workspaces' }, labels: svLabels }));
    expect(swedish).toContain('>Arbetsyta</h2>');
    expect(swedish).toContain('Personerna i en sajts arbetsyta arbetar med sajten; arbetsytor och deras personer hanteras i Pulsello. Lägg en sajt i en egen arbetsyta,');
    expect(swedish).toContain('Den här sajten ligger i <strong>Acme</strong>.');
    expect(swedish).toContain('>Flytta sajten</button>');
    expect(swedish).toContain('från standardvalet (arbetsyta) till “Acme”');
    expect(swedish).toContain(' av API-nyckel');
    expect(swedish).not.toMatch(/workspace|Move Site|This Site is in/);
    const dutch = renderToStaticMarkup(createElement(SiteAccessGroup, { ...props, view: view({ label: undefined } as never), labels: labelsFor('nl', 'site.settings.', 'site.common.') }));
    expect(dutch).toContain('>Toegangsgroep</h2>');
    const team = renderToStaticMarkup(createElement(SiteAccessGroup, { ...props, words: { singular: 'team', plural: 'teams' }, labels: svLabels }));
    expect(team).toContain('>Team</h2>');
    const english = renderToStaticMarkup(createElement(SiteAccessGroup, { ...props, words: { singular: 'workspace', plural: 'workspaces' } }));
    expect(english).toContain('The people of a Site’s workspace work on it; workspaces and their people are managed in Pulsello. Put a Site in a workspace of its own, such as a client’s, to give people access to this Site only.');
    expect(english).toContain('This Site is in <strong>Acme</strong>.');
    expect(english).toContain('12 Oct 2026: from the default workspace to “Acme”');
    expect(english).toContain('<span class="muted"> by API key</span>');
    expect(english).toContain('Moving needs administrator rights in both workspaces. Published pages do not change.');
  });
});
