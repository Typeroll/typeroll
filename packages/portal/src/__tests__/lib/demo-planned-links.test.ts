import { beforeEach, describe, expect, it } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Page, Site, SiteVersion } from '@typeroll/shared';

const ORG = 'orgone';
const SITE = 'gifdemo';

async function seed(kind: 'demo' | null): Promise<Site & { id: string }> {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  const store = getStore();
  const site = { id: SITE, name: 'GIF Sundsvall', created_at: new Date().toISOString(), domain: 'gif.example.test', ...(kind ? { kind } : {}) } as Site & { id: string };
  await store.setDoc(paths.site(ORG, SITE), site);
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  await store.setDoc(paths.settings(ORG, SITE, MAIN_VERSION_ID), { language: 'sv', trailing_slash: 'always' });
  await store.setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/home`, {
    id: 'home', title: 'Hem', slug: '', content_mode: 'html', status: 'published',
    html_content: '<p><a class="btn" href="/om-oss/">Om oss</a> <a class="btn" href="/matcher/">Matcher</a> <a href="/gammal/">Gammal</a> <a href="https://gif.example.test/nyheter/">Nyheter</a> <a href="https://example.com/">Extern</a> <a href="mailto:info@example.test">E-post</a></p>',
  } satisfies Page);
  await store.setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/om-oss`, {
    id: 'om-oss', title: 'Om oss', slug: 'om-oss', content_mode: 'html', status: 'published', html_content: '<p>Om oss</p>',
  } satisfies Page);
  await store.setDoc(`${paths.pages(ORG, SITE, MAIN_VERSION_ID)}/kalender`, {
    id: 'kalender', title: 'Kalender', slug: 'kalender', content_mode: 'html', status: 'draft', html_content: '<p><a href="/biljetter/">Biljetter</a></p>',
  } satisfies Page);
  await store.setDoc(`${paths.redirects(ORG, SITE, MAIN_VERSION_ID)}/gammal`, { from_path: '/gammal/', to_path: '/om-oss/', status_code: 301 });
  await store.setDoc(paths.partial(ORG, SITE, 'header', MAIN_VERSION_ID), {
    name: 'Header', kind: 'header', status: 'published', content_mode: 'html',
    html_content: '<nav><a href="/">Hem</a><a href="/nyheter/">Nyheter</a><a href="/kalender/">Kalender</a></nav>',
  });
  return site;
}

const previewOptions = { allowScripts: true, browseRoot: `/preview/${SITE}`, embedSuffix: '?t=test' };

describe('demo site planned links in previews', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('marks links to pages the publication would not have, before rewriting them for the preview', async () => {
    await seed('demo');
    const { renderPreview } = await import('../../lib/render-preview');
    const html = (await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID, previewOptions))!;
    expect(html).toContain(`<a data-tr-planned aria-haspopup="dialog" href="/preview/${SITE}/nyheter/?t=test">Nyheter</a>`);
    expect(html).toContain(`<a data-tr-planned aria-haspopup="dialog" class="btn" href="/preview/${SITE}/matcher/?t=test">Matcher</a>`);
    // A draft Page is not published, so a link to it is planned too; absolute links on the site's own domain count.
    expect(html).toContain(`<a data-tr-planned aria-haspopup="dialog" href="/preview/${SITE}/kalender/?t=test">Kalender</a>`);
    expect(html).toContain('<a data-tr-planned aria-haspopup="dialog" href="https://gif.example.test/nyheter/">Nyheter</a>');
    // Existing pages, redirects that arrive, other sites and mail links are untouched.
    expect(html).toContain(`<a class="btn" href="/preview/${SITE}/om-oss/?t=test">Om oss</a>`);
    expect(html).toContain(`<a href="/preview/${SITE}/gammal/?t=test">Gammal</a>`);
    expect(html).toContain('<a href="https://example.com/">Extern</a>');
    expect(html).toContain('<a href="mailto:info@example.test">E-post</a>');
    expect(html.split('<script data-tr-planned-links>').length).toBe(2);
    expect(html).toContain('Den här sidan är inte byggd än');
  });

  it('leaves ordinary sites and script-free previews exactly as before', async () => {
    await seed(null);
    const { renderPreview } = await import('../../lib/render-preview');
    const ordinary = (await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID, previewOptions))!;
    expect(ordinary).not.toContain('data-tr-planned');
    expect(ordinary).toContain(`<a href="/preview/${SITE}/nyheter/?t=test">Nyheter</a>`);

    await seed('demo');
    const { renderPreview: renderAgain } = await import('../../lib/render-preview');
    const canvas = (await renderAgain(ORG, SITE, 'home', MAIN_VERSION_ID, { ...previewOptions, allowScripts: false }))!;
    expect(canvas).not.toContain('data-tr-planned');
  });
});

describe('demo site planned links as a job warning', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('lists the planned paths of a demo, leaving out links on draft pages', async () => {
    const site = await seed('demo');
    const { getStore } = await import('../../lib/datastore');
    const { demoPlannedLinkWarnings } = await import('../../lib/publishing/demo-planned-links');
    const warnings = await demoPlannedLinkWarnings({ store: getStore(), orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site, trailingSlash: 'always' });
    expect(warnings).toEqual([
      'Demo site: 3 linked pages are not built yet (/kalender/, /matcher/, /nyheter/). They publish as planned links that open a "not built yet" notice. An ordinary site fails publication on such links, so build or remove them before promoting the demo.',
    ]);
  });

  it('gives an ordinary (or promoted) site no such warning', async () => {
    const site = await seed(null);
    const { getStore } = await import('../../lib/datastore');
    const { demoPlannedLinkWarnings } = await import('../../lib/publishing/demo-planned-links');
    expect(await demoPlannedLinkWarnings({ store: getStore(), orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site })).toEqual([]);
  });

  it('shortens long lists', async () => {
    const { demoPlannedLinkWarning } = await import('../../lib/publishing/demo-planned-links');
    const paths = Array.from({ length: 23 }, (_, index) => `/sida-${String(index).padStart(2, '0')}/`);
    expect(demoPlannedLinkWarning(paths)).toContain('/sida-19/ and 3 more)');
    expect(demoPlannedLinkWarning([])).toBeNull();
    expect(demoPlannedLinkWarning(['/nyheter/'])).toMatch(/^Demo site: 1 linked page is not built yet \(\/nyheter\/\)/);
  });
});

describe('promoting a demo', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('drops planned links everywhere: preview, job warnings and the projected publication', async () => {
    const demo = await seed('demo');
    const { getStore } = await import('../../lib/datastore');
    const { promoteDemoSite } = await import('../../lib/site-promotion');
    expect((await promoteDemoSite({ ownerOrgId: ORG, site: demo })).body).toMatchObject({ promoted: true });
    const promoted = (await getStore().getDoc<Site>(paths.site(ORG, SITE)))!;
    const { renderPreview } = await import('../../lib/render-preview');
    expect(await renderPreview(ORG, SITE, 'home', MAIN_VERSION_ID, previewOptions)).not.toContain('data-tr-planned');
    const { demoPlannedLinkWarnings } = await import('../../lib/publishing/demo-planned-links');
    expect(await demoPlannedLinkWarnings({ store: getStore(), orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site: { ...promoted, id: SITE } })).toEqual([]);
    const { withSiteKind } = await import('../../../../../scripts/lib/static-publication.mjs');
    // A domain change after promotion republishes the demo's last snapshot without its kind.
    expect(withSiteKind({ name: 'GIF Sundsvall', domain: 'gif.example.test', kind: 'demo' }, promoted)).toEqual({ name: 'GIF Sundsvall', domain: 'gif.example.test' });
  });
});
