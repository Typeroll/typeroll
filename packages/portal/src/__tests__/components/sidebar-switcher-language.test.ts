// The sidebar's switchers (Organization or workspace, Site, Version) read in
// the person's interface language: the layout passes the portal's own words,
// and the names people and apps gave (a Site, a branch, an app's link) stay.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, INTERFACE_TERMS, type Site, type SiteVersion } from '@typeroll/shared';
import SiteSwitcher from '../../components/SiteSwitcher';
import VersionPicker from '../../components/VersionPicker';
import AccessGroupSwitcher from '../../components/AccessGroupSwitcher';
import OrganizationSwitcher from '../../components/OrganizationSwitcher';
import { PORTAL_CATALOGS, translator } from '../../i18n';

const layout = fs.readFileSync(fileURLToPath(new URL('../../layouts/AppLayout.astro', import.meta.url)), 'utf8');
const titled = (word: string) => word[0]!.toUpperCase() + word.slice(1);
const main = { id: 'main', name: 'Main', kind: 'main' } as SiteVersion;
const branch = { id: 'spring', name: 'Spring', kind: 'branch' } as SiteVersion;

describe('the sidebar switchers', () => {
  it('have their words in every interface language, from the shared terms', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language), terms = INTERFACE_TERMS[language];
      expect(t('switcher.organization'), language).toBe(titled(terms['term.organization']));
      expect(t('switcher.workspace'), language).toBe(titled(terms['term.workspace']));
      expect(t('switcher.site'), language).toBe(titled(terms['term.site']));
      expect(t('switcher.all_sites').toLowerCase(), language).toContain(terms['term.site.plural'].toLowerCase());
      expect(t('switcher.version'), language).toBe(titled(terms['term.version']));
      expect(t('switcher.main_version'), language).toBe(titled(terms['term.main_version']));
      for (const key of ['switcher.organization', 'switcher.workspace', 'switcher.site', 'switcher.all_sites', 'switcher.version', 'switcher.main_version'])
        expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    }
    const sv = translator('sv');
    expect([sv('switcher.workspace'), sv('switcher.site'), sv('switcher.all_sites'), sv('switcher.version'), sv('switcher.main_version')])
      .toEqual(['Arbetsyta', 'Sajt', 'Alla sajter', 'Version', 'Huvudversion']);
  });

  it('get those words from the layout', () => {
    expect(layout).toContain("label={t('switcher.organization')}");
    expect(layout).toContain("translated={accessGroup.words.singular.toLowerCase() === 'workspace' ? t('switcher.workspace') : undefined}");
    expect(layout).toContain("labels={{ site: t('switcher.site'), allSites: t('switcher.all_sites') }}");
    expect(layout).toContain("labels={{ version: t('switcher.version'), main: t('switcher.main_version') }}");
    // An app names its own link: the layout shows the label the app gives.
    expect(layout).toContain('page.label');
  });

  it('show the Site level and its placeholder in the language given, English without one', () => {
    const swedish = renderToStaticMarkup(createElement(SiteSwitcher, { sites: [], labels: { site: 'Sajt', allSites: 'Alla sajter' } }));
    expect(swedish).toContain('<span class="ws__label">Sajt</span>');
    expect(swedish).toContain('>Alla sajter</span>');
    expect(swedish).not.toMatch(/>Site<|All sites/);
    const english = renderToStaticMarkup(createElement(SiteSwitcher, { sites: [] }));
    expect(english).toContain('<span class="ws__label">Site</span>');
    expect(english).toContain('>All sites</span>');
    // A Site keeps its own name.
    expect(renderToStaticMarkup(createElement(SiteSwitcher, { sites: [{ id: 'cafe', name: 'Main Street Café' } as Site], currentSiteId: 'cafe', labels: { site: 'Sajt', allSites: 'Alla sajter' } })))
      .toContain('<span class="ws__name">Main Street Café</span>');
  });

  it('name the main version in the language given and a branch as it was named', () => {
    const labels = { version: 'Version', main: 'Huvudversion' };
    const onMain = renderToStaticMarkup(createElement(VersionPicker, { siteId: 'cafe', versions: [main, branch], currentVersionId: 'main', labels }));
    expect(onMain).toContain('<span class="vp__name">Huvudversion</span>');
    expect(onMain).not.toContain('>Main<');
    expect(renderToStaticMarkup(createElement(VersionPicker, { siteId: 'cafe', versions: [main, branch], currentVersionId: 'spring', labels }))).toContain('<span class="vp__name">Spring</span>');
    const dutch = renderToStaticMarkup(createElement(VersionPicker, { siteId: 'cafe', versions: [main], currentVersionId: 'main', labels: { version: 'Versie', main: 'Hoofdversie' } }));
    expect(dutch).toContain('<span class="vp__label">Versie</span>');
    expect(renderToStaticMarkup(createElement(VersionPicker, { siteId: 'cafe', versions: [main], currentVersionId: 'main' }))).toContain('<span class="vp__name">Main</span>');
  });

  it('name the workspace and the Organization level in the language given, and keep another provider word', () => {
    const groups = [{ id: 'a', name: 'Acme' }];
    expect(renderToStaticMarkup(createElement(AccessGroupSwitcher, { orgId: 'acme', groups, currentId: 'a', words: { singular: 'workspace', plural: 'workspaces' }, translated: 'Arbetsyta' })))
      .toContain('<span class="organization-switcher__label">Arbetsyta</span>');
    expect(renderToStaticMarkup(createElement(AccessGroupSwitcher, { orgId: 'acme', groups, currentId: 'a', words: { singular: 'team', plural: 'teams' } })))
      .toContain('<span class="organization-switcher__label">Team</span>');
    expect(renderToStaticMarkup(createElement(OrganizationSwitcher, { organizations: [], currentOrgId: 'acme', label: 'Organisation' })))
      .toContain('<span class="organization-switcher__label">Organisation</span>');
  });

  it('are told apart from the menu groups below them: no group is headed with the word of a switcher', () => {
    const groups = ['nav.group.content', 'nav.group.design', 'nav.group.website', 'nav.group.account'] as const;
    const switchers = ['switcher.organization', 'switcher.workspace', 'switcher.site', 'switcher.version'] as const;
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language);
      const levels = switchers.map(key => t(key).toLowerCase());
      for (const group of groups) expect(levels, `${language} ${group}`).not.toContain(t(group).toLowerCase());
    }
    expect(translator('sv')('nav.group.website')).toBe('Administration');
    expect(translator('en')('nav.group.website')).toBe('Website');
  });
});
