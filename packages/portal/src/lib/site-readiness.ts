// Site launch readiness: one site-level report of what a site needs to be
// found, shared and understood, built from saved content and settings.
// Every item is a warning or a suggestion with a one-line fix and a guide
// link. Nothing here blocks a publication or changes content.

import { fallBack, logSkipped } from './runtime/error-log';
import {
  DEFAULT_CONTENT_TYPE, checkJsonLd, findMenu, lintSiteCss, locationConflicts, paths, resolveContentPage,
  type Block, type BlockType, type ContentType, type CssLintFinding, type Media, type Menu, type MenuItem, type Page,
  type AppId, type DeployJob, type PageTemplate, type Partial as PartialDoc, type Site, type SiteApps, type SiteFields, type SiteSettings, type Snippet,
  liveSiteFieldNames, withConventionalRootHome,
} from '@typeroll/shared';
import type { ReadWriteStore } from './datastore';
import { checkInternalLinks, type InternalLinkReport } from './internal-link-check';
import { menuRefs } from './menu-usage';
import { demoMediaReferenced } from './packages/demo-media';
import { placeholderEditorHref, placeholderFindings, placeholderLine } from './placeholder-content';
import { emptyRequiredFieldFindings, emptyRequiredFieldHref, emptyRequiredFieldLine } from './publishing/empty-required-fields';
import { missingRequiredSiteFields } from './site-fields-write';
import { vstore } from './version-store';
import { compareZoneAiPolicy, type ZoneAiPolicyRead } from './publishing/zone-ai-policy';
import { collectEmbeds, type EmbedCheckReport } from './publishing/embed-checks';
import { describeObservations, transferredBytes, uncompressedObservations } from './publishing/transport-compression';
import { analyticsSetupView } from './apps/analytics-setup';
import type { AnalyticsSiteCheck } from './apps/analytics-site-check';

export const READINESS_ITEM_IDS = [
  'share_image', 'home_description', 'organization', 'same_as', 'favicon', 'analytics_consent', 'analytics_setup', 'search_console',
  'privacy_page', 'contact_page', 'not_found_page',
  'indexable_pages', 'orphan_pages', 'menus', 'site_fields', 'live_snippets', 'demo_media', 'placeholders', 'empty_required_fields', 'time_zone', 'duplicate_titles', 'duplicate_descriptions', 'heading_h1', 'long_descriptions',
  'duplicate_fonts', 'custom_css_overrides',
  'ai_crawler_zone_conflict', 'structured_data', 'compressed_pages', 'page_weight', 'embeds',
] as const;
export type ReadinessItemId = (typeof READINESS_ITEM_IDS)[number];
export type ReadinessStatus = 'ok' | 'suggestion' | 'warning';

export interface ReadinessItem {
  id: ReadinessItemId;
  status: ReadinessStatus;
  message: string;
  fix: string;
  guide: string;
  /** Affected pages or values, at most 20. */
  details?: string[];
  /** Where to fix each detail in the portal, when it has a place (same order as details). */
  links?: Array<{ label: string; href: string }>;
  /** Stable machine-readable cause, when the item reports one (for example analytics_site_disabled). */
  code?: string;
}

export interface SiteReadinessReport {
  site_id: string;
  checked_at: string;
  summary: { ok: number; suggestions: number; warnings: number };
  /** Whether the site may be called ready to deliver: the published address, not the saved content. */
  delivery: DeliveryReadiness;
  items: ReadinessItem[];
}

/** Items about the published address, the ones check_delivery.cjs measures too. */
export const DELIVERY_ITEM_IDS = ['compressed_pages', 'page_weight', 'embeds'] as const satisfies readonly ReadinessItemId[];
export type DeliveryItemId = (typeof DELIVERY_ITEM_IDS)[number];
type DeliveryState = 'passed' | 'failed' | 'not_measured';
export interface DeliveryReadiness {
  /**
   * `failed` when one of the delivery items failed, `not_measured` when one has no measurement of the last
   * publication, else `passed`: what Typeroll can measure passed. It never stops a publication.
   */
  status: DeliveryState;
  message: string;
  /** The published address the last publication measured, and when. */
  address: string | null;
  measured_at: string | null;
  checks: Array<{ item: DeliveryItemId; status: DeliveryState }>;
  /** What only a browser can measure, so this report never says it: the workspace script does. */
  not_measured_here: string[];
  script: string;
}

/** Transferred HTML of one page, the limit check_delivery.cjs uses (LIMITS.html). */
export const MAX_PAGE_HTML_BYTES = 100 * 1024;
export const DELIVERY_SCRIPT = 'scripts/typeroll/check_delivery.cjs';
export const DELIVERY_NOT_MEASURED_HERE: readonly string[] = [
  'the largest contentful paint (LCP) on a slow phone connection',
  'which picture file the logo and the hero use, compared with the size they are shown at',
  'the pages in WebKit, Safari\'s engine, with an iPhone\'s size',
  'the total weight of a page with its pictures and scripts, and whether an embed shows anything',
];

export const LAUNCH_CHECKLIST_URL = 'https://typeroll.com/docs/guides/launch-checklist/';
export const MAX_DESCRIPTION_LENGTH = 160;
const MAX_DETAILS = 20;

export function readinessGuide(id: ReadinessItemId): string {
  return `${LAUNCH_CHECKLIST_URL}#${id.replace(/_/g, '-')}`;
}

export interface ReadinessInput {
  siteId: string;
  settings: SiteSettings;
  pages: Page[];
  partials: PartialDoc[];
  templates: PageTemplate[];
  contentTypes: ContentType[];
  blockTypes: BlockType[];
  /** The site's menus; absent is the same as none. */
  menus?: Menu[];
  /** The site fields; absent is the same as none. */
  siteFields?: SiteFields;
  /** The site's live snippets; absent is the same as none. */
  snippets?: Snippet[];
  /** Where live files are served (read only when the site has live content). */
  liveFiles?: { base_url: string | null; reason?: string };
  media: Media[];
  apps: SiteApps | null;
  links: Pick<InternalLinkReport, 'links'>;
  zone: ZoneAiPolicyRead;
  /** The live check of the enabled Analytics app's Web Analytics site; null when there was nothing to check, absent when not run. */
  analyticsSite?: AnalyticsSiteCheck | null;
  /** The transport compression report of the site's last main publication; null or absent when there is none. */
  transportCompression?: DeployJob['transport_compression'] | null;
  /** The embed checks of that publication; null or absent when it recorded none. */
  embedChecks?: EmbedCheckReport | null;
  now?: Date;
}

const LIVE = new Set(['published', 'unlisted']);
const PRIVACY = /privacy|integritet|datenschutz|tietosuoja|personvern|privatliv|persondata|confidentialit|privacidad|privacidade|cookie|gdpr|dataskydd/i;
const CONTACT = /contact|kontakt|yhteystied|contacto|contatt|contato|kontaktai/i;
const TRACKERS = /googletagmanager\.com|gtag\(|google-analytics\.com|connect\.facebook\.net|fbq\(|hotjar\.com|clarity\.ms|snap\.licdn\.com|analytics\.tiktok\.com/i;

function list(values: string[]): string[] | undefined {
  return values.length ? values.slice(0, MAX_DETAILS) : undefined;
}

function urlPath(value: string): string {
  try { return new URL(value, 'https://site.invalid').pathname.toLowerCase(); } catch { return value.toLowerCase(); }
}

/** Why a share image will not show as a card, or null when it will. */
export function shareImageProblem(url: string, media: Media[]): string | null {
  if (/^data:/i.test(url)) return 'is an inline data URL, which social networks do not load';
  const entry = media.find(item => item.cdn_url === url || item.published_url === url);
  if (urlPath(url).endsWith('.svg') || entry?.mime_type === 'image/svg+xml') return 'is an SVG, which Facebook, LinkedIn, X and Slack do not render';
  if (entry?.width && entry.width < 600) return `is ${entry.width} px wide; share cards need at least 600 px (1200 × 630 is recommended)`;
  return null;
}

type BlockVisitor = (block: Block) => void;
function walk(blocks: Block[] | undefined, visit: BlockVisitor) {
  for (const block of blocks ?? []) {
    visit(block);
    walk(block.children, visit);
    for (const slot of block.slots ?? []) walk(slot, visit);
  }
}

/** H1 elements a block tree renders, from block data and custom block templates. */
export function countH1(blocks: Block[] | undefined, blockTypes: Map<string, BlockType>): number {
  let count = 0;
  walk(blocks, block => {
    const level = typeof block.data?.level === 'string' ? block.data.level : undefined;
    switch (block.type) {
      case 'core/heading': case 'core/rich_heading': if (level === 'h1') count++; break;
      case 'template/page_title': case 'template/site_title': if ((level ?? 'h1') === 'h1') count++; break;
      case 'core/hero': if (typeof block.data?.heading === 'string' && block.data.heading.trim()) count++; break;
      default: {
        const type = blockTypes.get(block.type);
        if (type?.origin !== 'core' && typeof type?.template === 'string') count += (type.template.match(/<h1\b/gi) ?? []).length;
        if (typeof block.data?.html === 'string') count += (block.data.html.match(/<h1\b/gi) ?? []).length;
      }
    }
  });
  return count;
}

function listedContentTypes(blocks: Block[] | undefined, into: Set<string>) {
  walk(blocks, block => {
    const data = block.data ?? {};
    if (typeof data.content_type === 'string' && data.content_type) into.add(data.content_type);
    if (Array.isArray(data.content_types)) for (const type of data.content_types) if (typeof type === 'string') into.add(type);
  });
}

function item(id: ReadinessItemId, status: ReadinessStatus, message: string, fix: string, details?: string[]): ReadinessItem {
  return { id, status, message, fix, guide: readinessGuide(id), ...(details?.length ? { details: details.slice(0, MAX_DETAILS) } : {}) };
}

const CSS_LABEL: Record<CssLintFinding['code'], string> = {
  css_important_overuse: 'heavy !important use',
  css_font_not_in_theme: 'font not in the theme',
  css_first_section_background_image: 'first-section background image',
  css_block_class_override: 'rules on platform block classes',
  css_duplicate_font_load: 'duplicate font load',
};

/** Build the report from loaded data. Pure apart from the clock. */
export function buildSiteReadiness(input: ReadinessInput): SiteReadinessReport {
  const { settings, media } = input;
  const items: ReadinessItem[] = [];
  const types = new Map(input.contentTypes.map(type => [type.id, type]));
  if (!types.has('page')) types.set('page', DEFAULT_CONTENT_TYPE);
  const blockTypes = new Map(input.blockTypes.map(type => [type.id, type]));
  const templates = new Map(input.templates.map(template => [template.id, template]));
  // A site created before new sites got a page at "/" publishes its Home there (publication-version.ts): check what is published.
  const resolved = withConventionalRootHome(input.pages, input.contentTypes).pages.flatMap(page => {
    const type = types.get(page.content_type ?? 'page');
    const value = type ? resolveContentPage(page, type) : null;
    return value ? [value] : [];
  });
  const live = resolved.filter(page => LIVE.has(page.status));
  const indexable = live.filter(page => page.status === 'published' && !page.noindex && !settings.sitewide_noindex);
  const label = (page: Page) => page.path ?? `/${page.slug}`;
  const home = live.find(page => page.path === '/');
  const partials = input.partials.filter(partial => partial.status === 'published');

  // share_image
  const share = settings.default_og_image?.trim();
  const pageImages = live.flatMap(page => {
    const problem = page.og_image ? shareImageProblem(page.og_image, media) : null;
    return problem ? [`${label(page)}: share image ${problem}`] : [];
  });
  if (share) {
    const problem = shareImageProblem(share, media);
    if (problem || pageImages.length) {
      items.push(item('share_image', 'warning', problem ? `The default share image ${problem}.` : `${pageImages.length} page share image${pageImages.length === 1 ? '' : 's'} will not show as a card.`,
        'Use a PNG or JPEG of at least 1200 × 630 px as default_og_image and as page og_image.', pageImages));
    } else items.push(item('share_image', 'ok', 'A default share image is set.', 'None needed.'));
  } else {
    items.push(item('share_image', pageImages.length ? 'warning' : 'suggestion',
      pageImages.length ? `No default share image, and ${pageImages.length} page share image${pageImages.length === 1 ? '' : 's'} will not show as a card.` : 'No default share image. Pages without their own image fall back to the logo when shared.',
      'Optional: upload or choose a 1200 × 630 px image, or create one with tr-imagegen, and set it as default_og_image.', pageImages));
  }

  // home_description
  const homeDescription = home?.seo_description?.trim() || settings.default_meta_description?.trim() || settings.tagline?.trim();
  if (!home) items.push({ ...item('home_description', 'warning', 'The site has no published home page at /, so a publication stops until it has one.', 'Publish a Page with the path /.'), code: 'home_page_missing' });
  else if (!home.seo_description?.trim()) {
    items.push(item('home_description', homeDescription ? 'suggestion' : 'warning',
      homeDescription ? 'The home page uses the site-wide fallback description.' : 'The home page has no meta description.',
      'Write a specific seo_description for the home page that says what the site offers.'));
  } else items.push(item('home_description', 'ok', 'The home page has its own description.', 'None needed.'));

  // organization
  const orgName = settings.organization?.name || settings.site_name;
  const orgLogo = settings.organization?.logo || settings.logo;
  if (!orgName || !orgLogo) {
    items.push(item('organization', 'suggestion', `Organization structured data has no ${!orgName ? 'name' : 'logo'}.`,
      'Set organization.name and organization.logo (a square PNG or JPEG) in the site settings.'));
  } else items.push(item('organization', 'ok', 'Organization name and logo are set.', 'None needed.'));

  // same_as
  const profiles = [...(settings.organization?.same_as ?? []), ...Object.values(settings.social ?? {})].filter(value => typeof value === 'string' && value.trim());
  items.push(profiles.length
    ? item('same_as', 'ok', `${profiles.length} profile link${profiles.length === 1 ? '' : 's'} connect the site to the organization.`, 'None needed.')
    : item('same_as', 'suggestion', 'No social or company profile links.', 'Add official profiles (LinkedIn, GitHub, Wikipedia and similar) to organization.same_as or the social settings.'));

  // favicon
  items.push(settings.favicon
    ? item('favicon', 'ok', 'A favicon is set.', 'None needed.')
    : item('favicon', 'warning', 'No favicon. Browsers and Google search results show a generic icon.', 'Upload a square icon and set favicon in the site settings.'));

  // analytics_consent
  const appsOn = (id: AppId) => Boolean(input.apps?.apps?.[id]?.enabled);
  const scriptTrackers = TRACKERS.test(`${settings.scripts_head ?? ''}\n${settings.scripts_body_end ?? ''}`);
  const consent = settings.cookie_consent?.enabled === true;
  if ((appsOn('integrations') || scriptTrackers) && !consent) {
    items.push(item('analytics_consent', 'warning', scriptTrackers ? 'Tracking scripts load without a cookie banner.' : 'Third-party tags are enabled without a cookie banner.',
      'Turn on cookie_consent and load tags through the Integrations app, so they wait for consent.'));
  } else if (appsOn('analytics') || appsOn('integrations') || scriptTrackers) {
    items.push(item('analytics_consent', 'ok', consent ? 'Analytics runs with a cookie banner.' : 'Cookieless analytics is enabled.', 'None needed.'));
  } else {
    items.push(item('analytics_consent', 'suggestion', 'No analytics is set up, so visits and AI referrals are not measured.', 'Enable the Analytics app (cookieless) or add your tags in the Integrations app with the cookie banner on.'));
  }

  // analytics_setup: Analytics records what installed apps send only while it is enabled, and Cloudflare measures
  // visits only while its Web Analytics site is enabled for the site's host.
  items.push(analyticsSetupItem(input.apps?.apps?.analytics, input.analyticsSite, input.now ?? new Date()));

  // search_console
  items.push(/google-site-verification/i.test(settings.scripts_head ?? '')
    ? item('search_console', 'ok', 'A Google Search Console verification tag is present.', 'Submit /sitemap.xml in Search Console if you have not.')
    : item('search_console', 'suggestion', 'Typeroll cannot tell whether the site is verified in Google Search Console; DNS verification is not visible to it.',
      'Verify the domain in Search Console (a DNS record is preferred) and submit /sitemap.xml. Bing Webmaster Tools can import it from Search Console.'));

  // privacy_page / contact_page / not_found_page
  const matches = (re: RegExp) => live.find(page => re.test(label(page)) || re.test(page.title));
  const privacy = matches(PRIVACY) || settings.cookie_consent?.privacy_policy_url;
  const needsPrivacy = consent || appsOn('integrations') || scriptTrackers;
  items.push(privacy
    ? item('privacy_page', 'ok', 'A privacy page is published.', 'None needed.')
    : item('privacy_page', needsPrivacy ? 'warning' : 'suggestion', 'No privacy or cookie policy page found.',
      'Publish a privacy page, link it in the footer, and set cookie_consent.privacy_policy_url.'));
  items.push(matches(CONTACT) || settings.contact?.email || settings.contact?.phone
    ? item('contact_page', 'ok', 'Visitors can find contact details.', 'None needed.')
    : item('contact_page', 'suggestion', 'No contact page or contact details found.', 'Publish a contact page or set contact details in the site settings.'));
  items.push(item('not_found_page', 'ok', 'Every publication includes a 404 page with the site header and footer, and one per language section.', 'None needed.'));

  // indexable_pages
  if (settings.sitewide_noindex) items.push(item('indexable_pages', 'warning', 'The whole site is set to noindex, so search engines will not list it.', 'Turn off sitewide_noindex when the site is ready to be found.'));
  else if (indexable.length <= 1) items.push(item('indexable_pages', 'suggestion', `Only ${indexable.length} indexable page${indexable.length === 1 ? '' : 's'}. One page can rank for only a few searches.`, 'Give each product, service or question its own page.'));
  else items.push(item('indexable_pages', 'ok', `${indexable.length} pages can be indexed.`, 'None needed.'));

  // menus: a menu counts as a link source where live content shows it.
  const menus = input.menus ?? [];
  const publishedTemplates = input.templates.filter(t => t.status === 'published');
  const placedMenus = new Set<string>();
  for (const tree of [...live.map(page => page.blocks), ...partials.map(partial => partial.blocks), ...publishedTemplates.map(t => t.blocks)])
    for (const ref of menuRefs(tree)) { const menu = findMenu(menus, ref); if (menu) placedMenus.add(menu.id); }
  const conflicts = locationConflicts(menus);
  const pagesById = new Map(input.pages.map(page => [page.id, page]));
  const flat = (items: MenuItem[] | undefined): MenuItem[] => (items ?? []).flatMap(entry => [entry, ...flat(entry.children)]);
  const menuProblems = [
    ...conflicts.map(location => `Location "${location}" is filled by ${menus.filter(menu => menu.locations?.includes(location)).map(menu => `"${menu.name}"`).join(' and ')}`),
    ...menus.flatMap(menu => flat(menu.items).filter(entry => (entry.type === 'page' || entry.type === 'children') && entry.page_id).flatMap(entry => {
      const target = pagesById.get(entry.page_id!);
      if (!target) return [`"${menu.name}": item ${entry.id} links to a page that no longer exists`];
      if (target.status !== 'published') return [`"${menu.name}": item ${entry.id} links to ${label(target)}, which is not published`];
      return [];
    })),
  ];
  items.push(menuProblems.length
    ? item('menus', 'warning', `${menuProblems.length} menu problem${menuProblems.length === 1 ? '' : 's'}: menu items that are left out of the published site, or locations filled twice.`,
      'Point each item at a published page or remove it, publish the page, and keep each location in one menu.', menuProblems)
    : item('menus', 'ok', menus.length ? 'Menu items link to published pages, and each location shows one menu.' : 'The site has no menus.', 'None needed.'));

  // site_fields: a required field without a value renders as nothing.
  const missingFields = input.siteFields ? missingRequiredSiteFields(input.siteFields) : [];
  items.push(missingFields.length
    ? item('site_fields', 'warning', `${missingFields.length} required site field${missingFields.length === 1 ? ' has' : 's have'} no value. Where the site shows ${missingFields.length === 1 ? 'it' : 'them'}, visitors see nothing.`,
      'Fill in each listed field on its settings page under Site fields.', missingFields.map(entry => `${entry.group.label}: ${entry.label} (${entry.name})`))
    : item('site_fields', 'ok', input.siteFields?.groups.length ? 'Every required site field has a value.' : 'The site has no site fields.', 'None needed.'));

  // live_snippets: live content on a site that cannot serve live files only changes at publication.
  const snippets = input.snippets ?? [];
  const liveFields = input.siteFields ? liveSiteFieldNames(input.siteFields.groups) : [];
  const liveCount = snippets.length + liveFields.length;
  items.push(liveCount && input.liveFiles && !input.liveFiles.base_url
    ? item('live_snippets', 'warning', `The site has ${[snippets.length ? `${snippets.length} snippet${snippets.length === 1 ? '' : 's'}` : '', liveFields.length ? `${liveFields.length} live site field${liveFields.length === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')}, but nowhere to serve live files, so ${liveCount === 1 ? 'it changes' : 'they change'} only when the site is published. ${input.liveFiles.reason ?? ''}`.trim(),
      'Set a media host for the site or the organization in Publishing, or publish after each change.', [...snippets.map(snippet => `Snippet: ${snippet.name} (${snippet.id})`), ...liveFields.map(name => `Live site field: ${name}`)])
    : item('live_snippets', 'ok', liveCount ? 'Snippets and live site fields reach the live site without a publication.' : 'The site has no live snippets.', 'None needed.'));

  // demo_media: sample files from a template package that live content shows.
  const demoShown = demoMediaReferenced(media, [live, partials, publishedTemplates, settings.default_og_image ?? '', settings.logo ?? '', settings.favicon ?? '']);
  items.push(demoShown.length
    ? item('demo_media', 'warning', `${demoShown.length} demo image${demoShown.length === 1 ? '' : 's'} from a template package ${demoShown.length === 1 ? 'is' : 'are'} used on live pages and will be published.`,
      'Replace each listed file with your own in the Media library, or keep it there to mark it as the site\'s own.', demoShown.map(entry => `${entry.filename || entry.id} (${entry.id})`))
    : item('demo_media', 'ok', media.some(entry => entry.demo) ? 'Demo images from template packages are not used on live pages.' : 'The site uses no demo images.', 'None needed.'));

  // placeholders: bracketed sample text such as "[Feature name]" left on live pages and global blocks.
  const placeholders = placeholderFindings({ pages: live, partials });
  if (placeholders.length) {
    const shown = placeholders.slice(0, MAX_DETAILS);
    items.push({
      ...item('placeholders', 'warning', `${placeholders.length} live page${placeholders.length === 1 ? '' : 's'} or global block${placeholders.length === 1 ? '' : 's'} still show${placeholders.length === 1 ? 's' : ''} placeholder text such as "${placeholders[0].examples[0]}".`,
        'Replace each bracketed placeholder with the real text, or remove the block.', shown.map(placeholderLine)),
      links: shown.map(entry => ({ label: entry.label, href: placeholderEditorHref(input.siteId, entry) })),
    });
  } else items.push(item('placeholders', 'ok', 'No placeholder text is left on live pages.', 'None needed.'));

  // empty_required_fields: blocks whose required field is empty (an image without a file, a button without a link).
  const emptyFields = emptyRequiredFieldFindings({ settings, pages: live, partials, pageTemplates: publishedTemplates, blockTypes: input.blockTypes as never, contentTypes: input.contentTypes as never });
  if (emptyFields.length) {
    const shown = emptyFields.slice(0, MAX_DETAILS);
    items.push({
      ...item('empty_required_fields', 'warning', `${emptyFields.length} block${emptyFields.length === 1 ? ' has' : 's have'} a required field left empty, such as an image without a file or a button without a link. ${emptyFields.length === 1 ? 'It is' : 'They are'} published without it, so visitors see a gap or nothing.`,
        'Open each block and fill in the field, or remove the block.', shown.map(emptyRequiredFieldLine)),
      links: shown.map(entry => ({ label: entry.label, href: emptyRequiredFieldHref(input.siteId, entry) })),
    });
  } else items.push(item('empty_required_fields', 'ok', 'Every block on live pages has its required fields filled in.', 'None needed.'));

  // time_zone: opening hours and dated snippets need the business's time zone (older sites may lack it).
  const timed = [
    ...(input.siteFields?.groups ?? []).flatMap(group => group.fields.filter(field => field.presentation === 'opening_hours').map(field => `Site field: ${field.label} (${field.name})`)),
    ...snippets.filter(snippet => snippet.kind === 'dated').map(snippet => `Dated snippet: ${snippet.name} (${snippet.id})`),
  ];
  items.push(timed.length && !input.settings.time_zone
    ? item('time_zone', 'warning', 'The site has no time zone, but it shows opening hours or dated snippets, which depend on which day and hour it is at the business.',
      'Choose the site\'s time zone in Settings, next to Language. It decides which day and hour it is at the business.', timed)
    : item('time_zone', 'ok', input.settings.time_zone ? `The site's time zone is ${input.settings.time_zone}.` : 'Nothing on the site depends on the time zone.', 'None needed.'));

  // compressed_pages: what the last publication decided and, after it went live, observed. No provider call. It stays
  // on the checklist until a publication verifies the rule, so a failure that repeats is not lost in one job's log.
  const compression = input.transportCompression;
  if (!compression) {
    items.push(item('compressed_pages', 'suggestion', 'No publication of the main version has reported whether its pages are sent compressed.', 'Publish the site; the publication reports it.'));
  } else {
    // The home page, the heaviest other page and one stylesheet or script, each read once after the publication went live.
    const plain = uncompressedObservations(compression);
    const encoding = compression.observed?.content_encoding;
    // From a Worker the check rarely sees Content-Encoding; an answer without no-transform is one Cloudflare compresses.
    const others = [...(compression.observed_pages ?? []), ...(compression.observed_assets ?? [])].filter(entry => entry.answered && (entry.content_encoding || entry.no_transform === false));
    const alsoChecked = others.length ? ` ${others.map(entry => { try { return new URL(entry.url).pathname; } catch { return entry.url; } }).join(' and ')} ${others.length > 1 ? 'are' : 'is'} sent compressed too.` : '';
    if (compression.state === 'enabled' && !plain.length) {
      // Still a pass: the pages came without no-transform. The note says that the zone rule itself does not act on a DNS-only host.
      const dnsOnly = compression.code === 'host_not_proxied' ? ' The website record of the host is DNS only, so Cloudflare Pages serves it directly and Typeroll\'s compression rule does not act on it; nothing needs to be done.' : '';
      items.push({ ...item('compressed_pages', 'ok', `HTML is sent compressed on ${compression.hosts?.join(', ') ?? 'the website host'}${encoding ? ` (${encoding})` : ''}.${alsoChecked}${dnsOnly}`, 'None needed.'),
        ...(dnsOnly ? { code: compression.code } : {}) });
    } else if (compression.state === 'enabled' && !plain.some(entry => entry.kind === 'home')) {
      // The home page came compressed, but another page or a stylesheet or script did not.
      const which = describeObservations(plain);
      items.push({ ...item('compressed_pages', 'warning',
        `${which[0]!.toUpperCase()}${which.slice(1)} ${plain.length > 1 ? 'are' : 'is'} sent uncompressed, so the site takes longer to load on slow connections. ${compression.message}`,
        'Check Cloudflare → Speed → Optimization → Content Optimization (compression) and any Compression Rule for this host, then publish again.'), code: compression.code });
    } else {
      const waiting = compression.state === 'not_applicable' && ['domain_not_active', 'dry_run', 'next_publication'].includes(compression.code);
      // A DNS-only record's next_step says that proxying is optional; that is no fix for uncompressed pages. Only a host
      // that was read as DNS only gets the proxy as a way out, in words that fit this finding.
      const dnsOnlyFix = compression.code !== 'host_not_proxied' ? undefined : compression.proxied === false
        ? 'The website record of the host is DNS only, so Cloudflare Pages answers directly and the zone\'s rule and compression settings do not apply. Turning on the Cloudflare proxy for that record lets them apply; then publish again.'
        : 'Resolve the cause in the message, then publish again.';
      const fix = dnsOnlyFix ?? compression.next_step
        ?? (compression.code === 'permission_required' ? 'Approve the Config Settings permission on the organization\'s Cloudflare connection, then publish again.'
          : compression.code === 'external_dns' || compression.code === 'zone_unavailable' ? 'Let Typeroll manage the host\'s DNS in a connected Cloudflare account, then publish again.'
          : compression.code === 'next_publication' ? 'Publish the site again; that publication sends HTML compressed.'
          : waiting ? 'Publish again once the website host is live.'
          : compression.code === 'provider_error' ? providerErrorFix(compression.provider_error)
          : 'Resolve the cause in the message, then publish again.');
      items.push({ ...item('compressed_pages', waiting ? 'suggestion' : 'warning',
        `Pages are sent uncompressed, so they take longer to load on slow connections. ${compression.message}`, fix), code: compression.code });
    }
  }

  // page_weight: the HTML a visitor downloads, measured in the last publication's single check.
  const measured = [compression?.observed, ...(compression?.observed_pages ?? [])].flatMap(entry => {
    const bytes = transferredBytes(entry);
    return entry && bytes !== null ? [{ path: new URL(entry.url).pathname, bytes }] : [];
  });
  const kilobytes = (bytes: number) => `${Math.round(bytes / 1024)} kB`;
  const heavy = measured.filter(entry => entry.bytes > MAX_PAGE_HTML_BYTES);
  if (!measured.length) items.push(item('page_weight', 'suggestion', 'No publication of the main version has measured how much HTML its pages send.', 'Publish the site; the publication measures the home page and the heaviest other page.'));
  else if (heavy.length) {
    items.push(item('page_weight', 'warning', `${heavy.length === 1 ? 'A page sends' : `${heavy.length} pages send`} more than ${kilobytes(MAX_PAGE_HTML_BYTES)} of HTML, so the first view is slow on a phone.`,
      compression?.observed?.no_transform ? 'Send pages compressed first (the Compressed pages item), then publish again.' : 'Move large inline SVG or data: images to files, shorten long lists with pagination, and remove hidden copies of content, then publish again.',
      heavy.map(entry => `${entry.path} (${kilobytes(entry.bytes)})`)));
  } else items.push(item('page_weight', 'ok', `${measured.map(entry => `${entry.path} sends about ${kilobytes(entry.bytes)}`).join(', ')} of HTML; at most ${kilobytes(MAX_PAGE_HTML_BYTES)} is the limit.`, 'None needed.'));

  // embeds: what each embedded address answered the last publication, and whether it lets this website show it.
  const embedReport = input.embedChecks;
  const refused = (embedReport?.embeds ?? []).filter(entry => !['ok', 'not_checked'].includes(entry.verdict));
  const unread = (embedReport?.embeds ?? []).filter(entry => entry.verdict === 'not_checked').length + (embedReport?.omitted ?? 0);
  const savedEmbeds = embedReport ? 0 : collectEmbeds({ pages: input.pages, partials: input.partials, settings: input.settings }).length;
  if (refused.length) {
    items.push(item('embeds', 'warning', `${refused.length} embed${refused.length === 1 ? ' does' : 's do'} not show on ${embedReport!.host}.`,
      'Follow what each address needs: allow its host, ask its owner to allow this website, or replace it. Then publish again.', refused.map(entry => `${entry.pages.join(', ')}: ${entry.message}`)));
  } else if (unread || savedEmbeds) {
    items.push(item('embeds', 'suggestion', unread ? `${unread} embedded address${unread === 1 ? ' was' : 'es were'} not checked by the last publication.` : `The site has ${savedEmbeds} embed${savedEmbeds === 1 ? '' : 's'} that no publication has checked.`,
      unread ? `Check ${unread === 1 ? 'it' : 'them'} in a browser on the published address.` : 'Publish the site; the publication checks each embedded address once.'));
  } else items.push(item('embeds', 'ok', embedReport?.embeds.length ? `All ${embedReport.embeds.length} embedded addresses answer and let ${embedReport.host} show them.` : 'The site has no embeds from other websites.', 'None needed.'));

  // orphan_pages
  const liveSources = new Set([...live.map(page => `page:${page.id}`), ...partials.map(partial => `partial:${partial.id}`), ...publishedTemplates.map(t => `template:${t.id}`), ...[...placedMenus].map(id => `menu:${id}`)]);
  const listed = new Set<string>();
  for (const page of live) listedContentTypes(page.blocks, listed);
  for (const partial of partials) listedContentTypes(partial.blocks, listed);
  for (const template of input.templates) listedContentTypes(template.blocks, listed);
  const norm = (path: string) => path.replace(/\/+$/, '') || '/';
  const linked = new Map<string, Set<string>>();
  for (const link of input.links.links ?? []) {
    if (!liveSources.has(link.from)) continue;
    const set = linked.get(norm(link.path)) ?? new Set<string>();
    set.add(link.from); linked.set(norm(link.path), set);
  }
  const orphans = indexable.filter(page => page.path !== '/' && !listed.has(page.content_type ?? 'page')
    && ![...(linked.get(norm(label(page))) ?? [])].some(from => from !== `page:${page.id}`));
  items.push(orphans.length
    ? item('orphan_pages', 'warning', `${orphans.length} indexable page${orphans.length === 1 ? ' is' : 's are'} not linked from any other page, menu or listing.`, 'Link each page from a related page, a menu or a listing so visitors and crawlers can reach it.', orphans.map(label))
    : item('orphan_pages', 'ok', 'Every indexable page is linked from somewhere else.', 'None needed.'));

  // duplicate_titles / duplicate_descriptions / long_descriptions
  const groups = (key: (page: Page) => string | undefined) => {
    const map = new Map<string, Page[]>();
    for (const page of indexable) { const value = key(page)?.trim().toLowerCase(); if (value) map.set(value, [...(map.get(value) ?? []), page]); }
    return [...map.values()].filter(group => group.length > 1);
  };
  const titleGroups = groups(page => page.seo_title || page.title);
  items.push(titleGroups.length
    ? item('duplicate_titles', 'warning', `${titleGroups.length} title${titleGroups.length === 1 ? ' is' : 's are'} shared by several pages.`, 'Give each page a title that says what is different about it.', titleGroups.map(group => `${group[0].seo_title || group[0].title}: ${group.map(label).join(', ')}`))
    : item('duplicate_titles', 'ok', 'Page titles are unique.', 'None needed.'));
  const descriptionGroups = groups(page => page.seo_description);
  const missingDescription = indexable.filter(page => !page.seo_description?.trim() && page.path !== '/');
  if (descriptionGroups.length || missingDescription.length > 1) {
    const details = [...descriptionGroups.map(group => `Same description: ${group.map(label).join(', ')}`), ...(missingDescription.length > 1 ? [`Fall back to the site description: ${missingDescription.map(label).join(', ')}`] : [])];
    items.push(item('duplicate_descriptions', 'warning', `${descriptionGroups.length + (missingDescription.length > 1 ? 1 : 0)} description${descriptionGroups.length + (missingDescription.length > 1 ? 1 : 0) === 1 ? ' is' : 's are'} shared by several pages.`, 'Write a specific seo_description for each page.', details));
  } else items.push(item('duplicate_descriptions', 'ok', 'Page descriptions are unique.', 'None needed.'));
  const long = indexable.filter(page => (page.seo_description?.trim().length ?? 0) > MAX_DESCRIPTION_LENGTH);
  items.push(long.length
    ? item('long_descriptions', 'warning', `${long.length} description${long.length === 1 ? ' is' : 's are'} longer than ${MAX_DESCRIPTION_LENGTH} characters and may be cut off in search results.`, `Keep seo_description under ${MAX_DESCRIPTION_LENGTH} characters, with the key point first.`, long.map(page => `${label(page)} (${page.seo_description!.trim().length})`))
    : item('long_descriptions', 'ok', `Descriptions fit in ${MAX_DESCRIPTION_LENGTH} characters.`, 'None needed.'));

  // heading_h1
  const shared = partials.reduce((sum, partial) => sum + (partial.kind === 'free' ? 0 : countH1(partial.blocks, blockTypes)), 0);
  const h1Problems = indexable.flatMap(page => {
    const own = page.content_mode === 'html' || (!page.blocks?.length && page.html_content) ? (page.html_content?.match(/<h1\b/gi) ?? []).length : countH1(page.blocks, blockTypes);
    const fromTemplate = page.template ? countH1(templates.get(page.template)?.blocks, blockTypes) : 0;
    const total = own + fromTemplate + shared;
    return total === 1 ? [] : [`${label(page)}: ${total} H1`];
  });
  items.push(h1Problems.length
    ? item('heading_h1', 'warning', `${h1Problems.length} page${h1Problems.length === 1 ? ' has' : 's have'} no H1 or more than one.`, 'Give each page exactly one H1 that names its topic; use H2 for sections. A Site title block in the header should not be an H1.', h1Problems)
    : item('heading_h1', 'ok', 'Every indexable page has one H1.', 'None needed.'));

  // duplicate_fonts / custom_css_overrides
  const css = lintSiteCss(settings, [
    ...live.map(page => ({ kind: 'page' as const, id: page.id, css: page.custom_css, blocks: page.blocks })),
    ...partials.map(partial => ({ kind: 'partial' as const, id: partial.id, blocks: partial.blocks })),
    ...input.templates.map(template => ({ kind: 'template' as const, id: template.id, blocks: template.blocks })),
    ...input.blockTypes.filter(type => type.origin !== 'core').map(type => ({ kind: 'block_type' as const, id: type.id, css: type.styles })),
  ]);
  const dupFonts = css.filter(finding => finding.code === 'css_duplicate_font_load');
  items.push(dupFonts.length
    ? item('duplicate_fonts', 'warning', `${[...new Set(dupFonts.map(f => f.value))].join(', ')} ${dupFonts.length === 1 ? 'is' : 'are'} loaded again next to the theme's own font loading.`, dupFonts[0].alternative, dupFonts.map(f => `${f.source} ${f.path}: ${f.value}`))
    : item('duplicate_fonts', 'ok', 'Theme fonts are loaded once.', 'None needed.'));
  const overrides = css.filter(finding => finding.code !== 'css_duplicate_font_load');
  items.push(overrides.length
    ? item('custom_css_overrides', 'warning', `Custom CSS works against the theme: ${[...new Set(overrides.map(f => CSS_LABEL[f.code]))].join(', ')}.`, 'Run lint_design_tokens for each finding and the Style, token or block setting that replaces it.', overrides.map(f => `${f.source} ${f.path}: ${f.message}`))
    : item('custom_css_overrides', 'ok', 'Custom CSS does not override the theme.', 'None needed.'));

  // ai_crawler_zone_conflict
  const sitePolicy = ['allow_all', 'no_training', 'block_all'].includes(String((settings as { ai_crawler_policy?: unknown }).ai_crawler_policy))
    ? String((settings as { ai_crawler_policy?: unknown }).ai_crawler_policy) : 'allow_all';
  const dashboard = 'Check the zone in the Cloudflare dashboard under Security > Settings > Bot traffic: the AI crawler policies (Search, Training, Agents) and managed robots.txt should match the site\'s ai_crawler_policy. A Training "Block" can also block Googlebot, Bingbot and Applebot.';
  const zone = input.zone;
  if (zone.status === 'read') {
    const result = compareZoneAiPolicy(zone.policy, sitePolicy);
    items.push(item('ai_crawler_zone_conflict', result.status, result.message, result.fix, result.details));
  } else if (zone.status === 'no_host') {
    items.push(item('ai_crawler_zone_conflict', 'ok', 'The site has no website host yet, so no zone policy applies.', 'None needed.'));
  } else {
    const message = zone.status === 'no_permission' ? `The Cloudflare connection may not read bot settings for ${zone.host}.`
      : zone.status === 'no_zone' ? `${zone.host} is not in a connected Cloudflare account, so its AI crawler settings could not be compared.`
        : zone.status === 'unavailable' ? `Cloudflare did not answer the bot settings check for ${zone.host}.`
          : 'No Cloudflare connection, so the zone\'s AI crawler settings could not be compared.';
    items.push(item('ai_crawler_zone_conflict', 'suggestion', message, dashboard));
  }

  // structured_data
  const jsonLd = live.flatMap(page => checkJsonLd(page.json_ld).map(issue => `${label(page)}: ${issue.message}${issue.path && issue.path !== '.' ? ` (${issue.path})` : ''}`));
  items.push(jsonLd.length
    ? item('structured_data', 'warning', `${jsonLd.length} structured-data problem${jsonLd.length === 1 ? '' : 's'} in page JSON-LD.`, 'Add the missing properties or fix the dates and URLs; remove schema that does not match visible content.', jsonLd)
    : item('structured_data', 'ok', 'Page JSON-LD has the required properties.', 'None needed.'));

  const order = new Map(READINESS_ITEM_IDS.map((id, index) => [id, index]));
  items.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
  return {
    site_id: input.siteId,
    checked_at: (input.now ?? new Date()).toISOString(),
    summary: {
      ok: items.filter(entry => entry.status === 'ok').length,
      suggestions: items.filter(entry => entry.status === 'suggestion').length,
      warnings: items.filter(entry => entry.status === 'warning').length,
    },
    delivery: deliveryReadiness(items, input),
    items,
  };
}

/** Compression that waits for the next publication or a live host is still uncompressed now, so it is not a pass. */
const UNCOMPRESSED_NOW = new Set(['next_publication']);

/** Whether the published address passed what Typeroll can measure of the workspace's delivery check. */
function deliveryReadiness(items: ReadinessItem[], input: ReadinessInput): DeliveryReadiness {
  const checks = DELIVERY_ITEM_IDS.map(id => {
    const entry = items.find(candidate => candidate.id === id)!;
    return { item: id, status: entry.status === 'ok' ? 'passed' as const : entry.status === 'warning' || UNCOMPRESSED_NOW.has(entry.code ?? '') ? 'failed' as const : 'not_measured' as const };
  });
  const status = checks.some(check => check.status === 'failed') ? 'failed' : checks.some(check => check.status === 'not_measured') ? 'not_measured' : 'passed';
  const browser = `This report cannot measure ${DELIVERY_NOT_MEASURED_HERE.join('; ')}. Run ${DELIVERY_SCRIPT} on the published address for those.`;
  const failed = checks.filter(check => check.status === 'failed').map(check => check.item).join(', ');
  const observed = input.transportCompression?.observed;
  return {
    status, checks, not_measured_here: [...DELIVERY_NOT_MEASURED_HERE], script: DELIVERY_SCRIPT,
    message: status === 'failed' ? `The site is not ready to deliver: ${failed} failed on the published address. Publishing is not stopped. ${browser}`
      : status === 'not_measured' ? `The site does not count as ready to deliver yet: the last publication did not measure everything. ${browser}`
        : `What Typeroll measures on the published address passed. ${browser} The site is ready to deliver when that passes too.`,
    address: observed ? new URL(observed.url).origin : input.embedChecks ? `https://${input.embedChecks.host}` : null,
    measured_at: observed?.checked_at ?? input.embedChecks?.checked_at ?? null,
  };
}

/** Web Analytics site codes the live check re-reads; a live "ok" supersedes a saved setup with one of these. */
const LIVE_ANALYTICS_CODES = new Set(['analytics_site_disabled', 'analytics_site_host_mismatch', 'analytics_site_not_found']);

function analyticsSetupItem(state: NonNullable<SiteApps['apps']>['analytics'], live: AnalyticsSiteCheck | null | undefined, now: Date): ReadinessItem {
  const coded = (entry: ReadinessItem, code?: string): ReadinessItem => code ? { ...entry, code } : entry;
  const setup = analyticsSetupView(state, now);
  if (!state?.enabled) {
    return setup?.status === 'warning' && setup.message
      ? coded(item('analytics_setup', 'warning', setup.message, setup.next_step ?? 'Enable Analytics.'), setup.code)
      : item('analytics_setup', 'ok', 'Analytics is off, and no event rules expect it to record events.', 'None needed.');
  }
  if (live?.status === 'problem') return coded(item('analytics_setup', 'warning', live.message, live.next_step), live.code);
  if (setup?.status === 'action_required' && !(live?.status === 'ok' && LIVE_ANALYTICS_CODES.has(setup.code ?? ''))) {
    return coded(item('analytics_setup', 'warning', setup.message ?? 'Analytics is enabled, but its setup needs an action.', setup.next_step ?? 'Enable Analytics again.'), setup.code);
  }
  if (live?.status === 'unknown') return coded(item('analytics_setup', 'suggestion', live.message, live.next_step), live.code);
  if (live?.status === 'ok') return item('analytics_setup', 'ok', live.message, 'None needed.');
  return item('analytics_setup', 'suggestion', 'Analytics is enabled, but its Cloudflare Web Analytics site was not checked.',
    'Run the report again, or confirm in the Cloudflare dashboard (Analytics & Logs → Web Analytics) that the site is enabled.');
}

/** Load saved content for a site and version and build the report. */
export async function readSiteReadiness(args: {
  store: ReadWriteStore;
  orgId: string;
  siteId: string;
  versionId: string;
  site: Site & { id: string };
  readZone: () => Promise<ZoneAiPolicyRead>;
  /** Live check of the Analytics app's Web Analytics site; bounded and best effort. */
  readAnalyticsSite?: () => Promise<AnalyticsSiteCheck | null>;
}): Promise<SiteReadinessReport> {
  const { store, orgId, siteId, versionId } = args;
  const [settings, pages, partials, templates, contentTypes, blockTypes, menus, siteFields, media, apps, links, zone, analyticsSite] = await Promise.all([
    vstore.settings(orgId, siteId, versionId),
    vstore.pages(orgId, siteId, versionId),
    vstore.partials(orgId, siteId, versionId),
    vstore.pageTemplates(orgId, siteId, versionId),
    vstore.contentTypes(orgId, siteId, versionId),
    vstore.blockTypes(orgId, siteId, versionId),
    vstore.menus(orgId, siteId, versionId),
    vstore.siteFields(orgId, siteId, versionId),
    store.listDocs<Media>(paths.media(orgId, siteId)),
    store.getDoc<SiteApps>(paths.apps(orgId, siteId)),
    checkInternalLinks({ store, orgId, siteId, versionId, site: args.site, includeLinks: true, fragments: false }),
    args.readZone().catch(fallBack('site-readiness/readSiteReadiness/readZone', ({ status: 'unavailable', host: args.site.domain ?? '' }) as ZoneAiPolicyRead)),
    args.readAnalyticsSite
      ? args.readAnalyticsSite().catch(fallBack<AnalyticsSiteCheck>('site-readiness/readSiteReadiness/readAnalyticsSite', { status: 'unknown', code: 'analytics_provider_error',
        message: 'The Web Analytics site check failed unexpectedly.', next_step: 'Run the report again.' }))
      : Promise.resolve(undefined),
  ]);
  if (!settings) throw new Error('Site settings not found');
  const snippets = await store.listDocs<Snippet>(paths.snippets(orgId, siteId));
  const liveFiles = snippets.length || liveSiteFieldNames(siteFields.groups).length
    ? await (await import('./snippet-write')).snippetLiveInfo({ orgId, siteId }) : undefined;
  const lastPublication = await lastPublicationJob(store, orgId, siteId);
  return buildSiteReadiness({ siteId, settings, pages, partials, templates, contentTypes, blockTypes, menus, siteFields, snippets, liveFiles, media, apps: apps ?? null, links, zone, analyticsSite,
    transportCompression: lastPublication?.transport_compression ?? null, embedChecks: (lastPublication?.embed_checks as EmbedCheckReport | null | undefined) ?? null });
}

/** The job that produced the site's current main publication, or null: what it measured on the published address. */
async function lastPublicationJob(store: ReadWriteStore, orgId: string, siteId: string): Promise<DeployJob | null> {
  try {
    const target = await store.getDoc<{ last_publication?: { snapshot_job_id?: string } | null }>(`${paths.site(orgId, siteId)}/publishing_targets/main`);
    const jobId = target?.last_publication?.snapshot_job_id;
    if (!jobId) return null;
    return await store.getDoc<DeployJob>(paths.deploy(orgId, siteId, jobId));
  } catch (error) { logSkipped('site-readiness/lastPublicationJob/getDoc', error); return null; }
}

/** What to do when Cloudflare refused or did not answer Typeroll's Configuration Rule change. */
function providerErrorFix(failure: { status: number; codes: number[]; operation: string | null } | undefined): string {
  if (!failure || failure.status >= 500 || failure.status === 429) return 'Cloudflare did not complete the change. Publish again; the next publication retries it.';
  const codes = failure.codes.length ? `, Cloudflare error ${failure.codes.join(', ')}` : '';
  return `Cloudflare refused the change (HTTP ${failure.status}${codes}). Publishing again repeats the same change, so if it fails again, ` +
    'open Cloudflare → Rules → Configuration Rules for this zone and check the rules named typeroll_compression_…, or report the code to the hosting operator.';
}
