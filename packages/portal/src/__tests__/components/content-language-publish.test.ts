// The Site overview, the Pages list and the publishing controls in the
// person's interface language: their words come from the content catalog
// (groups overview, pages, publish), and English is what they say without labels.
import { describe, expect, it } from 'vitest';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { PORTAL_CATALOGS, labelsFor } from '../../i18n';
import { ContentLabelsProvider, contentTranslator } from '../../components/content-i18n';
import DeployBanner from '../../components/DeployBanner';
import SiteReadiness, { deliveryText } from '../../components/SiteReadiness';
import SharePreviewLink from '../../components/SharePreviewLink';
import { HandoverCard, HandoverStartView } from '../../components/HandoverStartView';
import { PageSettingsForms, deleteConfirmation, type PageActionTarget } from '../../components/PageActions';
import { PublicationReceiptView, receiptHeadline } from '../../components/PublicationReceiptView';
import { DeployErrorView } from '../../components/DeployErrorView';
import { PublicationLinkWarnings } from '../../components/PublicationLinkWarnings';
import { PAGE_STATUS_OPTIONS, SIMPLE_STATUS_OPTIONS, changeSummary, deployButtonState, localizedStatusOptions, recordStatusOptions } from '../../components/PublishMenu';
import { RETRY_LABEL, NO_PUBLISH_TEXT, retryLabel, uploadRetryRefusal } from '../../components/publicationRetry';
import { readinessAction } from '../../components/readiness-actions';
import { changeLabel } from '../../components/ReviewChanges';
import { timeAgo } from '../../components/publish-words';
import { PROMOTION_WORDS, promotionFailureMessage } from '../../lib/site-promotion-form';
import { visibilityRowWords } from '../../lib/content-visibility-words';
import { translator } from '../../i18n';
import type { PublicationReceipt } from '../../lib/publishing/publication-receipt';

const read = (path: string) => fs.readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8');
const swedish = labelsFor('sv', 'content.');
const sv = contentTranslator(swedish);
const inSwedish = (element: ReactElement) => renderToStaticMarkup(createElement(ContentLabelsProvider, { labels: swedish }, element));
const GROUPS = ['content.overview.', 'content.pages.', 'content.publish.'];
const keys = Object.keys(PORTAL_CATALOGS.en).filter(key => GROUPS.some(group => key.startsWith(group)));

const page: PageActionTarget = { id: 'about', title: 'About us', status: 'published', address: '/about', source: 'slug', slug: 'about', pattern: '/{slug}', content_type_label: 'Page', date_published: '2026-11-01T00:00:00.000Z' };
const receipt = {
  job_id: 'job1', website: 'https://example.test', unchanged: false, note: null,
  checks: Object.fromEntries(['pages', 'internal_links', 'published_files', 'media', 'redirects'].map(name => [name, { status: name === 'redirects' ? 'not_applicable' : 'passed', summary: '', checked_at: null, count: null }])),
  changed_pages: { compared: true, total: 2, added: 1, changed: 1, removed: 0, sample: ['/about'], truncated: false },
  remaining_checks: [{ check: 'visual_review', sample_size: 1, why: '', how: '' }], request_policy: { message: '' },
} as unknown as PublicationReceipt;

describe('the catalog of the overview, the page list and publishing', () => {
  it('has every text in every interface language', () => {
    expect(keys.length).toBeGreaterThan(400);
    for (const language of INTERFACE_LANGUAGES) for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
  });

  it('gives the promote form every word its script reads', () => {
    for (const [word, english] of Object.entries(PROMOTION_WORDS)) {
      expect(PORTAL_CATALOGS.en[`content.overview.promote.script.${word}`], word).toBe(english);
      expect(PORTAL_CATALOGS.sv[`content.overview.promote.script.${word}`], word).not.toBe(english);
    }
    const words = Object.fromEntries(Object.keys(PROMOTION_WORDS).map(word => [word, PORTAL_CATALOGS.sv[`content.overview.promote.script.${word}`]!])) as typeof PROMOTION_WORDS;
    expect(promotionFailureMessage(403, null, words)).toContain('behörighet');
    expect(promotionFailureMessage(0, null, words)).toBe('Det gick inte att göra sajten till en riktig sajt (nätverksfel). Försök igen.');
    expect(promotionFailureMessage(0, null)).toBe('Could not make the site a website (network error). Try again.');
    expect(promotionFailureMessage(409, { error: 'Archived.' })).toBe('The site could not be made a website: Archived.');
  });
});

describe('the pages', () => {
  const overview = read('../../pages/app/sites/[siteId]/index.astro');
  const list = read('../../pages/app/sites/[siteId]/pages/index.astro');

  it('read their own words from the catalog and hand the components their labels', () => {
    for (const source of [overview, list]) expect(source).toContain('const i18n = contentPage(Astro);');
    expect(overview).toContain("{t('content.overview.recent_pages')}");
    expect(overview).toContain("labels={i18n.labels('publish', 'editor')}");
    expect(overview).toContain("<SiteReadiness client:load siteId={siteId} labels={i18n.labels('overview', 'publish')} />");
    expect(overview).toContain("<DeployHistory client:load siteId={siteId} labels={i18n.labels('publish')} />");
    expect(overview).toContain('data-words={JSON.stringify(promotionWords)}');
    expect(list).toContain("<AppLayout title={`${t('content.pages.title')} — ${site.name}`} siteId={siteId}>");
    expect(list).toContain("<PageListActions client:load siteId={siteId} pages={actionTargets} labels={i18n.labels('pages', 'publish')} />");
    expect(list).toContain("<DeploymentNotice client:load siteId={siteId} labels={i18n.labels('publish')} />");
    for (const english of ['>Recent pages<', '>Manage pages<', '>Demo site<', 'Pages in this version']) expect(overview).not.toContain(english);
    for (const english of ['>Filter<', '+ New page', 'No pages yet.', 'placeholder="Page title"', 'Search title or URL']) expect(list).not.toContain(english);
  });

  it('name a row\'s visibility in the language given', () => {
    const t = translator('sv');
    expect(visibilityRowWords({ state: 'waiting', earlier_version_visible: true }, 'published', t)).toEqual({ label: 'Synlig, tidigare version', note: 'Väntar tills sajten publiceras', tone: 'waiting' });
    expect(visibilityRowWords({ state: 'scheduled', earlier_version_visible: false, scheduled: { at: '2026-12-07T13:30:00.000Z' } as never }, 'draft', t, () => '7 dec. 14:30')).toMatchObject({ label: 'Schemalagd', note: 'Blir synlig 7 dec. 14:30' });
    expect(visibilityRowWords(null, 'published', t).label).toBe('Sparad');
    expect(visibilityRowWords({ state: 'visible', earlier_version_visible: true }, 'published', translator('en'))).toEqual({ label: 'Visible', note: null, tone: 'visible' });
  });
});

describe('the overview\'s components', () => {
  it('show the publication banner in Swedish, English without labels', () => {
    const props = { siteId: 'cafe', pendingPages: 2, pendingPartials: 1, totalPending: 3, visibleNow: 2, lastDeployedAt: '2026-01-01T00:00:00.000Z' };
    const html = renderToStaticMarkup(createElement(DeployBanner, { ...props, labels: swedish }));
    expect(html).toContain('2 sidor och 1 block har ändrats sedan den senaste publiceringen. Besökare ser inte ändringarna än.');
    expect(html).toContain('2 ändrade poster syns redan i listor som uppdateras direkt.');
    expect(html).not.toContain('edited since the last publication');
    const english = renderToStaticMarkup(createElement(DeployBanner, props));
    expect(english).toContain('2 pages and 1 block edited since the last publication. Visitors do not see the changes yet.');
    expect(english).toContain('2 changed records are already visible in lists that update at once. Publishing updates search and other pages too.');
    expect(renderToStaticMarkup(createElement(DeployBanner, { ...props, totalPending: 0, lastDeployedAt: null, labels: swedish }))).toContain('Den här sajten har aldrig publicerats.');
  });

  it('show launch readiness, the preview link and the handover in Swedish', () => {
    const readiness = renderToStaticMarkup(createElement(SiteReadiness, { siteId: 'cafe', labels: swedish }));
    expect(readiness).toContain('Redo för lansering');
    expect(readiness).toContain('Inget här hindrar publicering.');
    expect(readiness).not.toMatch(/Launch readiness|Check readiness/);
    expect(renderToStaticMarkup(createElement(SiteReadiness, { siteId: 'cafe' }))).toContain('Checks what the site needs to be found, shared and understood. Nothing here blocks publishing.');
    expect(deliveryText({ status: 'failed', address: null }, sv).heading).toBe('Inte redo att levereras');
    expect(deliveryText({ status: 'passed', address: null }).heading).toBe('Measured and passed');
    expect(readinessAction({ id: 'favicon', status: 'suggestion', message: '', fix: '' }, 'cafe', sv)).toMatchObject({ hrefLabel: 'Öppna Allmänna inställningar', href: '/app/sites/cafe/settings?section=general#setting-favicon' });
    expect(readinessAction({ id: 'favicon', status: 'suggestion', message: '', fix: '' }, 'cafe').text).toBe('Choose a square icon as the Favicon in General settings.');

    const share = renderToStaticMarkup(createElement(SharePreviewLink, { siteId: 'cafe', versionId: 'main', labels: swedish }));
    expect(share).toContain('Dela en förhandsvisning');
    expect(share).toContain('Förhandsvisa sajten');
    expect(renderToStaticMarkup(createElement(SharePreviewLink, { siteId: 'cafe', versionId: 'main' }))).toContain('Share a preview');

    const handover = { checklist: [{ id: 'a', label: 'Logo', done: true }, { id: 'b', label: 'Texts', done: false }], lock_structure: true, handed_over_at: '2026-11-07T12:00:00Z' };
    const start = renderToStaticMarkup(createElement(HandoverStartView, { siteId: 'cafe', siteName: 'Café', handover: handover as never, startPage: { id: 'home', title: 'Home' }, pages: [{ id: 'p', title: '' }], locked: true, labels: swedish }));
    expect(start).toContain('Välkommen till Café');
    expect(start).toContain('Sajtens struktur är låst; du kan redigera text och bilder.');
    expect(start).toContain('Börja redigera Home');
    expect(start).toContain('1 av 2 klara');
    expect(start).toContain('(utan rubrik)');
    expect(start).not.toMatch(/Welcome to|Your pages|>Checklist </);
    const card = renderToStaticMarkup(createElement(HandoverCard, { siteId: 'cafe', handover: handover as never, labels: swedish }));
    expect(card).toContain('Överlämning');
    expect(card).toContain('strukturen är låst för redaktörer');
    expect(card).toContain('Redigera överlämning');
    expect(renderToStaticMarkup(createElement(HandoverCard, { siteId: 'cafe', handover: handover as never }))).toContain('structure locked for editors');
  });
});

describe('page actions', () => {
  it('show the page settings in Swedish, English without labels', () => {
    const html = renderToStaticMarkup(createElement(PageSettingsForms, { siteId: 'cafe', page, listUrl: '/app/sites/cafe/pages', labels: swedish }));
    for (const text of ['Adress: <code>/about</code>', 'Små bokstäver, siffror och bindestreck.', 'Ändra adress', 'Publiceringsdatum', 'Spara datum', 'Ta bort datum', 'Duplicera sidan', 'Radera sidan…']) expect(html).toContain(text);
    expect(html).toContain('lägger Typeroll till en permanent omdirigering (301) från <code>/about</code> till den nya adressen');
    expect(html).not.toMatch(/Change address|Publication date|Delete page|Duplicate page/);
    const english = renderToStaticMarkup(createElement(PageSettingsForms, { siteId: 'cafe', page, listUrl: '/app/sites/cafe/pages' }));
    for (const text of ['Address: <code>/about</code>', 'Change address', 'Publication date', 'Save date', 'Remove date', 'Duplicate page', 'Delete page…']) expect(english).toContain(text);
    expect(english).toContain('When you change it, Typeroll adds a permanent redirect (301) from <code>/about</code> to the new address, so links and search results keep working.');
  });

  it('ask before deleting in the language given', () => {
    const asked = deleteConfirmation(page, sv);
    expect(asked.title).toBe('Radera ”About us”?');
    expect(asked.confirmLabel).toBe('Radera sidan');
    expect(asked.body[1]).toContain('Därefter visar /about ”Sidan hittades inte”');
    expect(deleteConfirmation(page)).toMatchObject({ title: 'Delete “About us”?', confirmLabel: 'Delete page' });
  });
});

describe('publishing', () => {
  it('names the visibility choices in the language given, whoever built them', () => {
    expect(localizedStatusOptions(PAGE_STATUS_OPTIONS, sv).map(option => option.label)).toEqual(['Utkast', 'Under granskning', 'Olistad', 'Synlig']);
    expect(localizedStatusOptions(SIMPLE_STATUS_OPTIONS, sv)[1]).toEqual({ value: 'published', label: 'Synlig', description: 'Besökare ser den när sajten publiceras. Det här valet publicerar inte sajten.' });
    expect(localizedStatusOptions(recordStatusOptions(true), sv)[0]!.description).toBe('Besökare ser den inte. Listor som uppdateras direkt tar bort den inom ungefär en minut; andra listor när sajten publiceras.');
    const own = [{ value: 'draft', label: 'Hidden', description: 'An app said so.' }];
    expect(localizedStatusOptions(own, sv)).toEqual(own);
    expect(PAGE_STATUS_OPTIONS[3]).toEqual({ value: 'published', label: 'Visible', description: 'Visitors see it when the site is published. Choosing this does not publish the site.' });
    expect(recordStatusOptions(false)[2]!.description).toBe('No list shows it. Lists leave it out when the site is published.');
  });

  it('says what the next publication holds and what the button does', () => {
    const changes = { total: 3, never_deployed: false, changes: [1, 2, 3].map(id => ({ kind: 'page', id: String(id), title: '', date_updated: '', will_deploy: true })) };
    expect(changeSummary(changes, sv)).toBe('3 objekt har ändrats sedan den senaste publiceringen.');
    expect(changeSummary(changes)).toBe('3 items changed since the last publication.');
    expect(deployButtonState({ job: null, changes: changes as never, ranHere: false }, sv).label).toBe('Publicera 3 ändringar');
    expect(deployButtonState({ job: null, changes: { ...changes, total: 1, changes: changes.changes.slice(0, 1) } as never, ranHere: false }, sv).label).toBe('Publicera 1 ändring');
    expect(deployButtonState({ job: null, changes: null, lastDeployedAt: null, ranHere: false }).label).toBe('Publish the site');
    expect(deployButtonState({ job: { status: 'queued' }, changes: null, ranHere: false }, sv).label).toBe('I kö…');
  });

  it('keeps the retry words in English for callers without a translator', () => {
    expect(RETRY_LABEL).toEqual({ upload: 'Retry upload', verification: 'Retry verification' });
    expect(NO_PUBLISH_TEXT).toBe('Publishing this site needs the publish permission. Ask someone who can publish it.');
    expect(retryLabel('upload', sv)).toBe('Försök ladda upp igen');
    expect(uploadRetryRefusal('upload_retry_conflict', undefined, sv)).toContain('Publicera igen');
    expect(uploadRetryRefusal(undefined, undefined)).toBe('The upload could not be retried. Publish again.');
  });

  it('shows a receipt, a failed publication and link warnings in Swedish', () => {
    expect(receiptHeadline(receipt, sv)).toBe('Verifierat av Typeroll: 5 av 5 kontroller · 2 sidor ändrade');
    const shown = inSwedish(createElement(PublicationReceiptView, { siteId: 'cafe', receipt }));
    for (const text of ['Byggda sidor: Verifierad', 'Omdirigeringar: Inga', 'Ändrade sidor', '1 nya, 1 ändrade, 0 borttagna', 'Titta på sidorna (1 objekt):']) expect(shown).toContain(text);
    expect(renderToStaticMarkup(createElement(PublicationReceiptView, { siteId: 'cafe', receipt }))).toContain('Pages built: Verified');

    const error = { text: 'Server text.', issues: [{ text: 'A link is broken.', action: '', pages: [{ path: '/a', href: '/edit/a' }, { path: '/b' }], more: 1, used: false, others: [{ path: '/c' }] }], unlisted: 2, technical: 'raw' };
    const failed = inSwedish(createElement(DeployErrorView, { error: error as never }));
    for (const text of ['Finns på 3 sidor:', 'och 1 till', 'Visa den andra sidan', '2 problem till hittades.', 'Tekniska detaljer', 'title="Öppna den här sidan i redigeraren"']) expect(failed).toContain(text);
    // What the server said stays as it was sent.
    expect(failed).toContain('Server text.');
    const english = renderToStaticMarkup(createElement(DeployErrorView, { error: error as never }));
    for (const text of ['Found on 3 pages: ', ' and 1 more.', 'Show the other 1 page', '2 more problems were found. Fix these first; the next publication lists the rest.']) expect(english).toContain(text);

    const warnings = [{ message: 'Odd link', href: 'htp://x', from: 'menu:main', path: null, page_id: null, page_title: null, block_id: 'b1', block_type: null, field: 'url' }];
    const links = inSwedish(createElement(PublicationLinkWarnings, { siteId: 'cafe', warnings: warnings as never, total: 3 }));
    for (const text of ['Länkvarningar: 3 länkar att kontrollera', 'Meny', 'block b1 · fältet url', '2 länkar till visas inte här.']) expect(links).toContain(text);
    expect(renderToStaticMarkup(createElement(PublicationLinkWarnings, { siteId: 'cafe', warnings: warnings as never, total: 3 }))).toContain('Link warnings: 3 links to check');
  });

  it('writes changes and times in the language given', () => {
    expect(changeLabel({ kind: 'moved', type: 'core/unknown', block_id: 'b' } as never, sv)).toBe('Flyttat: unknown');
    expect(changeLabel({ kind: 'moved', type: 'core/unknown', block_id: 'b' } as never)).toBe('Moved: unknown');
    const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
    expect(timeAgo(ago(0), sv, 'sv')).toBe('nyss');
    expect(timeAgo(ago(5), sv, 'sv')).toBe('för 5 min sedan');
    expect(timeAgo(ago(5))).toBe('5 min ago');
    expect(timeAgo(ago(60 * 5))).toBe('5 h ago');
    expect(timeAgo(ago(60 * 24 * 3))).toBe('3 d ago');
  });

  it('reads its words through the content translator', () => {
    const menu = read('../../components/PublishMenu.tsx');
    expect(menu).toContain('const t = useContentT(), language = useContentLanguage();');
    expect(menu).toContain('const statusOptions = localizedStatusOptions(givenStatusOptions, t);');
    for (const english of ['>Publishing<', 'All changes saved\n', 'Live URL ↗\n', "'Publish again'", 'Checking what changed…']) expect(menu).not.toContain(english);
    for (const file of ['DeployHistory', 'DeploymentNotice', 'SiteReadiness', 'SharePreviewLink', 'DeployBanner', 'PageActions']) expect(read(`../../components/${file}.tsx`), file).toContain('withContentLabels(');
  });
});
