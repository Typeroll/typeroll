import type { WPTaxonomy, WPTerm } from './client';

// Client for the Typeroll Helper plugin (wp-helper-plugin/).
//
// When the customer has installed the plugin and provided its API key, this
// client replaces the standard WP REST calls for the data the plugin exposes
// better: custom post types regardless of show_in_rest, ACF fields, full
// featured-image metadata, builder-specific JSON, menu hierarchy.
//
// The migration workflow reads /info on startup when a key is configured and
// then uses this client for the content-extraction paths. A configured key
// that does not work (plugin absent, wrong key, no HTTPS) fails the run rather
// than importing less; only a run started without a key uses the standard
// WPClient against /wp-json/wp/v2/.
//
// The key is sent only over HTTPS: an http:// site URL is upgraded to https://
// for helper calls, and a redirect to plain http is refused instead of
// followed. Cross-site redirects drop the key (safe-fetch).

import { migrationSourcePolicy, OutboundRequestError, safeFetch, type OutboundPolicy } from '../net/safe-fetch';
import { politeFetch, RequestPacer, type PoliteOptions } from '../net/polite-fetch';
import { WP_MAX_COLLECTION_BYTES, WP_MAX_PAGES } from './client';

const HELPER_POLICY = migrationSourcePolicy({ label: 'Helper URL', allowHttp: false, timeoutMs: 60_000, maxBytes: 32 * 1024 * 1024 });

/** Raised when the helper cannot be used without sending its key over plain HTTP. */
export class HelperTransportError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'HelperTransportError';
  }
}

/** The helper's REST base for a WordPress site URL, always on https. */
export function helperBaseUrl(siteUrl: string): string {
  const trimmed = siteUrl.trim().replace(/\/+$/, '');
  return trimmed.replace(/^http:\/\//i, 'https://') + '/wp-json/typeroll/v1';
}

export interface HelperInfo {
  name: string;
  description: string;
  url: string;
  wp_version: string;
  plugin_version: string;
  acf_active: boolean;
  language: string;
  timezone_string?: string;
  site_logo_id?: number;
}

export interface HelperPostType {
  slug: string;
  name: string;
  singular_name: string;
  description: string;
  public: boolean;
  hierarchical: boolean;
  rest_base: string;
  taxonomies: string[];
  is_builtin: boolean;
  count_published: number;
}

export interface HelperMedia {
  id: number;
  url: string;
  alt: string;
  title: string;
  caption: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  filesize: number | null;
  sizes: Record<string, { url: string; width: number | null; height: number | null }>;
}

export interface HelperItem {
  id: number;
  type: string;
  slug: string;
  status: string;
  /** Password-protected in WordPress (helper 0.4.0+): content and custom data are empty. */
  protected?: boolean;
  title: { rendered: string };
  content: { rendered: string; raw: string };
  excerpt: { rendered: string };
  date: string;
  modified: string;
  link: string;
  parent: number;
  menu_order: number;
  author: number;
  featured_image: HelperMedia | null;
  primary_terms?: Record<string, number>;
  taxonomies: Record<string, Array<{ id: number; name: string; slug: string }>>;
  meta: Record<string, unknown>;
  acf: Record<string, unknown>;
  seo?: HelperPostSEO;
  builder: { kind: string; data: unknown; version?: string } | null;
}

export interface HelperMenu {
  id: number;
  name: string;
  slug: string;
  /** Theme locations the menu fills (helper 0.4.1 and later). */
  locations?: string[];
  items: Array<{
    id: number;
    title: string;
    url: string;
    parent: number;
    order: number;
    target: string;
    classes: string[];
    /** Post type or taxonomy linked to and its id (helper 0.4.1 and later). */
    object?: string;
    object_id?: number;
    type?: string;
    description?: string;
  }>;
}

export interface HelperRedirect {
  from: string;
  to: string;
  status_code: number;
  /** Which plugin the redirect came from. */
  source: string;
  /** `from` is a pattern (helper 0.4.2 and later). */
  regex?: boolean;
  /** Redirection plugin action: url, error, random, pass or nothing (helper 0.4.2 and later). */
  action_type?: string;
  /** Redirection plugin match type: url, login, referrer, ... (helper 0.4.2 and later). */
  match_type?: string;
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

/**
 * Why a source rule cannot become a static path redirect, or null when it can:
 * patterns, conditional matches and non-redirect actions (404/410) are skipped.
 */
export function unsupportedRedirectReason(rule: HelperRedirect): 'regex' | 'action' | 'match' | 'status' | null {
  if (rule.regex) return 'regex';
  if (rule.action_type !== undefined && rule.action_type !== 'url') return 'action';
  if (rule.match_type !== undefined && rule.match_type !== 'url') return 'match';
  if (!REDIRECT_STATUSES.has(Number(rule.status_code))) return 'status';
  return null;
}

export interface HelperRedirectsResult {
  redirects: HelperRedirect[];
  /** { plugin-key: count } — useful for telling the user where data came from. */
  sources: Record<string, number>;
  total: number;
}

export interface HelperPostmeta {
  post_id: number;
  meta_key: string;
  value: unknown;
  value_decoded: unknown;
  value_type: string;
}

/** Normalized per-post SEO from any of Yoast/RankMath/SEOPress/AIOSEO.
 *  Fields are only present when the source had a value. */
export interface HelperPostSEO {
  title?: string;
  description?: string;
  canonical?: string;
  noindex?: boolean;
  nofollow?: boolean;
  og_title?: string;
  og_description?: string;
  og_image?: string;
  twitter_title?: string;
  twitter_description?: string;
  twitter_image?: string;
  focus_keyword?: string;
}

export interface HelperSiteSEO {
  plugin: 'yoast' | 'rankmath' | 'seopress' | 'aioseo' | 'none';
  site: {
    title_separator?: string | null;
    default_title_format?: string | null;
    default_meta_description?: string | null;
    organization?: {
      name?: string | null;
      logo?: string | null;
      same_as?: string[];
    };
    social?: {
      facebook?: string | null;
      instagram?: string | null;
      linkedin?: string | null;
      twitter?: string | null;
      youtube?: string | null;
    };
    default_og_image?: string | null;
  };
}

export class WPHelperClient {
  private base: string;
  constructor(
    siteUrl: string,
    private apiKey: string,
    /** Backoff on 429/503 and the gap between pages (lib/net/polite-fetch). */
    private readonly polite: PoliteOptions = {},
  ) {
    this.base = helperBaseUrl(siteUrl);
  }

  /** Probe the plugin. Returns null on any failure. */
  static async probe(siteUrl: string, apiKey: string): Promise<HelperInfo | null> {
    const client = new WPHelperClient(siteUrl, apiKey);
    try {
      return await client.info();
    } catch {
      return null;
    }
  }

  async info(): Promise<HelperInfo> {
    return this.get<HelperInfo>('/info');
  }

  async postTypes(): Promise<HelperPostType[]> {
    return this.get<HelperPostType[]>('/post-types');
  }

  async listItems(postType: string): Promise<HelperItem[]> {
    return this.paginate<HelperItem>(`/items/${encodeURIComponent(postType)}`);
  }

  async listTaxonomies(): Promise<WPTaxonomy[]> {
    return this.get<WPTaxonomy[]>('/taxonomies');
  }

  async listTerms(taxonomy: WPTaxonomy): Promise<WPTerm[]> {
    return this.paginate<WPTerm>(`/terms/${encodeURIComponent(taxonomy.slug)}`);
  }

  async menus(): Promise<HelperMenu[]> {
    return this.get<HelperMenu[]>('/menus');
  }

  /** Every public-facing URL the site emits (used by the inventory step). */
  async urls(): Promise<Array<{ url: string; type: string; id: number; date: string }>> {
    return this.get<Array<{ url: string; type: string; id: number; date: string }>>('/urls');
  }

  /**
   * Existing redirects from whichever redirect plugin the customer is using
   * (301 Redirects, Redirection, Safe Redirect Manager, SEOPress, Yoast
   * Premium). Returns an empty `redirects` array when none of them are
   * installed; callers should treat that as "nothing to import" rather than
   * an error.
   */
  async redirects(): Promise<HelperRedirectsResult> {
    return this.get<HelperRedirectsResult>('/redirects');
  }

  /** Escape hatch: read a single postmeta value. Useful for one-off lookups
   *  when the normalized item shape doesn't expose what you need. */
  async postmeta(postId: number, key: string): Promise<HelperPostmeta> {
    return this.get<HelperPostmeta>(`/postmeta/${postId}/${encodeURIComponent(key)}`);
  }

  /** Site-wide SEO from whichever plugin is active. `{ plugin: 'none', site: {} }`
   *  when no SEO plugin is detected. */
  async seo(): Promise<HelperSiteSEO> {
    return this.get<HelperSiteSEO>('/seo');
  }

  // ─── Internals ─────────────────────────────────────────────────────────

  /** One keyed request. Transport failures name the HTTPS requirement. */
  private async request(url: string, policy: OutboundPolicy): Promise<Response> {
    try {
      return await politeFetch(() => safeFetch(url, {
        headers: { 'X-Typeroll-Key': this.apiKey, Accept: 'application/json' },
      }, policy), this.polite);
    } catch (error) {
      const origin = new URL(this.base).origin;
      if (error instanceof OutboundRequestError && error.code === 'invalid_url' && /redirect/i.test(error.message)) {
        throw new HelperTransportError(`Typeroll Helper not used: ${origin} redirected to a non-HTTPS address. The helper key is sent only over HTTPS.`, { cause: error });
      }
      if (error instanceof OutboundRequestError) throw error;
      const reason = error instanceof Error ? error.message : String(error);
      throw new HelperTransportError(`Typeroll Helper not used: ${origin} could not be reached over HTTPS (${reason}). The helper key is sent only over HTTPS.`, { cause: error });
    }
  }

  private async get<T>(path: string): Promise<T> {
    const res = await this.request(`${this.base}${path}`, { ...HELPER_POLICY, timeoutMs: 30_000 });
    if (!res.ok) {
      throw new Error(`Helper ${path} → ${res.status} ${res.statusText}`);
    }
    return (await res.json()) as T;
  }

  private async paginate<T>(path: string): Promise<T[]> {
    const out: T[] = [];
    let page = 1;
    let bytes = 0;
    const pacer = RequestPacer.for(this.polite);
    while (true) {
      await pacer.wait();
      const res = await this.request(`${this.base}${path}?page=${page}&per_page=100`, HELPER_POLICY);
      if (!res.ok) {
        throw new Error(`Helper ${path} page ${page} → ${res.status}`);
      }
      const text = await res.text();
      bytes += text.length;
      if (bytes > WP_MAX_COLLECTION_BYTES) throw new Error(`WordPress collection exceeds ${WP_MAX_COLLECTION_BYTES} bytes; import it in smaller parts.`);
      const items = JSON.parse(text) as T[];
      if (!Array.isArray(items)) throw new Error(`Invalid WordPress page ${page}: expected an array.`);
      out.push(...items);
      const totalPages = Number(res.headers.get('X-WP-TotalPages') ?? '1');
      if (!Number.isSafeInteger(totalPages) || totalPages < 1) throw new Error(`Invalid WordPress pagination on page ${page}.`);
      if (totalPages > WP_MAX_PAGES) throw new Error(`WordPress declares ${totalPages} pages; the importer reads at most ${WP_MAX_PAGES} pages per collection.`);
      if (items.length === 0 && page < totalPages) throw new Error(`Incomplete WordPress export: page ${page} is empty before the declared last page ${totalPages}. Retry after the source is stable.`);
      if (page >= totalPages) break;
      page++;

    }
    return out;
  }
}
