/**
 * Launch readiness in the portal's words. The readiness report
 * (lib/site-readiness.ts) also serves the API and MCP, where its `fix` names
 * settings keys and agent tools (`default_og_image`, `tr-imagegen`). The
 * Overview shows the sentences below instead, each with a link to the screen
 * that fixes it. API and MCP responses keep their text.
 *
 * Browser-safe: no Node imports.
 */

export interface ReadinessItemView {
  id: string;
  status: 'ok' | 'suggestion' | 'warning';
  message: string;
  fix: string;
  code?: string;
}

export interface ReadinessAction {
  /** What to do, in plain language. */
  text: string;
  /** The screen that fixes it, when the portal has one. */
  href?: string;
  hrefLabel?: string;
}

const site = (siteId: string) => `/app/sites/${encodeURIComponent(siteId)}`;
const settings = (siteId: string, section: string, field?: string) => `${site(siteId)}/settings?section=${section}${field ? `#${field}` : ''}`;

/** Settings keys and agent tools that can be left in text the table below does not rewrite. */
const KEY_LABELS: Array<[RegExp, string]> = [
  [/,? or create one with tr-imagegen,?/g, ''],
  [/\bdefault_og_image\b/g, 'the default share image'],
  [/\bog_image\b/g, 'the page’s share image'],
  [/\bseo_description\b/g, 'page description'],
  [/\borganization\.name\b/g, 'Organization name'],
  [/\borganization\.logo\b/g, 'Organization logo'],
  [/\borganization\.same_as\b/g, 'Profile URLs'],
  [/\bcookie_consent\.privacy_policy_url\b/g, 'Privacy policy URL'],
  [/\bcookie_consent\b/g, 'the cookie banner'],
  [/\bsitewide_noindex\b/g, 'Hide every page from search engines'],
  [/\bai_crawler_policy\b/g, 'AI crawlers setting'],
  [/Run lint_design_tokens for each finding and the/g, 'Use the'],
];

/** Replace settings keys and tool names with what the portal calls them. */
export function withoutSettingKeys(text: string): string {
  return KEY_LABELS.reduce((value, [pattern, label]) => value.replace(pattern, label), text).replace(/\s{2,}/g, ' ').trim();
}

/** What to do about an open readiness item, and where. */
export function readinessAction(item: ReadinessItemView, siteId: string): ReadinessAction {
  const pages = { href: `${site(siteId)}/pages`, hrefLabel: 'Open Pages' };
  const seo = (field?: string) => ({ href: settings(siteId, 'seo', field), hrefLabel: 'Open SEO settings' });
  switch (item.id) {
    case 'share_image':
      return { text: item.status === 'suggestion'
        ? 'Optional: choose a picture of 1200 × 630 px as the default share image. Pages without a picture of their own show it when they are shared.'
        : 'Use a PNG or JPEG of at least 1200 × 630 px as the default share image and as each page’s share image.', ...seo('setting-default_og_image') };
    case 'home_description':
      return item.code === 'home_page_missing'
        ? { text: 'Give a published page the address /, usually your Home page, in its page settings.', ...pages }
        : { text: 'Open the Home page and write a description in its SEO settings that says what the site offers.', ...pages };
    case 'organization':
      return { text: 'Fill in Organization name and Logo URL (a square PNG or JPEG) under Organization schema.', ...seo('setting-organization-name') };
    case 'same_as':
      return { text: 'Add the addresses of your official profiles, such as a Facebook page or a LinkedIn company page, under Profile URLs.', ...seo('setting-organization-same_as') };
    case 'favicon':
      return { text: 'Choose a square icon as the Favicon in General settings.', href: settings(siteId, 'general', 'setting-favicon'), hrefLabel: 'Open General settings' };
    case 'analytics_consent':
      return { text: item.status === 'warning'
        ? 'Turn on the cookie banner and load tags through the Integrations app, so they wait for consent.'
        : 'Turn on the Analytics module (no cookies), or add your tags in the Integrations app with the cookie banner on.', href: settings(siteId, 'integrations'), hrefLabel: 'Open Integrations settings' };
    case 'privacy_page':
      return { text: 'Publish a privacy page, link to it in the footer, and enter its address as Privacy policy URL in the cookie banner settings.',
        href: settings(siteId, 'integrations', 'setting-cookie_consent-privacy_policy_url'), hrefLabel: 'Open Integrations settings' };
    case 'contact_page':
      return { text: 'Publish a contact page with your email address or phone number.', ...pages };
    case 'indexable_pages':
      return item.status === 'warning'
        ? { text: 'Turn off “Hide every page from search engines” in SEO settings when the site is ready to be found.', ...seo() }
        : { text: withoutSettingKeys(item.fix), ...pages };
    case 'duplicate_descriptions':
      return { text: 'Write a description of its own for each page listed, in the page’s SEO settings.', ...pages };
    case 'long_descriptions':
      return { text: 'Keep each listed page’s description under 160 characters, with the key point first.', ...pages };
    case 'orphan_pages':
    case 'menus':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/menus`, hrefLabel: 'Open Menus' };
    case 'duplicate_titles':
    case 'heading_h1':
      return { text: withoutSettingKeys(item.fix), ...pages };
    case 'site_fields':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/site-fields`, hrefLabel: 'Open Site fields' };
    case 'demo_media':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/media`, hrefLabel: 'Open Media' };
    case 'time_zone':
      return { text: withoutSettingKeys(item.fix), href: settings(siteId, 'general', 'setting-time_zone'), hrefLabel: 'Open General settings' };
    case 'live_snippets':
      return { text: withoutSettingKeys(item.fix), href: settings(siteId, 'publishing'), hrefLabel: 'Open Publishing settings' };
    case 'duplicate_fonts':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/fonts`, hrefLabel: 'Open Fonts' };
    case 'custom_css_overrides':
      return { text: 'Replace each listed custom CSS rule with the matching Style, design token or block setting.', href: `${site(siteId)}/styles`, hrefLabel: 'Open Styles' };
    case 'ai_crawler_zone_conflict':
      return { text: withoutSettingKeys(item.fix), ...seo('setting-ai_crawler_policy') };
    case 'page_weight':
      return { text: item.status === 'warning' ? withoutSettingKeys(item.fix) : 'Publish the site. The publication measures its pages.', ...pages };
    case 'embeds':
      return { text: withoutSettingKeys(item.fix), ...pages };
    default:
      return { text: withoutSettingKeys(item.fix) };
  }
}

/** Whether a report item stops a publication (the readiness report itself never does; a missing home page fails validation). */
export const blocksPublication = (item: ReadinessItemView) => item.code === 'home_page_missing';
