/**
 * Launch readiness in the portal's words. The readiness report
 * (lib/site-readiness.ts) also serves the API and MCP, where its `fix` names
 * settings keys and agent tools (`default_og_image`, `tr-imagegen`). The
 * Overview shows the sentences below instead, each with a link to the screen
 * that fixes it. API and MCP responses keep their text.
 *
 * Browser-safe: no Node imports.
 */

import { englishContent, type ContentT } from './content-i18n';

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
export function readinessAction(item: ReadinessItemView, siteId: string, t: ContentT = englishContent): ReadinessAction {
  const pages = { href: `${site(siteId)}/pages`, hrefLabel: t('content.overview.readiness.open_pages') };
  const seo = (field?: string) => ({ href: settings(siteId, 'seo', field), hrefLabel: t('content.overview.readiness.open_seo') });
  switch (item.id) {
    case 'share_image':
      return { text: item.status === 'suggestion'
        ? t('content.overview.readiness.action.share_image_optional')
        : t('content.overview.readiness.action.share_image'), ...seo('setting-default_og_image') };
    case 'home_description':
      return item.code === 'home_page_missing'
        ? { text: t('content.overview.readiness.action.home_missing'), ...pages }
        : { text: t('content.overview.readiness.action.home_description'), ...pages };
    case 'organization':
      return { text: t('content.overview.readiness.action.organization'), ...seo('setting-organization-name') };
    case 'same_as':
      return { text: t('content.overview.readiness.action.same_as'), ...seo('setting-organization-same_as') };
    case 'favicon':
      return { text: t('content.overview.readiness.action.favicon'), href: settings(siteId, 'general', 'setting-favicon'), hrefLabel: t('content.overview.readiness.open_general') };
    case 'analytics_consent':
      return { text: item.status === 'warning'
        ? t('content.overview.readiness.action.consent_warning')
        : t('content.overview.readiness.action.consent'), href: settings(siteId, 'integrations'), hrefLabel: t('content.overview.readiness.open_integrations') };
    case 'privacy_page':
      return { text: t('content.overview.readiness.action.privacy_page'),
        href: settings(siteId, 'integrations', 'setting-cookie_consent-privacy_policy_url'), hrefLabel: t('content.overview.readiness.open_integrations') };
    case 'contact_page':
      return { text: t('content.overview.readiness.action.contact_page'), ...pages };
    case 'indexable_pages':
      return item.status === 'warning'
        ? { text: t('content.overview.readiness.action.noindex'), ...seo() }
        : { text: withoutSettingKeys(item.fix), ...pages };
    case 'duplicate_descriptions':
      return { text: t('content.overview.readiness.action.duplicate_descriptions'), ...pages };
    case 'long_descriptions':
      return { text: t('content.overview.readiness.action.long_descriptions'), ...pages };
    case 'orphan_pages':
    case 'menus':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/menus`, hrefLabel: t('content.overview.readiness.open_menus') };
    case 'duplicate_titles':
    case 'heading_h1':
      return { text: withoutSettingKeys(item.fix), ...pages };
    case 'site_fields':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/site-fields`, hrefLabel: t('content.overview.readiness.open_site_fields') };
    case 'demo_media':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/media`, hrefLabel: t('content.overview.readiness.open_media') };
    case 'time_zone':
      return { text: withoutSettingKeys(item.fix), href: settings(siteId, 'general', 'setting-time_zone'), hrefLabel: t('content.overview.readiness.open_general') };
    case 'live_snippets':
      return { text: withoutSettingKeys(item.fix), href: settings(siteId, 'publishing'), hrefLabel: t('content.publish.open_publishing_settings') };
    case 'duplicate_fonts':
      return { text: withoutSettingKeys(item.fix), href: `${site(siteId)}/fonts`, hrefLabel: t('content.overview.readiness.open_fonts') };
    case 'custom_css_overrides':
      return { text: t('content.overview.readiness.action.custom_css'), href: `${site(siteId)}/styles`, hrefLabel: t('content.overview.readiness.open_styles') };
    case 'ai_crawler_zone_conflict':
      return { text: withoutSettingKeys(item.fix), ...seo('setting-ai_crawler_policy') };
    case 'page_weight':
      return { text: item.status === 'warning' ? withoutSettingKeys(item.fix) : t('content.overview.readiness.action.page_weight'), ...pages };
    case 'embeds':
      return { text: withoutSettingKeys(item.fix), ...pages };
    default:
      return { text: withoutSettingKeys(item.fix) };
  }
}

/** Whether a report item stops a publication (the readiness report itself never does; a missing home page fails validation). */
export const blocksPublication = (item: ReadinessItemView) => item.code === 'home_page_missing';
