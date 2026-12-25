import { describe, expect, it } from 'vitest';
import { defaultSiteSettings, type Block, type Media, type Page, type Partial as PartialDoc, type SiteSettings } from '@typeroll/shared';
import { createRequire } from 'node:module';
import { buildSiteReadiness, countH1, DELIVERY_ITEM_IDS, MAX_PAGE_HTML_BYTES, READINESS_ITEM_IDS, shareImageProblem, type ReadinessInput } from '../../lib/site-readiness';
import { compareZoneAiPolicy, readZoneAiPolicy, type ZoneAiPolicy } from '../../lib/publishing/zone-ai-policy';

const heading = (text: string, level = 'h2'): Block => ({ id: text, type: 'core/heading', data: { text, level } });
const page = (id: string, path: string, extra: Partial<Page> = {}): Page => ({
  id, title: id, slug: id, path, status: 'published', content_mode: 'blocks',
  blocks: [heading(`${id} title`, 'h1')], seo_description: `About ${id}.`, ...extra,
} as Page);
const nav = (paths: string[]): PartialDoc => ({ id: 'header', name: 'Header', kind: 'header', status: 'published',
  blocks: [{ id: 'nav', type: 'core/navigation_links', data: { links: paths.map(href => ({ label: href, href })) } }] } as unknown as PartialDoc);

function input(overrides: Partial<ReadinessInput> = {}, settings: Partial<SiteSettings> = {}): ReadinessInput {
  const pages = overrides.pages ?? [page('home', '/'), page('about', '/about/'), page('contact', '/contact/'), page('privacy', '/privacy/')];
  return {
    siteId: 'site', now: new Date('2026-11-01T12:00:00Z'),
    settings: { ...defaultSiteSettings, site_name: 'Acme', logo: '/logo.png', favicon: '/favicon.png', default_og_image: 'https://cdn.example/share.png',
      organization: { name: 'Acme', same_as: ['https://github.com/acme'] }, scripts_head: '<meta name="google-site-verification" content="x">', ...settings },
    pages, partials: overrides.partials ?? [nav(['/about/', '/contact/', '/privacy/'])], templates: [], contentTypes: [], blockTypes: [], menus: overrides.menus, siteFields: overrides.siteFields, snippets: overrides.snippets, liveFiles: overrides.liveFiles,
    media: overrides.media ?? [], apps: 'apps' in overrides ? overrides.apps! : { apps: { analytics: { enabled: true, config: { beacon_token: 'token', site_tag: 'tag' } } } } as never,
    analyticsSite: 'analyticsSite' in overrides ? overrides.analyticsSite : { status: 'ok', message: 'Cloudflare has the Web Analytics site tag enabled.', next_step: 'None needed.' },
    links: overrides.links ?? { links: ['/about/', '/contact/', '/privacy/'].map(path => ({ from: 'partial:header', path })) },
    zone: overrides.zone ?? { status: 'no_host' }, transportCompression: 'transportCompression' in overrides ? overrides.transportCompression
      : { state: 'enabled', code: 'rule_verified', message: 'Rule verified.', hosts: ['www.example.com'], checked_at: '2026-11-01T12:00:00Z',
        observed: { checked_at: '2026-11-01T12:01:00Z', url: 'https://www.example.com/', content_encoding: null, no_transform: false, answered: true, body_bytes: 90_000, gzip_bytes: 18_000 } },
    embedChecks: overrides.embedChecks ?? null,
  };
}
const byId = (report: ReturnType<typeof buildSiteReadiness>) => Object.fromEntries(report.items.map(item => [item.id, item]));

describe('live content readiness', () => {
  const fields = { groups: [{ id: 'shop', label: 'Shop', fields: [{ name: 'delivery_days', type: 'number', label: 'Delivery days', live: true },
    { name: 'opening_hours', type: 'object', label: 'Opening hours', presentation: 'opening_hours', fields: [{ name: 'note', type: 'text', label: 'Note' }] }] }], values: {} } as never;
  const lunch = { id: 'lunch', name: 'Lunch', kind: 'dated', entries: [] } as never;

  it('warns when snippets or live fields have nowhere to be served', () => {
    const warned = byId(buildSiteReadiness(input({ snippets: [lunch], siteFields: fields, liveFiles: { base_url: null, reason: 'The site has no media host.' } })));
    expect(warned.live_snippets).toMatchObject({ status: 'warning', details: ['Snippet: Lunch (lunch)', 'Live site field: delivery_days'] });
    expect(warned.live_snippets.message).toContain('only when the site is published');
    expect(warned.live_snippets.guide).toMatch(/#live-snippets$/);
    expect(byId(buildSiteReadiness(input({ snippets: [lunch], liveFiles: { base_url: 'https://media.example.com/live' } }))).live_snippets.status).toBe('ok');
    expect(byId(buildSiteReadiness(input())).live_snippets).toMatchObject({ status: 'ok', message: 'The site has no live snippets.' });
  });

  it('asks an older site without a time zone to choose one when it shows opening hours or dated snippets', () => {
    const missing = byId(buildSiteReadiness(input({ snippets: [lunch], siteFields: fields }, { time_zone: undefined })));
    expect(missing.time_zone).toMatchObject({ status: 'warning', details: ['Site field: Opening hours (opening_hours)', 'Dated snippet: Lunch (lunch)'] });
    expect(missing.time_zone.fix).toBe('Choose the site\'s time zone in Settings, next to Language. It decides which day and hour it is at the business.');
    expect(byId(buildSiteReadiness(input({ snippets: [lunch] }, { time_zone: 'Europe/Oslo' }))).time_zone.status).toBe('ok');
    expect(byId(buildSiteReadiness(input({}, { time_zone: undefined }))).time_zone.status).toBe('ok');
  });
});

describe('empty required fields', () => {
  it('names each block with a required field left empty and links to it in the editor', () => {
    const pages = [page('home', '/'), page('about', '/about/', { blocks: [heading('About us', 'h1'), { id: 'cta', type: 'core/button', data: { label: 'Book now' } }] as Block[] })];
    const templates = [{ id: 'campaign', name: 'campaign', label: 'Campaign', status: 'published', blocks: [{ id: 'img', type: 'core/image', data: {} }] }] as never;
    const report = byId(buildSiteReadiness({ ...input({ pages }), templates }));
    expect(report.empty_required_fields).toMatchObject({
      status: 'warning',
      details: ['about (/about/): the Button block "Book now" has no "Link to"', 'Page template Campaign: the Image block has no "Image"'],
      links: [{ label: 'about', href: '/app/sites/site/pages/about?block=cta' }, { label: 'Campaign', href: '/app/sites/site/templates/campaign?block=img' }],
    });
    expect(report.empty_required_fields.message).toMatch(/^2 blocks have a required field left empty/);
    expect(report.empty_required_fields.guide).toMatch(/#empty-required-fields$/);
    expect(byId(buildSiteReadiness(input())).empty_required_fields.status).toBe('ok');
  });
});

describe('site launch readiness', () => {
  it('counts the Home of an older site as the home page, as its publication does', () => {
    const legacy = page('home', undefined as never, { slug: 'home' });
    delete (legacy as Partial<Page>).path;
    const report = byId(buildSiteReadiness(input({ pages: [legacy, page('about', '/about/'), page('contact', '/contact/'), page('privacy', '/privacy/')] })));
    expect(report.home_description.status).toBe('ok');
    const missing = byId(buildSiteReadiness(input({ pages: [page('about', '/about/')] })));
    expect(missing.home_description).toMatchObject({ status: 'warning', code: 'home_page_missing' });
    expect(missing.home_description.message).toContain('a publication stops until it has one');
  });

  it('returns every item id once, in contract order, with guide links', () => {
    const report = buildSiteReadiness(input());
    expect(report.items.map(item => item.id)).toEqual([...READINESS_ITEM_IDS]);
    expect(report.items.every(item => item.guide === `https://typeroll.com/docs/guides/launch-checklist/#${item.id.replace(/_/g, '-')}`)).toBe(true);
    expect(report.summary.ok + report.summary.suggestions + report.summary.warnings).toBe(READINESS_ITEM_IDS.length);
    expect(report.checked_at).toBe('2026-11-01T12:00:00.000Z');
  });

  it('passes a well-prepared site except for what it cannot know', () => {
    const items = byId(buildSiteReadiness(input()));
    const open = Object.values(items).filter(item => item.status !== 'ok').map(item => item.id);
    expect(open).toEqual([]);
  });

  it('treats a missing default share image as a suggestion and an SVG or small image as a warning', () => {
    expect(byId(buildSiteReadiness(input({}, { default_og_image: undefined }))).share_image.status).toBe('suggestion');
    expect(byId(buildSiteReadiness(input({}, { default_og_image: 'https://typeroll.com/og.svg' }))).share_image).toMatchObject({ status: 'warning', message: expect.stringContaining('SVG') });
    const media = [{ id: 'm', cdn_url: 'https://cdn.example/share.png', width: 400 } as Media];
    expect(byId(buildSiteReadiness(input({ media }))).share_image.message).toContain('400 px');
    expect(shareImageProblem('https://cdn.example/share.png', [])).toBeNull();
  });

  it('warns about menu items left out of the published site and locations filled twice', () => {
    const pages = [page('home', '/'), page('about', '/about/'), page('contact', '/contact/'), page('privacy', '/privacy/'), page('wip', '/wip/', { status: 'draft' })];
    const menus = [
      { id: 'main', name: 'Main', locations: ['primary'], items: [{ id: 'a', type: 'page' as const, page_id: 'about' }, { id: 'b', type: 'page' as const, page_id: 'gone' }] },
      { id: 'other', name: 'Other', locations: ['primary'], items: [{ id: 'c', type: 'url' as const, href: '/x/', label: 'X', children: [{ id: 'd', type: 'page' as const, page_id: 'wip' }] }] },
    ];
    const items = byId(buildSiteReadiness(input({ pages, menus })));
    expect(items.menus.status).toBe('warning');
    expect(items.menus.details).toEqual([
      'Location "primary" is filled by "Main" and "Other"',
      '"Main": item b links to a page that no longer exists',
      '"Other": item d links to /wip/, which is not published',
    ]);
    expect(byId(buildSiteReadiness(input({ pages, menus: [menus[0]!].map(menu => ({ ...menu, items: menu.items.slice(0, 1) })) }))).menus.status).toBe('ok');
  });

  it('warns about required site fields without a value', () => {
    const siteFields = {
      groups: [{ id: 'visit', label: 'Visit us', access: 'editor' as const, fields: [
        { name: 'visiting_address', type: 'textarea' as const, label: 'Visiting address', required: true },
        { name: 'staff', type: 'array' as const, label: 'Staff', required: true, fields: [{ name: 'name', type: 'text' as const, label: 'Name' }] },
        { name: 'note', type: 'text' as const, label: 'Note' },
      ] }],
      values: { staff: [] },
    };
    const item = byId(buildSiteReadiness(input({ siteFields })));
    expect(item.site_fields.status).toBe('warning');
    expect(item.site_fields.details).toEqual(['Visit us: Visiting address (visiting_address)', 'Visit us: Staff (staff)']);
    expect(item.site_fields.guide).toMatch(/#site-fields$/);
    const filled = { ...siteFields, values: { visiting_address: 'Storgatan 1', staff: [{ name: 'Ada' }] } };
    expect(byId(buildSiteReadiness(input({ siteFields: filled }))).site_fields.status).toBe('ok');
    expect(byId(buildSiteReadiness(input())).site_fields).toMatchObject({ status: 'ok', message: 'The site has no site fields.' });
  });

  it('counts links from a menu only where live content shows it', () => {
    const pages = [page('home', '/'), page('about', '/about/'), page('contact', '/contact/'), page('privacy', '/privacy/'), page('team', '/team/')];
    const menus = [{ id: 'main', name: 'Main', locations: ['primary'], items: [{ id: 't', type: 'page' as const, page_id: 'team' }] }];
    const links = { links: [...['/about/', '/contact/', '/privacy/'].map(path => ({ from: 'partial:header', path })), { from: 'menu:main', path: '/team/' }] };
    expect(byId(buildSiteReadiness(input({ pages, menus, links }))).orphan_pages.details).toEqual(['/team/']);
    const header = { ...nav(['/about/', '/contact/', '/privacy/']) };
    header.blocks = [...header.blocks!, { id: 'menu', type: 'core/navigation_links', data: { source: 'menu', menu: 'location:primary' } }];
    expect(byId(buildSiteReadiness(input({ pages, menus, links, partials: [header] }))).orphan_pages.status).toBe('ok');
  });

  it('reports orphans, duplicate titles, long descriptions and H1 problems', () => {
    const pages = [
      page('home', '/'), page('about', '/about/', { title: 'Same', blocks: [] }), page('contact', '/contact/', { title: 'Same' }),
      page('privacy', '/privacy/', { seo_description: 'x'.repeat(161) }), page('lost', '/lost/', { blocks: [heading('a', 'h1'), heading('b', 'h1')] }),
    ];
    const items = byId(buildSiteReadiness(input({ pages })));
    expect(items.orphan_pages).toMatchObject({ status: 'warning', details: ['/lost/'] });
    expect(items.duplicate_titles.details).toEqual(['Same: /about/, /contact/']);
    expect(items.long_descriptions.details).toEqual(['/privacy/ (161)']);
    expect(items.heading_h1.details).toEqual(['/about/: 0 H1', '/lost/: 2 H1']);
  });

  it('does not count pages reached through a listing as orphans', () => {
    const pages = [page('home', '/', { blocks: [heading('Home', 'h1'), { id: 'list', type: 'core/listing', data: { content_type: 'article' } }] }),
      page('post', '/blog/post/', { content_type: 'article' })];
    const items = byId(buildSiteReadiness({ ...input({ pages, links: { links: [] } }), contentTypes: [{ id: 'article', name: 'article', label_singular: 'Article', label_plural: 'Articles', fields: [], url_pattern: '/blog/{slug}/' } as never] }));
    expect(items.orphan_pages.status).toBe('ok');
  });

  it('counts a Site title H1 in the header against every page', () => {
    const header = { ...nav(['/about/']), blocks: [{ id: 't', type: 'template/site_title', data: {} }] } as PartialDoc;
    expect(byId(buildSiteReadiness(input({ partials: [header] }))).heading_h1.status).toBe('warning');
    expect(countH1([{ id: 'hero', type: 'core/hero', data: { heading: 'Hi' } }], new Map())).toBe(1);
  });

  it('warns about trackers without consent and suggests analytics when there is none', () => {
    expect(byId(buildSiteReadiness(input({}, { scripts_head: '<script src="https://www.googletagmanager.com/gtag/js"></script>' }))).analytics_consent.status).toBe('warning');
    expect(byId(buildSiteReadiness(input({ apps: null }))).analytics_consent.status).toBe('suggestion');
  });

  it('turns typeroll.com-style custom CSS into font and override warnings', () => {
    const custom_css = "@font-face{font-family:'Inter';src:url(/i.woff2)}h1{font-family:'Fraunces',serif!important}.block-button-link{padding:0}";
    const items = byId(buildSiteReadiness(input({}, { custom_css })));
    expect(items.duplicate_fonts.status).toBe('warning');
    expect(items.custom_css_overrides.message).toContain('font not in the theme');
  });

  it('reports page JSON-LD problems', () => {
    const pages = [page('home', '/', { json_ld: JSON.stringify({ '@type': 'FAQPage', mainEntity: [] }) }), page('about', '/about/'), page('contact', '/contact/'), page('privacy', '/privacy/')];
    expect(byId(buildSiteReadiness(input({ pages }))).structured_data).toMatchObject({ status: 'warning', details: ['/: FAQPage is missing mainEntity.'] });
  });

  it('explains how to check the zone when the connection may not read bot settings', () => {
    const item = byId(buildSiteReadiness(input({ zone: { status: 'no_permission', host: 'example.com' } }))).ai_crawler_zone_conflict;
    expect(item.status).toBe('suggestion');
    expect(item.fix).toContain('Security > Settings > Bot traffic');
  });
});

describe('Analytics setup readiness', () => {
  const rule = (id: string) => ({ id, name: 'link_click', destination: 'outbound', parameters: [] });
  const analytics = (state: Record<string, unknown>) => ({ apps: { analytics: state } }) as never;
  const enabled = analytics({ enabled: true, config: { beacon_token: 'token', site_tag: 'tag' } });

  it('reports a Web Analytics site Cloudflare has turned off, removed or labelled with another host as a coded warning', () => {
    for (const code of ['analytics_site_disabled', 'analytics_site_not_found', 'analytics_site_host_mismatch']) {
      const item = byId(buildSiteReadiness(input({ apps: enabled, analyticsSite: { status: 'problem', code, message: `Problem ${code}.`, next_step: `Fix ${code}.` } }))).analytics_setup;
      expect(item).toMatchObject({ status: 'warning', code, message: `Problem ${code}.`, fix: `Fix ${code}.` });
      expect(item.guide).toMatch(/#analytics-setup$/);
    }
  });

  it('turns a provider or permission failure into a suggestion, and a missing check into a suggestion too', () => {
    const unknown = byId(buildSiteReadiness(input({ apps: enabled, analyticsSite: { status: 'unknown', code: 'analytics_cloudflare_access_required', message: 'Typeroll could not check it.', next_step: 'Approve the update.' } }))).analytics_setup;
    expect(unknown).toMatchObject({ status: 'suggestion', code: 'analytics_cloudflare_access_required', fix: 'Approve the update.' });
    expect(byId(buildSiteReadiness(input({ apps: enabled, analyticsSite: undefined }))).analytics_setup.status).toBe('suggestion');
  });

  it('prefers a live ok over a saved disabled setup, but keeps other saved actions', () => {
    const saved = (code: string) => analytics({ enabled: true, config: { beacon_token: 'token', site_tag: 'tag' },
      setup: { status: 'action_required', code, message: `Saved ${code}.`, next_step: 'Enable Analytics again.', checked_at: '2026-11-01T00:00:00.000Z' } });
    expect(byId(buildSiteReadiness(input({ apps: saved('analytics_site_disabled') }))).analytics_setup.status).toBe('ok');
    expect(byId(buildSiteReadiness(input({ apps: saved('analytics_cloudflare_access_required') }))).analytics_setup)
      .toMatchObject({ status: 'warning', code: 'analytics_cloudflare_access_required', message: 'Saved analytics_cloudflare_access_required.' });
    expect(byId(buildSiteReadiness(input({ apps: analytics({ enabled: true, config: {} }), analyticsSite: null }))).analytics_setup)
      .toMatchObject({ status: 'warning', code: 'analytics_not_provisioned' });
  });

  it('warns when Analytics is disabled while event rules expect it to record installed apps’ events', () => {
    const off = byId(buildSiteReadiness(input({ apps: analytics({ enabled: false, config: { event_rules: [rule('a'), rule('b')] } }), analyticsSite: null }))).analytics_setup;
    expect(off).toMatchObject({ status: 'warning', code: 'analytics_events_not_recorded' });
    expect(off.message).toBe('Analytics is disabled, so events from installed apps that match its 2 event rules (for example link click events) are not recorded.');
    expect(off.fix).toContain('Enable Analytics');
    expect(byId(buildSiteReadiness(input({ apps: analytics({ enabled: false, config: { event_rules: [] } }), analyticsSite: null }))).analytics_setup.status).toBe('ok');
    expect(byId(buildSiteReadiness(input({ apps: null, analyticsSite: null }))).analytics_setup.status).toBe('ok');
  });
});

describe('Cloudflare zone AI policy', () => {
  const policy = (patch: Partial<ZoneAiPolicy>): ZoneAiPolicy => ({ zone: 'example.com', host: 'example.com', ai_search: 'disabled', ai_training: 'disabled', ai_user: 'disabled', ai_bots_protection: 'disabled', managed_robots_txt: false, ...patch });

  it('agrees when nothing is blocked', () => {
    expect(compareZoneAiPolicy(policy({}), 'allow_all').status).toBe('ok');
  });

  it('warns that a Training block can also block search crawlers', () => {
    const result = compareZoneAiPolicy(policy({ ai_training: 'block' }), 'no_training');
    expect(result.status).toBe('warning');
    expect(result.message).toContain('Googlebot, Bingbot and Applebot');
    expect(compareZoneAiPolicy(policy({ ai_bots_protection: 'only_on_ad_pages' }), 'allow_all').status).toBe('warning');
  });

  it('warns when managed robots.txt contradicts allow_all and suggests one author otherwise', () => {
    expect(compareZoneAiPolicy(policy({ managed_robots_txt: true }), 'allow_all').status).toBe('warning');
    expect(compareZoneAiPolicy(policy({ managed_robots_txt: true, ai_training: 'disallow' }), 'no_training').status).toBe('suggestion');
  });

  it('reads the zone through the connection and maps permission errors', async () => {
    const calls: string[] = [];
    const provider = async (route: string) => {
      calls.push(route);
      if (route.startsWith('/zones?')) return route.includes('name=example.com') ? [{ id: 'z1', name: 'example.com', status: 'active', account: { id: 'acc' } }] : [];
      return { ai_training: 'block', ai_search: 'disabled', ai_user: 'disabled', is_robots_txt_managed: true };
    };
    const read = await readZoneAiPolicy('www.example.com', [{ account: 'hosting', accountId: 'acc', provider }]);
    expect(read).toMatchObject({ status: 'read', policy: { zone: 'example.com', ai_training: 'block', managed_robots_txt: true } });
    expect(calls.at(-1)).toBe('/zones/z1/bot_management');

    const denied = async (route: string) => {
      if (route.startsWith('/zones?')) return [{ id: 'z1', name: 'example.com', status: 'active', account: { id: 'acc' } }];
      throw Object.assign(new Error('denied'), { status: 403 });
    };
    expect(await readZoneAiPolicy('example.com', [{ account: 'hosting', accountId: 'acc', provider: denied }])).toEqual({ status: 'no_permission', host: 'example.com' });
    expect(await readZoneAiPolicy('example.com', [])).toEqual({ status: 'no_connection' });
    expect(await readZoneAiPolicy(null, [])).toEqual({ status: 'no_host' });
  });
});

describe('compressed_pages', () => {
  it('keeps a DNS-only website record a pass with a note, and offers the proxy as a fix only for a host read as DNS only', () => {
    const home = (no_transform: boolean) => ({ checked_at: 'x', url: 'https://blog.example.com/', content_encoding: null, no_transform, answered: true });
    const dnsOnly = { code: 'host_not_proxied', hosts: ['blog.example.com'], proxied: false, next_step: 'No action is required. Turning on the Cloudflare proxy is optional.' };
    const passing = byId(buildSiteReadiness(input({ transportCompression: report({ ...dnsOnly, observed: home(false) }) }))).compressed_pages;
    expect(passing).toMatchObject({ status: 'ok', fix: 'None needed.', code: 'host_not_proxied' });
    expect(passing.message).toContain('nothing needs to be done');
    // Uncompressed pages on a DNS-only host: the fix names the proxy, not the "no action" step of the report.
    const uncompressed = byId(buildSiteReadiness(input({ transportCompression: report({ ...dnsOnly, observed: home(true) }) }))).compressed_pages;
    expect(uncompressed).toMatchObject({ status: 'warning', code: 'host_not_proxied' });
    expect(uncompressed.fix).toContain('Turning on the Cloudflare proxy for that record lets them apply');
    expect(uncompressed.fix).not.toContain('No action is required');
    // A report that does not say the host was read as DNS only never gets the proxy as its fix.
    const unread = byId(buildSiteReadiness(input({ transportCompression: report({ ...dnsOnly, proxied: undefined, observed: home(true) }) }))).compressed_pages;
    expect(unread.fix).toBe('Resolve the cause in the message, then publish again.');
  });

  const report = (extra: Record<string, unknown>) => ({ state: 'enabled', code: 'rule_verified', message: 'Rule verified.', hosts: ['www.example.com'], checked_at: '2026-12-15T00:00:00.000Z', ...extra }) as any;
  it('is ok unless the verified rule still left no-transform on the home page', () => {
    expect(byId(buildSiteReadiness(input({ transportCompression: null }))).compressed_pages).toMatchObject({ status: 'suggestion' });
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ observed: { checked_at: 'x', url: 'https://www.example.com/', content_encoding: 'br', answered: true } }) }))).compressed_pages)
      .toMatchObject({ status: 'ok', message: 'HTML is sent compressed on www.example.com (br).' });
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ observed: { checked_at: 'x', url: 'https://www.example.com/', content_encoding: null, no_transform: true, answered: true } }) }))).compressed_pages)
      .toMatchObject({ status: 'warning', code: 'rule_verified' });
    // What the check's Worker sees from a host whose visitors get compressed pages, and older observations without no_transform.
    for (const observed of [{ content_encoding: null, no_transform: false }, { content_encoding: null }]) {
      expect(byId(buildSiteReadiness(input({ transportCompression: report({ observed: { checked_at: 'x', url: 'https://www.example.com/', answered: true, ...observed } }) }))).compressed_pages)
        .toMatchObject({ status: 'ok', message: 'HTML is sent compressed on www.example.com.' });
    }
  });
  it('names the other page and the asset that were checked, and warns when one of them came uncompressed', () => {
    const home = { checked_at: 'x', url: 'https://www.example.com/', content_encoding: 'br', answered: true };
    const page = { checked_at: 'x', url: 'https://www.example.com/guide/', content_encoding: 'br', answered: true, size: 60_000 };
    const sheet = { checked_at: 'x', url: 'https://www.example.com/_astro/site.css', content_encoding: 'br', answered: true, size: 9_000 };
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ observed: home, observed_pages: [page], observed_assets: [sheet] }) }))).compressed_pages)
      .toMatchObject({ status: 'ok', message: 'HTML is sent compressed on www.example.com (br). /guide/ and /_astro/site.css are sent compressed too.' });
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ observed: home, observed_pages: [page], observed_assets: [{ ...sheet, content_encoding: null, no_transform: true }] }) }))).compressed_pages)
      .toMatchObject({ status: 'warning', code: 'rule_verified', message: expect.stringMatching(/^The stylesheet \/_astro\/site\.css is sent uncompressed/) });
    // An asset that did not answer says nothing either way.
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ observed: home, observed_assets: [{ ...sheet, content_encoding: null, answered: false }] }) }))).compressed_pages)
      .toMatchObject({ status: 'ok' });
  });
  it('warns with the fix when pages are sent uncompressed and suggests waiting for a host that is not live', () => {
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ state: 'permission_required', code: 'permission_required', message: 'Lacks Config Settings.', next_step: null }) }))).compressed_pages)
      .toMatchObject({ status: 'warning', code: 'permission_required', fix: expect.stringMatching(/Config Settings permission/) });
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ state: 'not_applicable', code: 'domain_not_active', message: 'Not live.' }) }))).compressed_pages)
      .toMatchObject({ status: 'suggestion', code: 'domain_not_active' });
  });
  it('keeps a refused rule change on the checklist with what Cloudflare answered and what to do', () => {
    const refused = report({ state: 'unavailable', code: 'provider_error', message: 'Cloudflare refused.', provider_error: { status: 400, codes: [20021], operation: 'PATCH /zones/:id/rulesets/:id/rules/:id' } });
    expect(byId(buildSiteReadiness(input({ transportCompression: refused }))).compressed_pages)
      .toMatchObject({ status: 'warning', code: 'provider_error', fix: expect.stringMatching(/^Cloudflare refused the change \(HTTP 400, Cloudflare error 20021\)\. Publishing again repeats/) });
    expect(byId(buildSiteReadiness(input({ transportCompression: report({ state: 'unavailable', code: 'provider_error', message: 'No answer.' }) }))).compressed_pages)
      .toMatchObject({ status: 'warning', fix: expect.stringMatching(/^Cloudflare did not complete the change\. Publish again/) });
  });
});


describe('delivery: what the published address was measured to send', () => {
  const HOME = { checked_at: '2026-12-15T10:00:00Z', url: 'https://www.example.com/', content_encoding: null, no_transform: false, answered: true, body_bytes: 90_000, gzip_bytes: 18_000 };
  const compression = (extra: Record<string, unknown> = {}) => ({ state: 'enabled', code: 'rule_verified', message: 'Rule verified.', hosts: ['www.example.com'], checked_at: '2026-12-15T10:00:00Z', observed: HOME, ...extra }) as any;
  const embeds = (...verdicts: string[]) => ({ checked_at: '2026-12-15T10:00:00Z', host: 'www.example.com', omitted: 0,
    embeds: verdicts.map((verdict, index) => ({ url: `https://widget.example/${index}`, pages: ['/contact/'], verdict, message: `widget.example says ${verdict}.` })) }) as any;
  const read = (overrides: Partial<ReadinessInput>) => buildSiteReadiness(input({ transportCompression: compression(), ...overrides }));

  it('passes when compression, page weight and embeds passed, and still names what only a browser can measure', () => {
    const { delivery, items } = read({ embedChecks: embeds('ok', 'ok') });
    expect(delivery).toMatchObject({ status: 'passed', address: 'https://www.example.com', measured_at: '2026-12-15T10:00:00Z', script: 'scripts/typeroll/check_delivery.cjs' });
    expect(delivery.checks.map(check => check.item)).toEqual([...DELIVERY_ITEM_IDS]);
    for (const word of [/LCP/, /picture file/, /WebKit/]) { expect(delivery.message).toMatch(word); expect(delivery.not_measured_here.join(' ')).toMatch(word); }
    expect(delivery.message).toContain('Run scripts/typeroll/check_delivery.cjs on the published address');
    expect(byId({ items } as never).page_weight.message).toContain('/ sends about 18 kB of HTML');
  });

  it.each([
    ['uncompressed pages', { transportCompression: compression({ state: 'permission_required', code: 'permission_required', message: 'Lacks it.' }) }, 'compressed_pages'],
    ['a switch whose pages are uncompressed until the next publication', { transportCompression: compression({ state: 'not_applicable', code: 'next_publication', message: 'Next time.' }) }, 'compressed_pages'],
    ['a page above the limit', { transportCompression: compression({ observed_pages: [{ ...HOME, url: 'https://www.example.com/Guide/', gzip_bytes: 140 * 1024 }] }) }, 'page_weight'],
    ['an embed that refuses the website', { embedChecks: embeds('ok', 'frame_ancestors') }, 'embeds'],
    ['an embed that answers with an error', { embedChecks: embeds('http_status') }, 'embeds'],
  ] as const)('is not ready to deliver with %s, and never calls it a blocker', (_name, overrides, failed) => {
    const { delivery } = read(overrides as Partial<ReadinessInput>);
    expect(delivery.status).toBe('failed');
    expect(delivery.checks.find(check => check.item === failed)?.status).toBe('failed');
    expect(delivery.message).toMatch(/^The site is not ready to deliver: .+ Publishing is not stopped\./);
  });

  it('names the page and its weight, and points at compression first when that is the cause', () => {
    const heavy = byId(read({ transportCompression: compression({ observed_pages: [{ ...HOME, url: 'https://www.example.com/Guide/', gzip_bytes: 140 * 1024 }] }) })).page_weight;
    expect(heavy).toMatchObject({ status: 'warning', details: ['/Guide/ (140 kB)'] });
    const plain = byId(read({ transportCompression: compression({ observed: { ...HOME, no_transform: true, body_bytes: 351 * 1024, gzip_bytes: 56 * 1024 } }) })).page_weight;
    expect(plain).toMatchObject({ status: 'warning', details: ['/ (351 kB)'], fix: expect.stringContaining('compressed first') });
  });

  it('does not count as ready before anything was measured', () => {
    const withEmbed = page('contact', '/contact/', { blocks: [{ id: 'e', type: 'core/embed', data: { html: '<iframe src="https://widget.example/a"></iframe>' } }] } as never);
    for (const overrides of [{ transportCompression: null }, { transportCompression: compression({ observed: undefined }) }, { pages: [...input().pages.filter(item => item.id !== 'contact'), withEmbed] }, { embedChecks: { ...embeds('ok'), omitted: 3 } }]) {
      expect(read(overrides as Partial<ReadinessInput>).delivery.status).toBe('not_measured');
    }
    expect(read({ transportCompression: null }).delivery).toMatchObject({ address: null, measured_at: null });
  });

  it('uses the limit and the frame rules of the workspace script', async () => {
    const script = createRequire(import.meta.url)('../../../../mcp-server/workspace-templates/scripts/typeroll/check_delivery.cjs');
    expect(MAX_PAGE_HTML_BYTES).toBe(script.LIMITS.html);
    const { checkEmbed } = await import('../../lib/publishing/embed-checks');
    const origin = 'https://www.example.com', target = 'https://www.youtube.com/embed/x';
    for (const headers of [{}, { 'x-frame-options': 'DENY' }, { 'x-frame-options': 'SAMEORIGIN' }, { 'content-security-policy': "frame-ancestors 'none'" }, { 'content-security-policy': 'frame-ancestors https://*.example.com' },
      { 'content-security-policy': 'frame-ancestors https://other.example', 'x-frame-options': 'DENY' }, { 'content-security-policy': 'frame-ancestors *', 'x-frame-options': 'DENY' }] as Array<Record<string, string>>) {
      const portal = await checkEmbed(target, 'www.example.com', [], (async () => new Response('', { headers })) as unknown as typeof fetch);
      expect(portal.verdict === 'ok', JSON.stringify(headers)).toBe(script.frameRules(headers, origin, target).blocked === null);
    }
  });
});
