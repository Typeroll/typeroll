// The portal's shell reads in the person's interface language: the sidebar's
// menus, the notice after a save, the question before a publication, the
// dashboard, the New site page and the Developer Portal. English is what each
// of them says without labels, exactly as before.
import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES, type SiteVersion } from '@typeroll/shared';
import { labelsFor, translator } from '../../i18n';
import { CORE_SECTIONS, coreLabels, coreLabelsFor } from '../../i18n/core';
import { coreT } from '../../components/publishing-text';
import { diffLines, syncConfirmation, versionMeta, type VersionDiff } from '../../components/VersionPicker';
import { publicationConfirmation, unsavedConfirmation } from '../../components/publishConfirmation';
import { savedMessage } from '../../components/saved-notice';
import { createBlockers, createdNotes, startContents, startPublisher, startSignature, type StartPreview } from '../../components/new-site-template-model';
import NewSiteFromTemplate from '../../components/NewSiteFromTemplate';
import DeveloperExtensions from '../../components/DeveloperExtensions';

const source = (path: string) => fs.readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const sv = coreT(labelsFor('sv', 'core.', 'nav.'));
const none = { added: [], modified: [], deleted: [] };
const diff: VersionDiff = { pages: { added: ['a', 'b'], modified: ['c'], deleted: [] }, partials: none, redirects: none, contentTypes: none, pageTemplates: none, menus: { added: [], modified: [], deleted: ['m'] }, settings: 'modified', siteFields: 'unchanged', totalChanges: 5 };
const preview: StartPreview = {
  source: { name: 'Bakery' }, counts: { pages: 3, global_blocks: 1, menus: 2, media: 12, demo_media: 2, fonts: 1 },
  package: { id: 'bakery', name: 'Bakery', version: '1.0.0', kind: 'site', author: { name: 'Acme' } },
  signature: { status: 'unsigned' }, language: 'sv', needs: { font_licence: false, fonts: [], scripts: true }, warnings: [], errors: [],
};

describe('the shell in the person’s language', () => {
  it('has every shell text in every interface language', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const t = translator(language);
      for (const key of ['core.switcher.versions', 'core.switcher.new_branch', 'core.switcher.meta.production', 'core.switcher.sites', 'core.switcher.status.pending', 'core.saved.publish_now', 'core.publish.test.title', 'core.dashboard.welcome', 'core.new_site.heading', 'core.template.title', 'core.developer.title', 'core.access_notice.view'] as const) {
        expect(t(key), `${language} ${key}`).toBeTruthy();
        if (language === 'sv') expect(t(key), `${language} ${key}`).not.toBe(translator('en')(key));
      }
    }
  });

  it('says what differs on a branch and asks about it in Swedish, in English without a translator', () => {
    expect(diffLines(diff)).toEqual(['Pages: 2 added, 1 changed', 'Menus: 1 deleted', 'Site settings: changed']);
    expect(diffLines(diff, sv)).toEqual(['Sidor: 2 nya, 1 ändrade', 'Menyer: 1 raderade', 'Sajtinställningar: ändrade']);
    expect(syncConfirmation('promote', 'Spring', diff)).toMatchObject({ title: 'Promote “Spring” to Main?', confirmLabel: 'Promote 5 changes' });
    expect(syncConfirmation('promote', 'Spring', diff)).not.toHaveProperty('cancelLabel');
    expect(syncConfirmation('promote', 'Spring', diff, sv)).toMatchObject({ title: 'Föra över ”Spring” till huvudversionen?', confirmLabel: 'För över 5 ändringar', cancelLabel: 'Avbryt', live: true });
    expect(syncConfirmation('reset', 'Spring', { ...diff, totalChanges: 1 }, sv)).toMatchObject({ confirmLabel: 'Släng 1 ändring', danger: true });
    expect(versionMeta({ kind: 'main' } as SiteVersion)).toBe('production');
    expect(versionMeta({ kind: 'branch', robots_blocked: true, last_merged_at: '2026-01-01' } as SiteVersion)).toBe('branch · merged · robots-blocked');
    expect(versionMeta({ kind: 'branch', robots_blocked: true } as SiteVersion, sv)).toBe('gren · dold för sökmotorer');
  });

  it('asks before a publication in Swedish', () => {
    const live = { production: true, live_domains: ['https://cafe.se'], targets: ['https://cafe.se', 'https://www.cafe.se'] };
    expect(publicationConfirmation(live).body[0]).toBe('Visitors of cafe.se see the saved content as soon as the publication finishes. It also updates www.cafe.se.');
    expect(publicationConfirmation(live, sv)).toMatchObject({ title: 'Publicera till din publika sajt cafe.se?', confirmLabel: 'Publicera till cafe.se', cancelLabel: 'Avbryt', live: true });
    expect(publicationConfirmation(null, sv)).toMatchObject({ title: 'Publicera sajten?', confirmLabel: 'Publicera' });
    expect(unsavedConfirmation([{ kind: 'page', id: 'home' }], sv)).toMatchObject({ title: 'Publicera utan dina osparade ändringar?', items: ['page: home'] });
    expect(unsavedConfirmation([])).toMatchObject({ confirmLabel: 'Publish saved content' });
  });

  it('tells about a save in Swedish', () => {
    expect(savedMessage({}, { canPublish: true }).text).toBe('Saved. Visitors see it when the site is published.');
    expect(savedMessage({}, { canPublish: true, t: sv }).text).toBe('Sparat. Besökare ser det när sajten publiceras.');
    expect(savedMessage({ status: 'draft' }, { canPublish: true, t: sv })).toEqual({ text: 'Sparat som utkast. Besökare ser det inte.', publish: false });
    expect(savedMessage({ action: 'deleted' }, { canPublish: false, version: 'Vår', t: sv }).text)
      .toBe('Raderat. Besökare kan se det på adressen för versionen ”Vår” tills sajten publiceras. Någon som får publicera sajten kan göra det.');
    expect(savedMessage({ action: 'deleted' }, { canPublish: false, version: 'Spring' }).text)
      .toBe('Deleted. Visitors can see it at the address of the version “Spring” until the site is published. Someone who may publish this site can do that.');
  });

  it('describes the source of a new site in Swedish', () => {
    expect(startContents(preview)).toBe('3 pages, 1 global block, 2 menus, 12 media files, 1 font family');
    expect(startContents(preview, sv)).toBe('3 sidor, 1 globalt block, 2 menyer, 12 mediefiler, 1 typsnittsfamilj');
    expect(startPublisher(preview, sv)).toBe('Acme (inte verifierad)');
    expect(startSignature(preview, sv)).toMatchObject({ label: 'Osignerad', tone: 'warn', blocks: false });
    expect(startSignature(preview, sv)!.text).toContain('Det uppger att det kommer från Acme');
    expect(createBlockers({ name: '', choice: { kind: 'site' }, preview: null }, sv)).toEqual(['Ge den nya sajten ett namn.', 'Välj sajten att utgå från.']);
    expect(createBlockers({ name: '', choice: { kind: 'site' }, preview: null })).toEqual(['Give the new site a name.', 'Choose the site to start from.']);
    expect(createdNotes({ id: 'x', url: '/x' }, preview, sv)).toEqual(['2 demobilder från mallen är markerade för att bytas ut; de finns i sajtens checklista.']);
    expect(createdNotes({ id: 'x', url: '/x' }, preview)).toEqual(['2 demo images from the template are marked for replacement; the site’s readiness lists them.']);
  });

  it('renders the template form and the Developer Portal in Swedish, in English without labels', () => {
    const swedish = renderToStaticMarkup(createElement(NewSiteFromTemplate, { sites: [{ id: 'cafe', name: 'Café' }], packages: [], labels: coreLabelsFor('sv', 'NewSiteFromTemplate') }));
    for (const text of ['Utgå från en mall eller en annan sajt', 'Sajtens namn', 'En annan sajt i den här organisationen', 'Hela utseendet', 'Skapa sajt från detta', 'Välj en sajt…']) expect(swedish).toContain(text);
    expect(swedish).not.toMatch(/Start from|Site name|The whole look/);
    const english = renderToStaticMarkup(createElement(NewSiteFromTemplate, { sites: [{ id: 'cafe', name: 'Café' }], packages: [] }));
    for (const text of ['Start from a template or another site', 'Site name', 'Another site of this organization', 'The whole look', 'Create site from this']) expect(english).toContain(text);

    const developer = renderToStaticMarkup(createElement(DeveloperExtensions, { labels: coreLabelsFor('sv', 'DeveloperExtensions') }));
    for (const text of ['Skapa tillägg', 'Betrodda ursprung', 'Validera och spara utkast', 'Dina tillägg', 'Inga tillägg är registrerade än.']) expect(developer).toContain(text);
    expect(renderToStaticMarkup(createElement(DeveloperExtensions, {}))).toContain('No Extensions registered yet.');
  });

  it('gets its words from the layout and the pages', () => {
    const layout = source('layouts/AppLayout.astro');
    expect(layout).toContain("const switcherLabels = labelsFor(language, 'core.switcher.', 'core.common.', 'nav.');");
    expect(layout).toContain("const savedLabels = labelsFor(language, 'core.saved.', 'core.publish.', 'core.common.', 'system.visibility.');");
    expect(layout).toContain('labels={savedLabels}');
    expect(layout).toContain("translatedPlural={accessGroup.words.plural.toLowerCase() === 'workspaces' ? t('core.switcher.workspaces') : undefined}");
    expect(layout).toContain("data-session-ended-text={t('core.layout.session_ended')}");
    expect(layout).not.toMatch(/>\s*(Invited|Shared) · /);
    const dashboard = source('pages/app/index.astro');
    expect(dashboard).toContain("<AppLayout title={t('nav.dashboard')}");
    expect(dashboard).toContain("t('core.dashboard.welcome', { name: session.displayName ?? session.email })");
    expect(dashboard).not.toMatch(/>(Your sites|Shared with you|Demo sites|No sites yet|Accept|Decline)</);
    const newSite = source('pages/app/sites/new.astro');
    expect(newSite).toContain("labels={coreLabelsFor(language, 'NewSiteFromTemplate')}");
    expect(newSite).not.toMatch(/>(Create site|Start from scratch|Site name|Migrate from WordPress)</);
    expect(source('pages/app/developer/index.astro')).toContain("labels={coreLabelsFor(language, 'DeveloperExtensions')}");
    expect(source('components/OrganizationAccessNotice.astro')).toContain("t('core.access_notice.view')");
    expect(source('pages/app/switch.ts')).toContain("say('core.switch.heading')");
  });

  it('hands a shared component the sections it reads, with the common words', () => {
    for (const [component, sections] of Object.entries(CORE_SECTIONS)) {
      const labels = coreLabelsFor('sv', component as keyof typeof CORE_SECTIONS);
      expect(labels.language).toBe('sv');
      expect(labels.messages['core.common.cancel'], component).toBe('Avbryt');
      for (const section of sections) expect(Object.keys(labels.messages).some(key => key.startsWith(`core.${section}.`)), `${component} ${section}`).toBe(true);
    }
    expect(Object.keys(coreLabels('sv', 'dns').messages).every(key => key.startsWith('core.dns.') || key.startsWith('core.common.'))).toBe(true);
  });
});
