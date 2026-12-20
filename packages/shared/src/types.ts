// Typeroll data model.
//
// HTML page mode is the only mode currently implemented end-to-end.
// Block mode types are defined here so the data shape is stable from day one,
// but the renderer and editor only handle HTML mode.

import type { HreflangAlternate } from './hreflang.js';

// ─── Auth & Tenancy ──────────────────────────────────────────────────────

export type Plan = 'free' | 'starter' | 'pro' | 'agency' | 'enterprise';
/**
 * Organization roles. `builder` works on structure, design, templates and the
 * collection across the organization's sites, without member, billing or
 * publishing-connection rights (collections.ts).
 */
export type MemberRole = 'owner' | 'admin' | 'builder' | 'editor';

/** Optional service-host access window; no billing or payment-provider data. */
export interface OrganizationServiceAccess {
  schema_version: 1;
  /** Host-managed account without a content editing deadline. */
  account_mode?: 'free';
  /** Host-reviewed app pilots. Site administrators cannot edit this grant. */
  app_site_ids?: string[];
  initial_period?: { starts_at: string; ends_at: string; read_until: string };
  override?: { state: 'active' | 'paused' | 'cancelled'; ends_at: string | null; read_until: string | null };
}

export interface Organization {
  id: string;
  name: string;
  slug: string;
  logo?: string;
  plan: Plan;
  service_access?: OrganizationServiceAccess;
  /**
   * Opt in to enforcing `Member.role`. OFF by default, and deliberately so:
   * roles have been written to member docs since orgs shipped (owner on
   * create, editor on invite-join) but never read, so every member has held
   * full authority. Enforcing globally on deploy would demote every invited
   * member at once — including orgs whose only 'owner' has since left, which
   * would lock the rest out of their own settings. Flipping this is an
   * explicit act per org. See lib/member-role.ts.
   */
  roles_enforced?: boolean;
  /** Legacy and unused. The AI provider key is OrganizationAiSettings, encrypted. */
  api_keys?: {
    dataforseo_login?: string;
    dataforseo_password?: string;
    google_service_account?: string;
    cloudflare_api_token?: string;
  };
  white_label?: {
    enabled: boolean;
    custom_domain?: string;
    logo?: string;
    primary_color?: string;
    support_email?: string;
  };
  created_at: string;
  /**
   * Created by Core because an external access provider named it at sign-in
   * (portal lib/access-provider/organizations.ts), with no members: its
   * people are the provider's. Never set on an Organization created otherwise.
   */
  created_by_access_provider?: boolean;
  /** With created_by_access_provider: the sign-in provider id (`OIDC_SIGNIN_PROVIDER_ID`) it came through. */
  access_provider_id?: string;
}

/**
 * Which of the Organization's own Sites may use its AI key. `all` includes
 * Sites created later; `selected` names Site ids (none by default).
 */
export interface AiSiteAccess {
  mode: 'all' | 'selected';
  site_ids: string[];
}

/**
 * The Organization's own AI provider key and its Site access. There is no
 * platform-level key: without a key here the built-in AI assistant is off on
 * every Site of the Organization, including Sites it shares with others. MCP
 * and the public API never depend on it. Stored per Organization at
 * `paths.organizationAiSettings`, not in versioned (branchable) site settings.
 */
export interface OrganizationAiSettings {
  provider: 'anthropic';
  /**
   * Sealed with the portal's secret encryption (INTEGRATIONS_SECRET_KEY) and
   * bound to this Organization. Never returned by any route or rendered.
   */
  encrypted_api_key: string | null;
  /** Last four characters: the only part of the key that is ever shown. */
  key_last4: string | null;
  /** User id, or `api-key:<prefix>` when an API key set it. */
  key_set_by: string | null;
  key_set_by_email: string | null;
  key_set_at: string | null;
  /** When Anthropic accepted the key. A key is stored only after it did. */
  key_verified_at: string | null;
  site_access: AiSiteAccess;
  updated_at: string;
  updated_by: string;
}

export interface Member {
  id: string;
  email: string;
  role: MemberRole;
  firebase_uid: string;
  display_name?: string;
  joined_at: string;
}

// `SiteStatus` was removed in 0.30.0. It was a lifecycle label
// ('planning' | 'migrating' | 'staging' | 'live' | 'paused') written once at
// site creation and never advanced — 'live', 'staging' and 'paused' were
// unreachable in practice — so it drifted from reality and misreported sites
// that were serving real traffic as 'planning'.
//
// Use `domain_status` for "is this site actually serving" (it's maintained by
// the domain lifecycle), or the site's deploy history for "has anything been
// published". Existing Firestore docs keep the stale field; nothing reads it.

/**
 * Every site has at least one "version" — `main` — that powers the production
 * deploy. Additional versions are branches: deep-copies of main's content
 * (pages, partials, settings, redirects, content types, chat) that customers use
 * for redesigns, seasonal campaigns, or trial migrations before promoting back
 * to main.
 *
 * Media, forms, and submissions live one level up (per-site, not per-version)
 * — images don't get re-uploaded for every branch.
 */
export type SiteVersionKind = 'main' | 'branch';
export const MAIN_VERSION_ID = 'main' as const;

export interface SiteVersion {
  id: string;                // 'main' for the canonical version, kebab-case for branches
  name: string;              // display name ("Main", "Spring 2026 redesign")
  kind: SiteVersionKind;     // 'main' is unique per site; everything else is 'branch'
  /**
   * The version this branch reads through when it doesn't have a local
   * override for a doc. Copy-on-write: a branch starts empty, every read
   * falls back to base_version_id (and recursively up the chain to main).
   * Only branches have this set; main resolves to itself.
   */
  base_version_id?: string;
  created_at: string;
  created_by?: string;
  /** Branches default to robots-blocked; main follows the page and site indexing policy. */
  robots_blocked?: boolean;
  /**
   * Where this version is currently deployed. Main typically derives from
   * site.domain so this is empty; branches need an explicit URL (e.g. a
   * per-branch Cloudflare Pages preview) before any "Live" link can be
   * shown for content on the branch.
   */
  deploy_url?: string;
  /** ISO timestamp of the last successful live deployment. Main staging
   *  uploads do not advance this. Legacy fallback for the content cutoff. */
  last_deployed_at?: string;
  /** Content cutoff captured before the last live build started. */
  last_deployed_content_at?: string;
  /**
   * The render version and the form Turnstile site key (null: none) of the
   * last successful live deployment. The submit endpoint uses them to know
   * what published forms carry: from render version 35 a per-page-view
   * ticket, and an owner's Turnstile widget once it was published.
   */
  last_deployed_render_version?: number | null;
  last_deployed_turnstile_site_key?: string | null;
  /** A completed upload whose public distribution has not yet been verified. */
  distributing_deploy_id?: string | null;
}
export type HostingAdapterName = 'cloudflare' | 'netlify' | 'vercel' | 'firebase' | 'custom';

/** A DNS record to add for a custom hostname: `validation` proves ownership, `traffic` routes visitors. */
export interface SiteDomainDnsRecord {
  phase: 'validation' | 'traffic';
  type: 'TXT' | 'CNAME' | 'A';
  name: string;
  content: string;
  status: 'required' | 'configured';
}

export interface Site {
  id: string;
  name: string;
  /**
   * How the site publishes. Missing means customer publishing (`customer_git`):
   * the organization's own GitHub and hosting accounts. `hosted` (only with a
   * bound hosting service) is set only by internal site creation. Read it with
   * `sitePublishingMode`.
   */
  publishing_mode?: 'customer_git' | 'hosted';
  /** Verified reuse of the original static Pages project of a site migrated earlier; server-managed receipt. */
  publishing_migration?: { account_id: string; project: string; website_host: string; previous_deployment_id: string; hosting_group_id: string; migrated_at: string };
  /** Omitted legacy values resolve to the organization's Default Hosting Group. */
  hosting_group_id?: string;
  /**
   * The access group of an external access provider that this Site belongs
   * to (portal lib/access-provider). Unset means the Organization's default
   * group. Written when a Site is created while a provider is in effect (or
   * in a group the creator chose) and when it is moved to another group
   * (portal lib/access-provider/site-groups.ts); Core's built-in access
   * ignores it.
   */
  access_group?: string;
  /** GitHub repository with the generated source, chosen at the first Git publication; older sites keep their hash name. */
  git_repository?: string;
  /** First publication serializes assignment; moving hosting then requires migration. */
  hosting_assignment_locked?: boolean;
  /**
   * The Pages project a hosting migration created for this site in another
   * hosting account (Pages project names are global, so it differs from the
   * generated name). Used only while `hosting_group_id` equals its group.
   */
  hosting_project?: { hosting_group_id: string; account_id: string; project: string; migration_id: string } | null;
  /** The open or last hosting migration of this site; server-managed. */
  hosting_migration?: { id: string; state: string; updated_at: string } | null;
  /** Preview links minted under another value are refused. Replaced when a
   *  share of the site is revoked or lowered, or an API key that reaches it
   *  is revoked, so those links end with the access. */
  preview_epoch?: string;
  /**
   * Anonymous, random short id (10 chars, [0-9a-z]) used as the PUBLIC media
   * R2-key prefix: `media/{media_id}/{filename}`. Deliberately NOT the org or
   * the site slug — media URLs are public, so a name-derived id would leak the
   * customer/agency, and keying by org would break when a site moves between
   * orgs. This id belongs to the SITE and travels with it. Generated at site
   * creation; lazily backfilled on first upload for sites created before this
   * field. See `lib/media-keys.ts`.
   */
  media_id?: string;
  /**
   * URL-stable identifier separate from `id`. Drives the fallback
   * subdomain (`{slug}.{SITES_BASE_DOMAIN}`) so external tooling can
   * reference a site by a human-readable name even when the underlying
   * doc id is opaque. When omitted, the site falls back to using `id`
   * for the same role (legacy behaviour). Lowercase kebab-case,
   * 3-48 chars, [a-z0-9-], uniqueness enforced per-org at write time.
   */
  slug?: string;
  /**
   * Customer's intended hostname (e.g. `www.autopilot.se`). Just the
   * intention — the live URL only points here when `domain_status` is
   * `'live'`. See domain_status below + docs/domain-lifecycle-plan.md.
   */
  domain?: string;
  /**
   * Lifecycle of the custom domain. Drives whether `publicUrlsFor`
   * surfaces the domain as the production URL.
   *
   *  - `pending`   — domain added, DNS not yet pointing at us (or cert
   *                  not yet issued by Cloudflare).
   *  - `verified`  — Cloudflare reports DNS is correct + cert is issued.
   *                  Ready to switch over, but the customer hasn't
   *                  explicitly activated yet.
   *  - `live`      — customer activated. `publicUrlsFor.production`
   *                  returns the domain URL.
   *  - `failed`    — Cloudflare returned an unrecoverable status
   *                  (blocked / error). `domain_failure_reason` carries
   *                  the human-readable hint.
   *
   * Legacy compatibility: when `domain` is set but `domain_status` is
   * undefined, resolvers treat it as `'live'` ONLY if `domain_verified_at`
   * is present — otherwise `'pending'`. A bare domain with no lifecycle
   * fields at all means the domain was written by a path that bypassed
   * requestDomain (it was never registered on Cloudflare Pages), and must
   * never be presented as live/verified.
   */
  domain_status?: 'pending' | 'verified' | 'live' | 'failed';
  /** ISO timestamp recorded when the domain was first added to the site. */
  domain_added_at?: string;
  /** ISO timestamp recorded when Cloudflare last reported the domain as
   *  active (status `verified` or `live`). */
  domain_verified_at?: string;
  /** CNAME target the customer must point DNS at — derived from the
   *  Cloudflare Pages project name. The settings UI renders this as
   *  the DNS instruction. */
  domain_dns_target?: string;
  /** Human-readable reason when `domain_status === 'failed'`. Surfaced
   *  in the UI; safe to display verbatim. */
  domain_failure_reason?: string;
  /**
   * The sister hostname registered alongside `domain` on the same
   * Cloudflare Pages project. When the customer adds `example.com`
   * (apex), this is automatically set to `www.example.com` and a 301
   * redirect alias → canonical is emitted into `_redirects` at deploy
   * time. When they add `www.example.com`, this becomes `example.com`.
   * When they add a non-pair subdomain like `app.example.com`, this
   * stays undefined (single-domain flow).
   *
   * The pair invariant matters: Cloudflare Pages routes by Host header
   * against the registered-domain list. A project that's only registered
   * for one variant returns 522 for the other. Registering both is
   * non-negotiable for any apex/www pair — see [`domain-pair.ts`](
   * packages/portal/src/lib/domain-pair.ts) for the classifier.
   */
  domain_alias?: string;
  /**
   * Status of the alias variant on Cloudflare. Mirrors `domain_status`
   * but for `domain_alias`. The site can't go `live` overall until both
   * the canonical and the alias report `verified` — pollDomainStatus
   * applies the worst-of-two rule.
   */
  domain_alias_status?: 'pending' | 'verified' | 'live' | 'failed';
  /** Per-alias failure reason (e.g. DNS not pointed at us yet for that
   *  variant). Shown next to the alias badge in the UI. */
  domain_alias_failure_reason?: string;
  /** DNS records the hosting service asks the customer to add for `domain`
   *  (for example an ownership TXT record and the traffic record), with
   *  whether each is still required. Empty when none are reported. */
  domain_requirements?: SiteDomainDnsRecord[];
  /** Explanations from the hosting service for `domain`; safe to display. */
  domain_notes?: string[];
  /** The same as `domain_requirements` and `domain_notes`, for `domain_alias`. */
  domain_alias_requirements?: SiteDomainDnsRecord[];
  domain_alias_notes?: string[];
  /**
   * Which variant is canonical when an apex/www pair is registered.
   * `apex` (default) means `example.com` is canonical and `www.*`
   * 301s to it; `www` means the reverse. Stored explicitly so
   * activateDomain knows which way to point the cross-host redirect
   * even if the user later flips the preference.
   */
  domain_canonical?: 'apex' | 'www';
  staging_url?: string;
  /**
   * Opt-in retention for completed form submissions, in days (30–3650).
   * Unset or null keeps them until someone deletes them. Stored on the Site,
   * not per version. See packages/portal/src/lib/form-submissions.ts.
   */
  form_submission_retention_days?: number | null;
  /**
   * Cloudflare Turnstile for this site's forms: the widget's public site key
   * and its secret, encrypted at rest. Stored on the Site, not per version.
   * See packages/portal/src/lib/forms/turnstile.ts.
   */
  form_turnstile?: { site_key: string; secret_encrypted: string; updated_at: string } | null;
  /**
   * The content filter of the form spam score (links, spam terms, a message
   * in another script…). 'standard' (default, also when unset) or 'off'.
   * Protocol checks (honeypot, Turnstile, the per-page-view ticket) always
   * apply. See packages/shared/src/form-spam.ts.
   */
  form_spam_filter?: 'standard' | 'off' | null;
  source_wp_url?: string | null;
  source_builder?: 'elementor' | 'breakdance' | 'gutenberg' | 'classic' | 'none';
  hosting_adapter: HostingAdapterName;
  /** Adapter-specific config. */
  hosting_config?: {
    /** The original Pages project of a site migrated earlier (see `publishing_migration`). */
    pages_project?: string;
    /** The platform address of a site served by the hosting service. */
    fallback_subdomain?: string;
  } & Record<string, unknown>;
  /**
   * Default content language of the site, expressed as a BCP-47 tag
   * (`en`, `sv`, `en-GB`, `de-CH`). Used by the renderer to emit
   * `<html lang>` and by alt-text generation to write in the right
   * language. Defaults to `en` when omitted. Per-page language overrides
   * via `Page.language` (e.g. a single English page on an otherwise
   * Swedish site).
   */
  language?: string;
  /**
   * "Allow AI to write block scripts": lets the in-portal chat assistant
   * author block JavaScript (`BlockType.script` and declared
   * `script_fields`) for this site. OFF by default, because the chat reads
   * page content in the same loop and is often driven by editors without a
   * review habit. When off, chat writes strip the code and return a warning.
   *
   * The flag does not gate API keys or MCP: those write block JS under the
   * key holder's own authority. Site admins set it in the portal
   * (Settings → Custom code), through `PATCH /api/v1/sites/{siteId}` or the
   * MCP `update_site` tool, with the same admin permission check on each.
   */
  ai_scripts_enabled?: boolean;
  r2_path_prefix?: string;
  cdn_url?: string;
  created_at: string;
  /**
   * Publish content changes automatically instead of waiting for someone to
   * press Deploy. OFF by default — an existing site must never start
   * deploying on its own because the platform gained the ability.
   *
   * Writes stamp `pending_deploy_at`; the publish sweep enqueues ONE build
   * per site whose marker is older than the debounce window, so an agent
   * writing 40 records produces one deploy rather than forty.
   */
  auto_deploy?: {
    enabled: boolean;
    /** How long to let edits accumulate before building. Default 15. */
    debounce_minutes?: number;
  };
  /**
   * When the FIRST unpublished content change landed. Set only if not
   * already set — it measures the age of the oldest pending edit, which is
   * what a debounce window is actually about. Cleared when a deploy is
   * enqueued; a write during the build re-sets it, so nothing is lost.
   */
  pending_deploy_at?: string | null;
  /** Distinguishes main edits arriving while a publication is dispatched. */
  pending_deploy_revision?: string;
  /**
   * What kind of site this is. Absent (or `null`) is an ordinary site, so no
   * existing site needs a migration. `demo` marks a site built quickly to show
   * a prospective customer: it is listed apart from the ordinary sites in the
   * portal (Dashboard › Demo sites) and filtered with `kind=demo` in
   * `GET /api/v1/sites`, and otherwise behaves like any other site: it can have
   * any number of pages and be published, archived and deleted the same way.
   *
   * Set only at creation (`kind: "demo"` in `POST /api/v1/sites`). Promoting
   * the demo (lib/site-promotion.ts) clears it to `null`, which makes it an
   * ordinary site; there is no way back. Read it with `siteKind` or
   * `isDemoSite` (site-kind.ts), never by comparing to a literal. A demo's
   * frozen publication carries `site.kind: "demo"` (an ordinary site's carries
   * no kind), so its build publishes links to pages it does not have yet as
   * planned links (planned-links.ts) and reports them as warnings instead of
   * failing. Every publication takes the kind from the site as it is then.
   */
  kind?: 'demo' | null;
  /**
   * Retirement state. A site that is finished with — a migration rehearsal,
   * an abandoned clone, a customer who left — stops being a live thing an
   * operator can edit or publish, WITHOUT its data being destroyed.
   *
   * Absence means active, so no existing site needs a migration and no read
   * path has to know about this field to keep working.
   *
   * Archiving is reversible. Permanent deletion is a separate, owner-only step
   * that requires this field to be set first (lib/site-deletion.ts): it removes
   * the site's documents and leaves resources in the customer's own accounts
   * (Git repository, hosting project, DNS) untouched and listed.
   */
  /**
   * Set while a confirmed transfer to another Organization executes
   * (site-transfer.ts). The site is frozen like an archived one: writes,
   * publishing and public form posts wait until it has finished.
   */
  transfer?: import('./site-transfer.js').SiteTransferMarker;
  /**
   * The Organizations and ids this site had before transfers, oldest first.
   * Identities derived from them (mail suppressions keyed by the old
   * organization and site) stay honoured.
   */
  transferred_from?: Array<{ org_id: string; site_id: string; transfer_id: string; at: string }>;
  lifecycle?: {
    status: 'archived';
    archived_at: string;
    /** Who archived it — a user id, or `api-key:<prefix>` when an API key or
     *  MCP connection did. The operator shows this before destroying anything. */
    archived_by: string;
    /** Free text shown in the portal, so a future reader knows why it was retired. */
    reason?: string;
    /**
     * Set when a confirmed permanent deletion has started and not finished.
     * `digest` is the inventory the owner confirmed: repeating the deletion
     * with it continues where an interrupted run stopped. Restoring is refused
     * while this is set.
     */
    deletion?: {
      status: 'in_progress';
      started_at: string;
      started_by: string;
      audit_id: string;
      digest: string;
    };
  };
}

// ─── Site Settings ───────────────────────────────────────────────────────

export interface SiteSettings {
  /**
   * The site's taxonomies (render version 37): categories and tags that the
   * choice fields of several content types link to. Written only by the
   * taxonomy endpoints and tools, never by a settings save.
   */
  taxonomies?: import('./taxonomy-terms.js').SiteTaxonomy[];
  /** Site-specific agent guidance; read live, never an authorization grant. */
  agent_instructions?: string;
  /** Public Extension settings follow the site version; secrets and grants remain site-wide. */
  extension_public_config?: Record<string, Record<string, unknown>>;
  /** Opt-in shared space before the footer. Explicit final-block spacing wins. */
  footer_spacing?: import('./footer-spacing.js').FooterSpacing;
  /** Minimum space outside the final block, including explicitly zero-padded endings. */
  footer_min_spacing?: import('./footer-spacing.js').FooterSpacing;
  design_scales?: import('./design-tokens.js').DesignScales;
  typography?: import('./design-tokens.js').TypographySettings;
  site_name: string;
  /** Exact widths for authored block styles and visibility; null restores defaults. */
  responsive_breakpoints?: import('./breakpoints.js').ResponsiveBreakpoints | null;
  tagline?: string;
  logo?: string;
  favicon?: string;
  /** 180×180 PNG used by iOS/Android home-screen bookmarks. Emitted as
   *  <link rel="apple-touch-icon"> when set. Brand kits usually ship one
   *  (e.g. an app icon export) — set it alongside favicon. */
  apple_touch_icon?: string;
  /** 192×192 app icon used by installable/mobile surfaces. */
  icon_192?: string;
  /** Canonical URL style. Defaults to `always` for existing sites. */
  trailing_slash?: 'always' | 'never' | 'ignore';
  /** Additional exact HTTPS iframe hostnames allowed for this site. */
  iframe_allowed_hosts?: string[];
  colors: {
    primary: string;
    secondary: string;
    accent: string;
    background: string;
    surface: string;
    surface_hover?: string;
    text: string;
    text_light: string;
    /**
     * Text colour on primary, secondary and accent (buttons, badges, tabs,
     * call-to-action sections, styles using the on_* tokens): an opaque hex
     * colour. Unset means automatic: near-black or white, whichever reads
     * better (by APCA from render version 8, by the WCAG 2 ratio before).
     * An explicit value applies on every render version. See `onColorValue`.
     */
    on_primary?: string;
    on_secondary?: string;
    on_accent?: string;
  };
  fonts: {
    heading: string;
    body: string;
    size_base: number;
    mono?: string;
    /**
     * Large headings and heroes (render version 15). Unset uses the heading
     * family. Styles and blocks choose the role, never a family.
     */
    display?: string;
    /** Eyebrows and quotes (render version 15). Unset uses the body family. */
    accent?: string;
    /**
     * Weights and italics to load for a role beyond those the site uses
     * (render version 15), for example one set by a script or a CSS
     * variable. From render version 17 weights written in CSS count as used.
     * See `collectFontUsage` and `planSiteFonts`.
     */
    load?: { [R in import('./font-plan.js').SiteFontRole]?: { weights?: number[]; italic?: number[] } };
    /** Adobe Fonts kits and Bunny Fonts or Fontshare stylesheets, loaded from their CDN. */
    services?: import('./font-plan.js').FontService[];
    /**
     * Text rendering on `<body>`. `auto` is the browser default; `antialiased`
     * draws thinner text on macOS, which can suit light text on a dark
     * background. Unset means `auto` from render version 6 and the earlier
     * reset's `antialiased` before it. See `fontSmoothingCss`.
     */
    smoothing?: 'auto' | 'antialiased';
    /**
     * How H1 to H4 break into lines. Unset or `balance`: lines of similar
     * length (the default from render version 14). `wrap`: each line filled
     * before the next, as on most websites. See `headingWrapCss`.
     */
    heading_wrap?: 'balance' | 'wrap';
    /**
     * Webfont delivery on published pages. Unset or `self_hosted` copies the
     * files to the site's origin at build time; `google` loads them from the
     * Google Fonts CDN. See `fontDelivery`.
     */
    delivery?: 'self_hosted' | 'google';
  };
  /**
   * The fonts a publication loads, computed when it is frozen
   * (`planSiteFonts`). Only in a frozen publication's settings; never stored
   * in a site's settings.
   */
  font_plan?: import('./font-plan.js').FontPlan;
  /**
   * Handing the site over to a client: checklist, structure lock and start
   * view (site-handover.ts). Written as a whole object; null removes it.
   */
  handover?: import('./site-handover.js').SiteHandover;
  contact?: {
    email?: string;
    phone?: string;
    /**
     * Postal address. Accepts two shapes:
     *
     *   1. Plain string  — legacy form, single rendered line. Continues to
     *      work for sites that use a freeform address. The renderer emits
     *      it as-is inside an <address> element with no structured data.
     *
     *   2. Structured object matching Schema.org PostalAddress. The renderer
     *      uses these to emit JSON-LD with full street_address / postal_code
     *      / locality so search engines pick it up cleanly. Field names
     *      match Schema.org's so the JSON-LD generation is a 1:1 mapping.
     */
    address?: string | PostalAddress;
  };
  social?: {
    facebook?: string;
    instagram?: string;
    linkedin?: string;
    x?: string;
    youtube?: string;
  };
  scripts_head?: string;
  scripts_body_end?: string;
  custom_css?: string;
  /**
   * Platform render version (see render-version.ts). Missing means 1, the
   * output when versions were introduced. New sites start at the latest
   * version; upgrading is an explicit, previewable change.
   */
  render_version?: number;
  /**
   * Named style library (site-styles.ts). Element roles (body, h1–h6, link)
   * style every matching element; other styles are chosen per block.
   */
  styles?: import('./site-styles.js').SiteStyle[];
  /**
   * Optional cookie-consent banner. When `enabled`, the renderer injects a
   * blocking modal that asks the visitor to accept/reject before any scripts
   * placed in `scripts_optional` run. `scripts_necessary` run unconditionally
   * (the legal "strictly necessary" tier — typically Consent Mode v2 defaults).
   *
   * The page DOM is rendered fully even when the modal is up — only a CSS
   * overlay sits on top — so crawlers see the underlying content (Googlebot
   * never accepts cookies). The visitor's choice is stored in a first-party
   * cookie (`tr_consent` = `all` | `necessary` | `rejected`, 12-month TTL).
   *
   * NEVER expose `scripts_*` or `text` through the AI chat tool surface — they
   * are scriptable / HTML-injected via set:html. Mirror the existing
   * `scripts_head` discipline.
   */
  cookie_consent?: CookieConsentSettings;
  /**
   * Language sections of a one-site multilingual setup (language-sections.ts).
   * Pages whose `Page.language` matches a section live under its `home_path`;
   * the section supplies that language's home link, 404 page, tagline,
   * fallback description and cookie-banner wording. The site's own `language`
   * needs no section: its pages use the top-level settings.
   */
  language_sections?: import('./language-sections.js').LanguageSection[];
  /** BCP 47 language tag for <html lang>, e.g. "sv", "en", "en-GB". Default "en". */
  language?: string;
  /** Optional Twitter/X handle used for twitter:site card meta (without the @). */
  twitter_handle?: string;
  default_seo_suffix?: string;
  /** Fallback meta description when a page hasn't set its own. */
  default_meta_description?: string;
  /**
   * Site-wide default `sizes` attribute for responsive-image `<picture>`
   * output, applied by the SEO transform when neither the individual `<img>`
   * nor the page (`Page.image_sizes_default`) specifies one. Precedence:
   * per-image `sizes` > page default > this site default > the built-in
   * generic fallback. Set this when most images on the site render at a
   * predictable width narrower than the generic "100vw / 800px" assumption.
   */
  image_sizes_default?: string;
  /** Fallback OpenGraph image URL (used by Page.og_image lookup). */
  default_og_image?: string;
  /** Organization schema info — emitted as JSON-LD on the site. */
  organization?: {
    name?: string;
    logo?: string;
    /** Profile URLs (LinkedIn, Twitter/X, Facebook, …) included as sameAs. */
    same_as?: string[];
  };
  robots_txt?: string;
  /**
   * AI crawler preference, written as Content Signals in robots.txt and the
   * `Content-Signal` response header. Absent means `allow_all` (nothing is
   * written). See ai-crawlers.ts.
   */
  ai_crawler_policy?: 'allow_all' | 'no_training' | 'block_all';
  /** Site header while scrolling: static (default), sticky, or hidden on scroll down and shown compact on scroll up. */
  header_behavior?: 'static' | 'sticky' | 'reveal_on_scroll_up';
  /** How page and card dates read (render version 14): medium (default), long, numeric, iso or a YYYY/MMM/D pattern. */
  date_format?: string;
  /** IANA time zone for opening hours and other time-of-day content, e.g. Europe/Stockholm (the default). */
  time_zone?: string;
  /** Motion for every visitor (render version 14): full (default) or reduced, which turns off entrance animations, autoplay, background video and moving rows. */
  motion?: 'full' | 'reduced';
  /** The shared narrow, normal and wide content widths in px (render version 14). */
  content_widths?: import('./site-display-settings.js').ContentWidths;
  /**
   * Emit `noindex` on every HTML document without conflating the
   * indexing directive with robots.txt crawl policy. Useful for staging sites
   * that intentionally use their main version but must never enter search.
   */
  sitewide_noindex?: boolean;
  sitewide_nofollow?: boolean;
  /** Same-origin paths served by another deployment; each exact path has one owner. */
  external_routes?: Array<{ path: string; owner: string }>;
  /** Editorial review constraints. Rechecked against the complete publication, never used to rewrite content. */
  seo_review?: { forbidden_markers?: string[]; claims?: Array<{ phrase: string; guidance: string }>; notes?: string[] };
}

/**
 * Schema.org PostalAddress shape. Used by SiteSettings.contact.address when
 * the customer wants structured data instead of a freeform string.
 * Field names are snake_case mirrors of the Schema.org PostalAddress
 * properties (streetAddress → street_address, etc.) so the renderer's
 * JSON-LD generation is a direct 1:1 mapping with camelCase fixups.
 */
export interface PostalAddress {
  /** Multi-line street part: "Main Street 12", "Storgatan 5, vån 3". */
  street_address?: string;
  /** ZIP / postal code: "10001", "11432". */
  postal_code?: string;
  /** City / town: "New York", "Stockholm". */
  address_locality?: string;
  /** Province / state / region: "NY", "Stockholms län". */
  address_region?: string;
  /** ISO 3166-1 alpha-2 country code: "SE", "US", "DE". */
  address_country?: string;
}

/**
 * Cookie-consent banner config. See SiteSettings.cookie_consent for the full
 * docs. Three buttons in the modal map to three cookie values:
 *
 *   "Godkänn alla"        → tr_consent=all       → scripts_optional run
 *   "Endast nödvändiga"   → tr_consent=necessary → no optional scripts
 *   "Neka"                → tr_consent=rejected  → no optional scripts
 *
 * "Endast nödvändiga" and "Neka" are functionally identical from the
 * platform's perspective (we don't run optional scripts in either case),
 * but we record the distinct value so analytics can tell consent-blocked
 * visitors from rejection-blocked ones if needed.
 */
export interface CookieConsentSettings {
  enabled: boolean;
  /**
   * HTML body of the modal — describes what the site uses cookies for and
   * usually includes an anchor to the privacy policy. Sanitised at render
   * time like any other customer HTML. Plain text is fine; the editor
   * provides a textarea so site owners can paste `<a href>` links.
   */
  text?: string;
  /**
   * Optional convenience: an explicit privacy-policy URL the editor uses
   * to render a "Read more" link below the body text. Site owners can
   * instead include the link in `text` and leave this blank.
   */
  privacy_policy_url?: string;
  /**
   * Scripts injected as-is into <head> on every page load, regardless of
   * the visitor's choice. Use for things that work without consent: a
   * server-side analytics pixel, a Consent Mode v2 default-denied block
   * that GTM consumes, security/anti-fraud scripts. Same security model
   * as `scripts_head` — set:html injected, never exposed to the AI tool
   * surface.
   */
  scripts_necessary?: string;
  /**
   * Scripts run ONLY after the visitor clicks "Godkänn alla". Rendered
   * into the page as `<script type="text/plain" data-tr-consent="optional">`
   * so the browser ignores them on first paint; the gate script swaps
   * `type` to `text/javascript` and re-injects the elements once consent
   * is granted (either on the current page or on subsequent loads when
   * the cookie is already set to `all`).
   */
  scripts_optional?: string;
  /**
   * Opt-in fallback for sites whose optional scripts misbehave when
   * injected mid-page (legacy GTM containers, some chat widgets). When
   * true, the modal triggers `location.reload()` after setting the cookie
   * instead of doing in-place script activation. The reload happens once
   * per consent choice — subsequent page loads see the cookie and skip
   * the modal entirely.
   */
  reload_after_consent?: boolean;
  /**
   * How visitors reopen the banner after choosing. `footer` (the default from
   * render version 19) adds a "Cookie settings" link at the end of the site
   * footer, unless the footer already links to `#cookie-settings`. `floating`
   * (the default before render version 19) renders the "Cookies" button fixed
   * bottom-left. `none` leaves both out; the site then links to
   * `#cookie-settings` (or an element with `data-tr-open-consent`) from its
   * footer, so withdrawing consent stays as easy as giving it.
   */
  manage_button?: CookieConsentManageButton;
  /**
   * Plain-text replacements for the banner's built-in wording. Omitted or
   * blank labels use the page language's default (Swedish, German or
   * English).
   */
  labels?: CookieConsentLabels;
}

export type CookieConsentManageButton = 'footer' | 'floating' | 'none';

export interface CookieConsentLabels {
  title?: string;
  reject?: string;
  necessary?: string;
  accept_all?: string;
  privacy_link?: string;
  /** Accessible name of the floating button that reopens the banner. */
  manage?: string;
  /** Visible text of that button; "Cookies" by default. */
  manage_button?: string;
  /** Text of the platform's footer link that reopens the banner; "Cookie settings" by default. */
  footer_link?: string;
}

// ─── Global blocks (header / footer / free) ──────────────────────────────

export type ContentMode = 'blocks' | 'html';
/**
 * 'header' and 'footer' are auto-injected by the renderer (one published doc of
 * each kind is included on every page). 'free' blocks are inserted explicitly
 * via <x-include name="{id}" /> in a page's HTML body.
 */
export type PartialKind = 'header' | 'footer' | 'free';
export type PartialStatus = 'draft' | 'published';

export interface Partial {
  id: string;
  name: string;
  kind: PartialKind;
  content_mode: ContentMode;
  blocks?: Block[];
  html_content?: string;
  status: PartialStatus;
  /** Set on every save by the partial PUT handler — drives "pending deploy" UI. */
  date_updated?: string;
}

/** @deprecated Use PartialKind. Kept temporarily for any external consumer. */
export type PartialType = PartialKind;

// ─── Pages ───────────────────────────────────────────────────────────────

export type PageStatus = 'draft' | 'review' | 'unlisted' | 'published';

/** The large content of a Page. A list that only names or addresses pages leaves it out. */
export const PAGE_BODY_FIELDS = ['blocks', 'html_content', 'custom_css'] as const;
export type PageBodyField = typeof PAGE_BODY_FIELDS[number];
/** A Page read with or without its body. Code that takes this works on page lists too. */
export type PageRecord = Omit<Page, PageBodyField>;
/** A Page read without its body. Not assignable to Page, so code that needs the content cannot mistake it for an empty page. */
export type PageSummary = PageRecord & { [Field in PageBodyField]?: { readonly body_not_read: never } };

export interface Page {
  id: string;
  /** One content model: the type defines fields, routing and the default template. */
  content_type?: string;
  fields?: Record<string, unknown>;
  /** Internal editorial provenance. Excluded from rendered context and exports. */
  _provenance?: Record<string, { source: 'portal' | 'api' | 'owner' | 'agent' | 'app' | 'import'; actor: string; updated_at: string; source_url?: string; import_run_id?: string; override_reason?: string }>;
  title: string;
  /**
   * Single URL path segment used to derive the live URL when `path` is
   * not set. Empty string `""` (or "home"/"index") is the homepage.
   * Must NOT contain slashes — for nested URLs set `path` explicitly.
   * The two-field model means slug is always a leaf id, never a route.
   */
  slug: string;
  /**
   * Explicit live URL when set, e.g. "/erbjudanden/sommar-2026".
   * Must start with "/", lowercase, segments separated by "/", no `..`,
   * no double-slash. When omitted, the URL falls back to "/" + slug (or
   * "/" for the homepage). Allowing a separate `path` is the primitive
   * for nested page URLs without abusing `slug` semantics — see
   * docs/page-path-plan.md (C6 follow-up from the autopilot.se field
   * report).
   */
  path?: string;
  parent?: string | null;
  sort_order?: number | null;
  template?: string;
  /**
   * Set false for a record that only appears in lists: it has no address and
   * no page of its own, as if its content type had no URL pattern. Default:
   * the record has its own page. Ordinary pages always have one.
   */
  own_page?: boolean;

  content_mode: ContentMode;
  blocks?: Block[];
  html_content?: string;

  breadcrumb_label?: string | null;
  /**
   * Plain-text summary shown by `template/page_excerpt` and listing cards
   * (`{{page.excerpt}}`). Every Page has it; when the content type defines its
   * own `excerpt` field, that field is the excerpt and writes to this name are
   * stored there instead (see pageExcerpt).
   */
  excerpt?: string | null;
  seo_title?: string;
  /** Deliberately omit the shared footer gap; retain the block's own padding. */
  footer_spacing?: 'auto' | 'none';
  /** Set false to use the page SEO title verbatim, without the site suffix. */
  append_seo_suffix?: boolean;
  seo_description?: string;
  /** Optional sharing overrides for OpenGraph and Twitter; SEO metadata is the fallback. */
  og_title?: string;
  og_description?: string;
  og_image?: string;
  /**
   * Alt text for the OG/Twitter image. Uses the public mapped image's alt
   * when selected; explicit images retain the first HTML `<img alt>` fallback. Surfaced as `og:image:alt` + `twitter:image:alt`
   * meta tags — important for accessibility readouts and a small SEO signal.
   */
  seo_image_alt?: string;
  canonical_url?: string;
  noindex?: boolean;
  /** Suppress following independently of search indexing. Default: false. */
  nofollow?: boolean;
  /**
   * `<link rel="alternate" hreflang>` targets for this page's equivalents
   * on sister sites. The shape a multi-domain, multi-language family needs:
   * each site is its own Typeroll site (one Site = one domain), so the
   * cross-links can't be derived — they're declared per page.
   *
   * The renderer adds the self-reference automatically (Google requires
   * every page in a cluster to list itself), so only list the OTHER
   * language variants here. Use `x-default` for the language selector or
   * the fallback locale.
   *
   * Entries with an invalid tag or a non-http(s) href are dropped at
   * render time rather than emitted — a malformed hreflang is worse than
   * a missing one. See `hreflang.ts`.
   */
  alternates?: HreflangAlternate[];
  /**
   * Optional override for the sitemap's `<lastmod>` value. Set to an
   * empty string `""` to suppress lastmod entirely for this page (use
   * when minor edits shouldn't bump the freshness signal). Any other
   * ISO-8601 string is used verbatim. When undefined, the sitemap falls
   * back to date_updated || date_published.
   */
  lastmod_override?: string;
  json_ld?: string;
  /** Editorial classification driving Open Graph + JSON-LD shape. Default 'page'.
   *  Use 'article' for blog posts, news, anything date-stamped. */
  kind?: 'page' | 'article';
  /**
   * Free-form Schema.org type for auto-generated JSON-LD on this page.
   * Examples: "Service", "Product", "Event", "FAQPage", "Course". The
   * renderer maps a small set of known types to a built-in shape (see
   * page-schema.ts); anything else is emitted as a minimal envelope
   * the user can extend via `json_ld`. Distinct from `kind` (which
   * controls Open Graph + the Article auto-schema).
   */
  schema_type?: string;
  /**
   * Service-specific fields used when `schema_type === 'Service'`.
   * Emitted as a nested `Offer` inside the Service JSON-LD so price /
   * availability are crawler-readable.
   */
  service?: {
    price?: number | string;
    /** ISO 4217 currency code (SEK, EUR, USD). */
    price_currency?: string;
    /** Free-text duration ("2 weeks", "PT45M") shown in the offer. */
    duration?: string;
    /** Short tagline emitted as the Service description. */
    description?: string;
    /** Optional URL to the page that fulfils the offer. */
    url?: string;
  };
  /** Free-text author name, only used when kind === 'article'. */
  author?: string;

  /**
   * Default `sizes` attribute for this page's responsive-image `<picture>`
   * output, applied by the SEO transform when an individual `<img>` doesn't
   * carry its own `sizes`. Overrides the site-wide
   * `SiteSettings.image_sizes_default`; a per-image `sizes` attribute still
   * wins over both. Use when a page's images render much narrower than the
   * generic default assumes (e.g. a container-constrained 360px hero) so the
   * browser stops over-fetching the larger variant. Example value:
   * "(max-width: 640px) 360px, 560px".
   */
  image_sizes_default?: string;

  old_wp_url?: string;
  status: PageStatus;
  ai_generated?: boolean;
  date_published?: string;
  date_updated?: string;
  /**
   * Scheduled publishing. When the publish sweep runs at/after this ISO
   * time it flips status → published (stamping date_published if unset),
   * clears the field, and enqueues one deploy for the site. Publish-state
   * like `status`: applies immediately, never part of a working copy.
   */
  publish_at?: string | null;
  /** Scheduled unpublish: sweep flips status → draft at/after this time. */
  unpublish_at?: string | null;
  /**
   * Override the site's default language for this single page. BCP-47
   * tag (`en`, `sv`, `de-CH`). Useful when one page is a translation
   * but the rest of the site is in another language. Defaults to
   * `Site.language` when unset.
   */
  language?: string;
  /**
   * Per-page custom CSS, injected into <head> as a `<style>` block AFTER the
   * site-level `SiteSettings.custom_css` (so a page can override site styling).
   * This is the right home for page-specific styling — page metadata, NOT a
   * content block. It exists so authors/agents stop stuffing a `<style>` into a
   * `core/html` content block (opaque, un-editable in the visual editor).
   * Injected raw via `set:html`, exactly like site `custom_css`; it's a
   * stylesheet, not a script vector. Same credential model as the other
   * scriptable surfaces: writable via API-key (REST/MCP) but NOT exposed to
   * the cookie-auth chat tool surface.
   */
  custom_css?: string;
}

/**
 * What was edited. Used to surface the right kind of restore action in the UI
 * (page editor vs partial editor).
 */
export type RevisionKind = 'page' | 'partial' | 'menu' | 'site_fields';

/**
 * A pre-edit snapshot. The full doc body lives under `doc` so restoring is a
 * straight overwrite — no diff replay needed. Revisions are per-version
 * (stored under the active branch); they don't follow the chain.
 */
export interface Revision<T = Record<string, unknown>> {
  id: string;
  kind: RevisionKind;
  created_at: string;
  created_by: string;
  note?: string;
  doc: T;
}

// ─── Working copies ──────────────────────────────────────────────────────

/** Which editor surface a working copy belongs to. */
export type WorkingCopyKind = 'page' | 'partial';

/**
 * Server-side scratch state for in-editor edits that haven't been
 * deliberately saved yet. The editors autosave here (crash-safe), and the
 * explicit "Save" action in the Publish menu promotes the fields onto the
 * canonical doc through the normal PUT path (revision snapshot, SEO
 * transform, redirect hygiene) and deletes the copy.
 *
 * Working copies are per-version but do NOT follow the COW chain — they're
 * editor state, not content. Deploys, shared preview links, the chat AI,
 * MCP and the v1 REST API never read them; only the cookie-auth editor
 * preview overlays them.
 */
export interface WorkingCopy {
  /** Constructed key: `page--{id}`, `partial--{id}`. */
  id: string;
  kind: WorkingCopyKind;
  /** The doc id this copy shadows (pageId / partialId). */
  target_id: string;
  /** Shallow field overrides, whitelisted per kind at the API boundary. */
  fields: Record<string, unknown>;
  updated_at: string;
  updated_by?: string;
  /** Private optimistic-concurrency snapshot for structured answers. */
  answer_base?: { fields: Record<string, unknown>; provenance: Page['_provenance'] };
  answer_sources?: Record<string, { source_url?: string; import_run_id?: string }>;
}

export interface Redirect {
  id: string;
  from_path: string;
  to_path: string;
  status_code: 301 | 302;
  auto_generated?: boolean;
  verified?: boolean;
  last_checked?: string;
}

export interface Media {
  id: string;
  /** Site-wide library replacement, resolved in previews and future publications. */
  replacement_media_id?: string | null;
  filename: string;
  cdn_url: string;
  /** Cloudflare R2 object key — needed to delete the underlying object. */
  r2_key?: string;
  storage?: {
    provider: 'organization_r2' | 'draft_r2'; account_id: string; bucket: string; key: string;
    generation: string; state: 'uploading' | 'ready'; grant_expires_at: string;
  };
  sha256?: string;
  /** Internal preparation queue marker; automatic uploads select only pending records. */
  preparation_pending?: boolean;
  /** `unreadable`: the stored file did not decode; background preparation skips these bytes. */
  preparation?: { state: 'ready' | 'unreadable'; source_sha256: string; recipe: string };
  /** Width of the prepared original (from its preparation receipt), for images stored without `width`. */
  prepared_width?: number;
  /** Source-bound, verified preparation metadata; originals remain unchanged. */
  prepared_image?: {
    format: 1; recipe: 'v3'; source_sha256: string; recipe_sha256: string; mime_type: string;
    width: number; height: number; source_width: number; source_height: number; pages: number; animated: boolean; source_format: string;
    variants: Array<{ slot: string; width: number; format: 'webp' | 'avif'; sha256: string; size_bytes: number }>;
  };
  public_path?: string;
  /** Immutable public name allocation; the hash stays internal to verification. */
  public_path_allocation?: { base_path: string; path: string; sha256: string };
  /** Earlier assigned names, retained for copy ownership and immutable URL protection. */
  public_path_history?: Array<{ path: string; sha256: string }>;
  /** Uploads namespace declared by the managed WordPress migration. */
  wordpress_upload_prefix?: string;
  /**
   * Every address this file has had: original source URLs, earlier storage and
   * published addresses and their image variants. Grows only. Publication
   * rewrites any of them found in content to the file's current address.
   */
  source_aliases?: string[];
  /** Absolute URL the latest successful main publication serves the file at; null when it published no reference to it. */
  published_url?: string | null;
  /** Explicit PDF publication; independent of the latest website publication. */
  file_publication?: { state: 'pending' | 'public'; url: string; key: string; sha256: string; verified_at: string | null };
  /** Internal exclusion between standalone publication and file removal. */
  file_operation?: { lease: string; until: number } | null;
  /** Path of `published_url` on its host (the website host, or the media host when media is served from one). */
  published_path?: string | null;
  migration_source?: { provider: 'draft_r2' | 'legacy_r2'; account_id: string; bucket: string; key: string };
  alt_text?: string;
  title?: string;
  caption?: string;
  /**
   * Demo content from a template package: listed for replacement before a
   * publication uses it. Cleared when the file is replaced or the editor
   * keeps it.
   */
  demo?: boolean;
  width?: number;
  height?: number;
  size_bytes?: number;
  mime_type?: string;
  uploaded_by?: string;
  created_at: string;
  /**
   * Pre-rendered srcset variants generated by the image pipeline. One entry
   * per (width, format) combo we produced at upload-time. Used to emit
   * `<img srcset>` markup without runtime image transformation. Absent when
   * the variant pipeline hasn't been run (legacy media, or non-image
   * files like PDFs).
   */
  variants?: MediaVariant[];
  /**
   * Prepared copies of the site logo 80, 160 and 240 px wide (WebP and AVIF),
   * only those narrower than the image. A site logo image lists them in its
   * srcset from render version 37. Absent for every other file.
   */
  logo_variants?: Array<MediaVariant & { sha256: string }>;
}

export interface MediaVariant {
  width: number;
  format: 'jpeg' | 'webp' | 'avif';
  cdn_url: string;
  size_bytes: number;
}

// ─── Migration URL inventory ─────────────────────────────────────────────

/**
 * One entry in the migration's URL inventory — every old-site URL we
 * discovered (from sitemap, REST, internal links, helper plugin, GSC). The
 * *status* (migrated / redirected / unhandled / excluded) is computed at
 * read time from the current page list + redirect rules + the excluded
 * flag below, so the inventory docs stay simple and never go stale.
 */
export interface MigrationUrl {
  id: string;
  path: string;         // relative path on the old site, e.g. /old-services
  full_url: string;     // original absolute URL
  /** Every source spelling merged into this normalized inventory key. */
  observed_paths?: string[];
  sources: string[];    // sitemap | rest-page | rest-post | rest-{type} | internal-link | helper | gsc
  excluded?: boolean;   // user explicitly marked as "do not migrate / will 404"
  notes?: string;
  gsc_clicks?: number;
  gsc_impressions?: number;
  found_at: string;
}

// ─── Blocks ──────────────────────────────────────────────────────────────

import type { Breakpoint } from './breakpoints.js';
import type { RouteKind } from './page-identity.js';

export interface ResponsiveOverride {
  hidden?: boolean;
  data_overrides?: Record<string, unknown>;
  class_overrides?: string;
}

export interface Block {
  id: string;
  type: string;
  data: Record<string, unknown>;

  /**
   * Optional editorial label shown in the block editor's structure tree,
   * overriding the derived content/type label. Editorial only — the renderer
   * ignores it. Set via double-click-to-rename in the tree.
   */
  name?: string;

  children?: Block[];
  slots?: Block[][];

  /**
   * Per-breakpoint data overrides. Mobile-first inheritance: the value at
   * `mobile` is the baseline; each larger breakpoint overrides upward.
   * Legacy docs may carry only `{ mobile?, tablet? }`; the resolver
   * (`resolveResponsive` in `breakpoints.ts`) handles both shapes
   * transparently.
   */
  responsive?: { [K in Breakpoint]?: ResponsiveOverride };

  /**
   * Universal visibility control — hide this block at the listed
   * breakpoints. The renderer emits `data-hidden-{bp}` attributes; a
   * single global stylesheet rule (`packages/shared/src/blocks-runtime.css`)
   * does the rest. Doesn't require BlockType opt-in.
   */
  hidden_on?: Breakpoint[];

  /**
   * Per-route settings, keyed by the page's route kind (`routeKind` in
   * page-identity.ts, the value of `<body data-route>`). On a route of that
   * kind the override's `data_overrides` are merged over `data` (shallow)
   * before the block renders, so a shared header can be primary on the home
   * page and secondary elsewhere without site CSS. Checked like `data` on
   * write (route-overrides.ts); without a route in the render context the
   * block renders its own data.
   */
  route_overrides?: { [K in RouteKind]?: RouteOverride };

  style_overrides?: StyleOverrides;
}

/** One route's settings for a block (Block.route_overrides). */
export interface RouteOverride {
  /** Field values merged over the block's `data` on this route. */
  data_overrides?: Record<string, unknown>;
}

/**
 * Every key the renderer reads from `style_overrides`, in one place.
 *
 * Declared as a value rather than only a type because the write path has to
 * check against it at runtime: a key outside this set is stored, returned and
 * built without complaint, and never reaches the markup. `custom_class`
 * written as `class` cost someone a deploy and an afternoon before a rendered
 * colour gave it away.
 */
export const STYLE_OVERRIDE_KEYS = ['spacing_before', 'spacing_after', 'custom_css', 'custom_class', 'html_id'] as const;
export type StyleOverrideKey = (typeof STYLE_OVERRIDE_KEYS)[number];
// Written out rather than `Partial<Record<…>>`: this module declares its own
// `Partial` (a CMS header/footer fragment), which shadows the global utility.
export interface StyleOverrides {
  spacing_before?: string;
  spacing_after?: string;
  custom_css?: string;
  custom_class?: string;
  html_id?: string;
}
/** Fails to compile if the list and the shape ever name different keys. */
type StyleOverrideKeysAgree = StyleOverrideKey extends keyof StyleOverrides
  ? (keyof StyleOverrides extends StyleOverrideKey ? true : never)
  : never;
const styleOverrideKeysAgree: StyleOverrideKeysAgree = true;
void styleOverrideKeysAgree;

export type FieldType =
  | 'text'
  | 'textarea'
  | 'richtext'
  | 'image'
  | 'file'
  | 'color'
  | 'select'
  | 'multiselect'
  | 'boolean'
  | 'number'
  | 'url'
  | 'email'
  | 'date'
  | 'datetime'
  | 'list'
  | 'list_simple'
  // Added in the Tier 1 block library:
  | 'icon'             // icon-name picker against a curated set
  | 'array'            // repeating group; uses FieldDefinition.fields[]
  | 'object'           // nested grouping; uses FieldDefinition.fields[]
  | 'block_type_ref'   // pick a BlockType.id (for repeater item_block)
  | 'content_type_ref'
  | 'page_ref'
  | 'page_ref_list'
  // Added by Forms 2.0 (form/* field blocks):
  | 'style'           // a named style from SiteSettings.styles (see style_target)
  | 'part_styles'     // { <part name>: <style id> } for BlockType.parts, see block-parts.ts
  | 'global_block'    // id of a free partial (global block), see reusable-blocks.ts
  | 'link'            // { page_id?, url?, new_tab? }; resolves to href/target/rel, see block-fields.ts
  | 'choices';         // array of {value,label}; renderer derives
                       // {name}_options_html per FieldDefinition.choices_markup

export interface FieldDefinition {
  /** Optional inspector grouping; values and API write semantics are unchanged. */
  editor_group?: 'content' | 'appearance' | 'advanced';
  /** For `type: 'style'`: which kind of style the field lists. */
  style_target?: import('./site-styles.js').StyleTarget;
  /**
   * For `type: 'style'` fields named `<part>_style_id`: the standard role used
   * when no style is chosen (render version 2). The renderer derives
   * `<part>_class` (`s-<id>` or `tr-role-<role>`) for the template.
   */
  style_default_role?: import('./site-styles.js').StyleClassRole;
  /**
   * First render version that renders this field. Editors hide it for sites
   * on an older version, where it would have no visible effect.
   */
  min_render_version?: number;
  /**
   * A url or file field that holds media: the editor offers the media library,
   * showing only that kind (`any` shows every kind with a filter).
   */
  media?: 'image' | 'video' | 'audio' | 'any';
  /**
   * A built-in label (`uiLabel` key). From render version 14 a value left at
   * the English default renders in the page language.
   */
  ui_text?: import('./ui-text.js').UiLabelKey;
  name: string;
  type: FieldType;
  label: string;
  required?: boolean;
  default?: unknown;
  placeholder?: string;
  options?: string[];
  /**
   * A text field holding an app contract variant: the editor offers the
   * variants the installed app lists for the edited block's component.
   */
  extension_variants?: boolean;
  /**
   * A text field holding the id of one of the site's records: the editor
   * offers that list by name (`forms`: the site's forms) and flags a stored
   * id that matches none. The stored value is the id, as typed by hand.
   */
  options_source?: 'forms';
  /** Human-readable labels for `options`, matched by index. Stored values
   * remain the corresponding option so labels can be localized safely. */
  option_labels?: string[];
  /**
   * Content type `select` and `multiselect` fields (render version 37): the
   * id of the site taxonomy (`SiteSettings.taxonomies`) whose terms the
   * field's values are. `options` and `option_labels` then mirror the terms.
   * Linked and unlinked with the taxonomy endpoints and tools
   * (taxonomy-terms.ts), which keep the mirror current.
   */
  taxonomy?: string;
  fields?: FieldDefinition[];
  /** Help text shown under the field in the editor. */
  help?: string;
  /** For `type: 'array'`: the sub-field whose value titles a collapsed item in the editor. */
  item_label?: string;
  /** For `type: 'array'`: fewest and most items an editor may keep. */
  min_items?: number;
  max_items?: number;
  /** Stable child field identifying array/list items for answer provenance. */
  item_key?: string;
  responsive?: boolean;
  /**
   * First render version that renders per-breakpoint values of a field that
   * became `responsive` later. Before it a breakpoint object renders as if
   * unset, as it did when the field took one value.
   */
  responsive_from?: number;
  /**
   * A default that changed at a render version, for a field without a
   * stored `default`: `before` applies to sites below `render_version`,
   * `from` to sites at or above it. Nothing is filled into the block, so a
   * site that upgrades gets the new default unless it chose a value. The
   * renderer and the editor read it through `fieldDefaultAt`.
   */
  versioned_default?: { render_version: number; before: unknown; from: unknown };
  /** Bounded numeric presentation variable emitted by the block renderer. */
  css_unit?: 'px' | 'em' | 'number';
  /** Named site scale; numeric values remain explicit overrides. */
  design_token?: import('./design-tokens.js').TokenScale;
  /** A ready-made editor and formats for a known structure (site fields). */
  presentation?: 'opening_hours';
  /**
   * Site fields: also publish the value as a live file when it is saved, so
   * the live site shows the newest value without a publication. Top-level
   * site fields only.
   */
  live?: boolean;
  min?: number;
  max?: number;
  /** For type 'choices': which control markup the renderer derives. */
  choices_markup?: 'select' | 'radio' | 'checkbox';
  /**
   * Target content type for `page_ref` / `page_ref_list` — the machine name,
   * as in `content_type_ref`. The stored value is the referenced Page ID (or
   * an array of ids); the renderer resolves it against the Page source,
   * which already pre-loads every published item, so a ref costs a map lookup
   * rather than a fetch.
   *
   * A ref to a deleted item resolves to nothing and the renderer skips it.
   * There is deliberately NO referential integrity enforcement: a directory
   * ingests messy data, and a hard constraint would block writes an agent
   * legitimately wants to make.
   */
  ref_content_type?: string;
  /**
   * Which surfaces may write this field (Page fields).
   * Omitted → `['portal', 'agent']`, exactly today's behaviour.
   *
   * - `portal` — org members in the Typeroll UI
   * - `owner`  — the listed entity itself, via a one-time edit link
   * - `agent`  — bearer API key (v1 REST / MCP) and the chat AI
   * - `app`    — the app's own server logic only; no external surface
   * - `import` — bulk seeding (registry dumps, migrations); ranks lowest, so
   *              re-running a seed can never undo later enrichment
   *
   * Owner-writability is opt-in per field ON PURPOSE: adding a
   * public-facing edit surface must never retroactively expose fields on a
   * content type that predates it. See lib/field-authority.ts.
   */
  writable_by?: Array<'portal' | 'owner' | 'agent' | 'app' | 'import'>;
  /**
   * False for fields the published site never renders — an agent's working
   * state that a portal operator still wants to see (last outreach date, a
   * confidence score). Excluded from build snapshots and the render context,
   * so it costs no build time and can't be bound in a template.
   *
   * The boundary rule this serves: Typeroll holds what the published site
   * renders, plus join keys. Everything that only informs an agent's
   * decisions belongs in the agent's own store — `rendered: false` is the
   * deliberate exception, not the default place to put such data.
   */
  rendered?: boolean;
  /**
   * Token→CSS map for responsive fields whose option values are NOT directly
   * usable as a CSS value (e.g. `icon-left` → `flex-direction: row`). Without
   * it the renderer can only override the raw `--{field}` custom property per
   * breakpoint — which a block CSS that maps the token via a
   * `[style*="--field:token"]` selector can't react to (the inline style
   * string never changes per breakpoint). With `responsive_css` the renderer
   * emits the MAPPED declarations into the per-instance @media block, so
   * per-breakpoint behaviour (icon-top on mobile, icon-left on tablet, …)
   * actually takes effect. Keys are the field's option values; values are CSS
   * declaration strings, e.g. `{ 'icon-left': '--layout-dir: row;' }`.
   * Requires `responsive: true`. See docs/responsive-blocks.md.
   */
  responsive_css?: Record<string, string>;
  /**
   * Core blocks only: a `responsive_css` map that replaces `responsive_css`
   * from a render version on, so a change to the per-breakpoint declarations
   * leaves pages published on an older version unchanged. The last entry
   * whose `from` the render version reaches applies.
   */
  responsive_css_versions?: Array<{ from: number; css: Record<string, string> }>;
}

export type BlockCategory = 'layout' | 'content' | 'media' | 'custom';
export type BlockOrigin = 'core' | 'ai' | 'user' | 'third_party';

/**
 * Reserved block type id used by page templates to mark "the page's own
 * blocks render here". The renderer replaces this block with the page's
 * `blocks` tree at render time. Cannot be created as a regular BlockType.
 */
export const TEMPLATE_CONTENT_SLOT_TYPE_ID = 'template_content_slot' as const;

/**
 * Tracks where a third-party / imported block came from so the UI can show
 * "installed from package X v1.2.0" and an Update action knows which version
 * is currently in use. Only present on BlockType docs with origin =
 * 'third_party' or origin = 'user' (when imported from a .tcblocks zip).
 */
export interface BlockPackageRef {
  package_name: string;
  version: string;
  /** ISO timestamp of when the block was imported into this site. */
  imported_at: string;
}

export interface BlockType {
  /**
   * Named sub-elements of the block that a site style can style: per
   * instance through `data.part_styles` (a `part_styles` field the type
   * gets automatically) and site-wide through a style's `parts`. See
   * block-parts.ts and docs/plans/block-parts.md.
   */
  parts?: import('./block-parts.js').BlockPart[];
  /**
   * Class of the element that receives a selected style (`data.style_id`), when
   * it is not the block's root, e.g. the `<h2>` inside a heading block.
   */
  style_element_class?: string;
  /**
   * Output for newer render versions. The newest entry whose `from` is at or
   * below the site's render version replaces `template` and/or `styles`;
   * older sites keep the base output unchanged.
   */
  render_versions?: Array<{ from: number; template?: string; styles?: string; script?: string }>;
  /**
   * A composed block type: a tree of existing blocks rendered in place of a
   * template. `schema` declares the props people edit; inner blocks read them
   * through exact bindings (`{{props.title}}`), and a `core/repeater` inside
   * the tree can loop over an array prop with its children as the item
   * template (`{{item.title}}`). See composed-blocks.ts.
   */
  composition?: Block[];
  /** When to use this block type; shown to editors and agents. */
  description?: string;
  /**
   * `block` scopes `styles` to this block type: every selector is prefixed
   * with `[data-block="{name}"]` when the CSS ships (see block-css-scope.ts).
   * Unset keeps the stylesheet global, as block types written before scoping.
   */
  css_scope?: 'block';
  id: string;
  name: string;
  label: string;
  icon?: string;
  category: BlockCategory;
  /**
   * Container kind:
   * - `false`  — leaf block, no children
   * - `true`   — generic container, renders children via `{{children}}`
   * - `'slots'` — multiple named slots via `{{slot:NAME}}`, declared by
   *               `slot_count`/`slot_labels`
   * - `'repeater'`    — loops over a list (static items[] or a Page source
   *               query); each iteration renders via `item_block`
   * - `'conditional'` — renders `children` only if a condition expression
   *               evaluates truthy against the render context
   */
  container: boolean | 'slots' | 'repeater' | 'conditional';
  slot_count?: number;
  slot_labels?: string[];
  /**
   * Marks this block as suitable for use as a repeater's `item_block`.
   * Item-compatible blocks are designed without outer section/padding,
   * so they tile cleanly inside a grid/list/carousel. The block-type
   * picker filters by this flag in the repeater UI.
   */
  item_compatible?: boolean;
  /**
   * Optional alias: this block expands to another block type with
   * default overrides at render time. Used to package convenience
   * blocks (e.g. `core/gallery` → `core/repeater` with `item_block:
   * 'core/image'`, `layout: 'grid'`) so the page tree stays readable
   * and AI-friendly while the renderer reuses the repeater primitive.
   */
  expand_to?: {
    target: string;
    defaults: Record<string, unknown>;
  };
  schema: FieldDefinition[];
  /**
   * HTML template. May contain `{{field_name}}` (HTML-escaped substitution)
   * and `{{{field_name}}}` (raw substitution, for richtext fields). For
   * container blocks, `{{children}}` marks where child blocks render. For
   * slot blocks, `{{slot:NAME}}` marks each named slot's render position.
   */
  template?: string;
  /** Block-scoped CSS. Concatenated into the per-site blocks bundle at build time. */
  styles?: string;
  /**
   * Optional client-side JS. Trusted: it ships verbatim into the visitor's
   * browser. Accepted via MCP/API (caller's responsibility) and via the
   * portal UI behind an explicit consent toggle. The chat AI's tool surface
   * does NOT expose this field — the model cannot set it.
   *
   * The runtime calls `window.TyperollBlocks.register(id, init)` with the
   * block's id and an init function `(el: HTMLElement, data: BlockData) => void`.
   */
  script?: string;
  /**
   * Names of `schema` fields whose values this block type's renderer emits as
   * EXECUTABLE CODE rather than as sanitized markup — i.e. per-instance JS
   * living in `block.data`, the way `script` above is per-type JS.
   *
   * Declaring a field here puts it under the same trust ladder as `script`
   * (see lib/block-script-gate.ts): the chat AI is gated on
   * `Site.ai_scripts_enabled`; API keys (REST and MCP) and portal-cookie
   * humans write it under their own authority, and API writes are
   * audit-logged.
   *
   * Why declarative: block *instance* writes (add_block/update_block) do not
   * pass through the per-type script gate, so a block type that carried code
   * in `block.data` would let the chat AI ship visitor-executed JS around the
   * gate built to stop exactly that. Naming the fields on the type means the
   * generic write path can gate them without anyone remembering to add a call
   * site — a new scriptable block inherits the gate by declaring the field.
   *
   * Ordinary markup fields do NOT belong here: block output already passes
   * through the customer-HTML sanitizer, which strips `<script>`. This is only
   * for values that bypass that pass.
   *
   * ⚠️ Deliberately NOT writable through any agent surface — it's absent from
   * the v1 block-types WRITABLE whitelist and from the chat's update_block_type
   * patch. Clearing it is how you'd ungate a field and then write JS into it
   * via update_block, so it stays code-declared. Making it writable needs the
   * same consent ceremony as `script` itself, not a whitelist line.
   */
  script_fields?: string[];
  /** @deprecated Renamed for clarity. Set `origin` going forward. Reads still honor this for legacy docs. */
  created_by?: BlockOrigin;
  /**
   * Provenance of the block type. Determines update path:
   * - `core`: shipped in code, updated via deploy
   * - `ai`: created by the chat AI on the user's behalf
   * - `user`: created by an org member in the portal UI
   * - `third_party`: installed from a package (registry or zip)
   */
  origin?: BlockOrigin;
  /** Set when this block came from a .tcblocks package or a third-party registry. */
  imported_from?: BlockPackageRef;
  /**
   * Runtime metadata for a block provisioned by an installed Extension.
   * The renderer emits these identifiers as inert data attributes; the
   * shared Extension host mounts the immutable, vendored component later.
   * No installation secret or URL credential belongs here.
   */
  extension?: {
    extension_id: string;
    installation_id: string;
    component_id: string;
    render_mode: 'bundled_component' | 'embedded_app' | 'contract_component';
  };
  shared?: boolean;
  created_at: string;
}

// ─── Page Templates ──────────────────────────────────────────────────────

export type PageTemplateStatus = 'draft' | 'published';

/**
 * A reusable layout shell for pages. Composed of the same Block tree shape as
 * a page itself, but with one or more blocks of type
 * `TEMPLATE_CONTENT_SLOT_TYPE_ID` marking where the consuming page's own
 * blocks render. Pages reference a template via `Page.template` (= this
 * doc's id). Optional `applies_to` constrains the picker to a specific
 * content type or to all Pages.
 */
export interface PageTemplate {
  id: string;
  name: string;
  label: string;
  icon?: string;
  /**
   * Where this template can be assigned.
   * - `page`: assignable to any Page
   * - `content_type:{name}`: only for Pages of the named content type
   * - `any`: shown everywhere (default)
   */
  applies_to?: 'page' | 'any' | `content_type:${string}`;
  blocks: Block[];
  status: PageTemplateStatus;
  created_at: string;
  date_updated?: string;
}

// ─── Content types ───────────────────────────────────────────────────────

export interface ContentType {
  id: string;
  name: string;
  label_singular: string;
  label_plural: string;
  icon?: string;
  fields: FieldDefinition[];
  /** Optional authority for common Page metadata; values remain on Page itself. */
  page_field_rules?: Record<string, { label?: string; writable_by: Array<'portal' | 'owner' | 'agent' | 'app' | 'import'> }>;
  /** Empty means the pages are data only; Page.path can override a nonempty pattern. */
  route_template: string;
  sort_field?: string;
  sort_dir?: 'asc' | 'desc';
  /** Absent/null allows all compatible templates; an array restricts choices. */
  allowed_templates?: string[] | null;
  template?: string;
  schema_type?: string;
  /** Public fields or Page metadata (title, author, body, date_published, date_updated) to direct schema properties. */
  schema_field_map?: Record<string, string>;
  /** Emit only explicitly mapped fields when set to mapped. */
  schema_field_mode?: 'all' | 'mapped';
  facets?: import('./taxonomy.js').ContentFacet[];
  facet_combinations?: import('./taxonomy.js').FacetCombination[];
  created_at: string;
}


// ─── Forms ───────────────────────────────────────────────────────────────

export interface FormField {
  name: string;
  type: FieldType | string;
  label: string;
  required?: boolean;
  placeholder?: string;
  options?: string[];
  default?: unknown;
  /** Regex (anchored automatically) the value must match. */
  pattern?: string;
  /** Numeric bounds for number/slider fields; char bounds for text. */
  min?: number;
  max?: number;
  /** Per-error-code message overrides (code → customer-facing text). */
  error_messages?: Record<string, string>;
}

export interface FormAction {
  /** Stable id for operationally idempotent actions such as webhooks. */
  id?: string;
  type: string;
  config: Record<string, unknown>;
  /**
   * When the action runs. 'complete' (default): after the final step.
   * 'partial_abandoned' (email actions only): once per submission when a
   * partial submission has not advanced for `after_hours` hours; never for
   * completed submissions.
   */
  trigger?: 'complete' | 'partial_abandoned';
  /** Hours without progress before a 'partial_abandoned' action runs (1–720). */
  after_hours?: number;
}

/** Hours a partial submission may stand still before 'partial_abandoned' actions run. */
export const FORM_ABANDONED_MAX_HOURS = 720;

/**
 * The `config` shape for a FormAction of `type: 'email'`. Sent after a
 * submission completes, using the site's configured EmailConnector (see
 * SiteIntegrations). `to`/`subject`/`body` may interpolate submission field
 * values: `{{field_name}}` (HTML-escaped) or `{{{field_name}}}` (raw). The
 * recipient `to` is templated too — e.g. `{{email}}` for an autoresponder.
 *
 * Email actions are ADMIN-ONLY: reading or writing them requires admin
 * permission on the site, in the portal, the v1 API and MCP alike, with the
 * same validation on every surface.
 */
export interface EmailActionConfig {
  /** Recipient(s). Templated, then validated as email(s). */
  to: string;
  cc?: string;
  bcc?: string;
  reply_to?: string;
  /** Templated subject line. */
  subject: string;
  /** Templated body. HTML when format !== 'text'. */
  body: string;
  /**
   * Append an auto-rendered table/list of every submitted value, under each
   * field's label in form order; empty hidden fields are left out.
   */
  include_all?: boolean;
  /** 'html' (default) or 'text'. */
  format?: 'html' | 'text';
}

/**
 * One step in a Forms 2.0 funnel. The step body is a Block[] tree —
 * `form/*` field blocks are the inputs; any other block (prose, image,
 * grid, …) is content between them. Field DEFINITIONS in steps-mode are
 * derived from the form/* blocks (single source of truth) — Form.fields
 * stays authoritative only for legacy single-step forms.
 * See docs/plans/forms-funnels.md.
 */
export interface FormStep {
  id: string;
  title?: string;
  blocks?: Block[];
  /**
   * 'static' (default) — prerendered into the page at build time, swapped
   * locally by the forms runtime. 'dynamic' — rendered by the forms
   * service at submit time (app-computed content).
   */
  render?: 'static' | 'dynamic';
  /** Next step id. Default: next in list. Last step with no next → done. */
  next?: string;
  /**
   * The submit button's text on this step. Default: from render version 5
   * "Continue" ("Fortsätt") on every step but the last, the form's
   * submit_text on the last; before it, the form's submit_text everywhere.
   */
  submit_label?: string;
  /** v2 app hooks — reserved, never executed in v1. */
  actions?: FormStepAction[];
}

/** Reserved v2 shape: apps contribute handlers keyed by `type`. */
export interface FormStepAction {
  hook: 'validate' | 'after_submit' | 'before_next';
  type: string;
  config: Record<string, unknown>;
}

export interface Form {
  /** Live choices supplied by an explicitly enabled Extension. */
  option_sources?: Array<{ field: string; type: string; config: Record<string, unknown>; notice_field?: string }>;
  id: string;
  name: string;
  actions: FormAction[];
  submit_text?: string;
  success_message?: string;
  /**
   * After the final step, send the visitor here (for example a booking or
   * thank-you page) instead of showing success_message. Absolute http(s) or
   * root-relative only; see safeFormRedirectUrl.
   */
  success_redirect_url?: string;
  /**
   * Ad-platform events this form sends after a successful submission, when
   * no form action describes the conversion itself (Recurring Events does).
   * Fired through the Integrations app's Meta Pixel, GA4 and Google Tag
   * Manager; see form-conversions.ts.
   */
  conversion?: import('./form-conversions.js').FormConversionSetting;
  created_at: string;
  /** Forms 2.0: 'form' (default). Apps register their own kinds (quiz, …). */
  kind?: string;
  /**
   * Send this form somewhere other than the submissions collector.
   *
   * The forms module stays app-agnostic on purpose: it understands the two
   * generic BEHAVIOURS below and nothing about which app wants them. `app` is
   * opaque here — the build asks the apps registry to resolve the endpoint,
   * so a second app needing a prefilled, session-bound form adds a registry
   * entry and touches no form code at all.
   */
  /**
   * Where this form's initial values come from, in order — later sources win.
   * Same declared-list shape as `actions`, resolved through its own registry
   * (lib/forms/prefill.ts) because prefill returns data and runs before the
   * form is shown, where an action is a side effect that runs after.
   */
  prefill?: FormAction[];
  target?: {
    /** Enabled Extension owning this form endpoint. */
    installation_id?: string;
    /** Exact declared provider API route, without origin or query. */
    path?: string;
    /** App owning the endpoint. Resolved via the apps registry at build time. */
    app?: string;
    /**
     * Which of the app's endpoints, when it owns more than one. Opaque to the
     * forms module; the app's own resolver interprets it.
     */
    form?: string;
    /**
     * Fetch current values from the endpoint and prefill the fields before
     * showing the form. Response shape: `{ fields: [{ name, value }] }`.
     */
    hydrate?: boolean;
    /** Explicit URL query context forwarded to the installed endpoint (for example a Page ID). */
    context_params?: string[];
    /**
     * Query parameter carrying a one-time token. The runtime exchanges it for
     * a session token on first load, stores it for the tab, strips it from
     * the URL, and sends it as `Authorization: Bearer` afterwards.
     */
    session_param?: string;
    /** Wait for an explicit click, then exchange { action: 'redeem', token } by POST. */
    session_exchange?: 'confirm_post';
  };
  /** Reserved: the app package this form belongs to. */
  package?: string;
  /**
   * THE form model: an ordered list of steps, each a Block[] tree of
   * form/* field blocks (+ content blocks between fields). A simple form
   * is one static step. There is no separate field list — the write APIs
   * accept a flat `fields` array as authoring sugar and convert it to a
   * single step server-side (fieldsToSteps); wire-level validation derives
   * its FormField definitions from the step blocks (collectStepFields).
   */
  steps?: FormStep[];
  /** Form-scoped CSS, sanitized + scoped to the form root (BlockType.styles model). */
  styles?: string;
  /** Days a partial submission survives before cleanup. Default 30. */
  partial_ttl_days?: number;
  /**
   * Multi-step forms: a "Back" button returns to the previous step in the
   * browser, keeping the entered values. Default: true from render version
   * 5, false before it.
   */
  allow_back?: boolean;
  /**
   * Multi-step forms: show progress. `true` or `'text'` renders "Step X of
   * Y", `'bar'` a slim progress bar (with the same text for screen
   * readers). Off by default.
   */
  show_progress?: boolean | 'text' | 'bar';
  /**
   * Show a marker (an asterisk) after the label of every required field.
   * Off by default, on every render version. Screen readers hear "required"
   * from the field itself either way.
   */
  required_marker?: boolean;
}

export interface FormSubmission {
  /** Required app-effect status; action configuration is never returned. */
  action_status?: 'pending' | 'running' | 'failed' | 'notifying' | 'done';
  id: string;
  form_id: string;
  data: Record<string, unknown>;
  created_at: string;
  /** Absent → 'complete' (legacy docs predate partial saves). */
  status?: 'partial' | 'complete';
  /** Last completed step id (steps-mode only). */
  step?: string;
  updated_at?: string;
  /**
   * ISO timestamp after which the submission may be deleted: a partial's
   * `partial_ttl_days`, or, for a completed submission, the site's opt-in
   * `form_submission_retention_days`. Null or absent: kept.
   */
  expires_at?: string | null;
  /** Legacy (admins only): the visitor's browser, truncated. No longer stored. */
  user_agent?: string;
  /**
   * The wording of each consent checkbox (form/consent) the visitor ticked,
   * keyed by field name, recorded when the step with it was accepted.
   * Submissions received before Core 0.3.96 have none.
   */
  consents?: Record<string, FormSubmissionConsent>;
  /**
   * Spam handling. `flagged`: the spam check kept it as spam; `marked`: an
   * administrator marked it; both are hidden from the inbox, ran no actions
   * and are deleted after 30 days. `cleared`: an administrator released it.
   * Absent: an ordinary submission.
   */
  spam?: FormSubmissionSpam | null;
}

/** Why and how a submission was kept as spam (FormSubmission.spam). */
export interface FormSubmissionSpam {
  status: 'flagged' | 'marked' | 'cleared';
  /** The spam score when it was checked; 0 for a manual mark. */
  score: number;
  /** Signal names (see SpamReason in form-spam.ts). */
  reasons: string[];
  /** When it was flagged or marked. */
  at: string;
  /** Actions were held back and run when it is released. */
  held_actions?: boolean;
  reviewed_at?: string;
  reviewed_by?: string;
}

/** The consent wording recorded with a submission (FormSubmission.consents). */
export interface FormSubmissionConsent {
  /** The consent text as visitors read it, without markup. */
  text: string;
  /** The same text as the form renders it, links included, after sanitizing. */
  html: string;
  /** The form step that showed the checkbox. */
  step: string;
  /** When the step with the ticked checkbox was accepted (ISO). */
  accepted_at: string;
}

/** Operational log for one generic form-webhook event. While a delivery is
 * `pending` it also holds the exact request body so retries resend identical
 * bytes; the body is cleared when the delivery settles. */
export interface FormWebhookDelivery {
  id: string;
  event_id: string;
  form_id: string;
  submission_id: string;
  webhook_id: string;
  url: string;
  status: 'pending' | 'delivered' | 'failed';
  attempts: number;
  created_at: string;
  updated_at: string;
  delivered_at?: string;
  /** When the next background attempt is due; null once settled. */
  next_attempt_at?: string | null;
  response_status?: number | null;
  last_error?: string | null;
}

// ─── Integrations (site-level, shared across all Typeroll apps) ────────────

/**
 * A per-site email transport. Forms is the first consumer; future apps reuse
 * the same connector. Stored in a dedicated, UNVERSIONED per-site doc
 * (paths.integrations) — NOT in SiteSettings, which is copy-on-write versioned
 * and surfaced into the render context as `{{site.*}}` (secrets must not leak
 * into snapshots or customer templates).
 *
 * `type` is a provider id (postmark, smtp, and — later — resend, ses, …). The
 * provider-specific settings live in `config`, keyed by the field keys the
 * provider declares (see portal lib/email/providers). Secret values are stored
 * under a `${key}_enc` key holding AES-256-GCM ciphertext only (see portal
 * lib/secret-crypto.ts) and are never returned in plaintext — the admin route
 * masks them. Keeping config provider-agnostic is what lets a new provider be
 * added without touching the data model, dispatch, encryption, or UI.
 */
export interface EmailConnector {
  type: string;
  /** Default From, e.g. "Acme <hello@acme.com>". */
  from: string;
  reply_to?: string;
  /** Provider-specific config; secret fields stored as `${key}_enc`. */
  config: Record<string, unknown>;
}

export interface SiteIntegrations {
  email?: EmailConnector;
  /** Omitted on earlier sites: use their own connector. Never fall back after a grant is revoked. */
  email_source?: 'site' | 'organization' | 'none';
  /** Campaign allowance, independent of transactional messages. UTC day. */
  bulk_email?: { daily_limit: number; minimum_interval_minutes: number };
  updated_at?: string;
}

export interface OrganizationEmailSettings {
  email?: EmailConnector;
  /** Explicit grants by the organization owner; new sites receive no implicit access. */
  allowed_site_ids: string[];
  updated_at: string;
  updated_by: string;
}

// ─── Typeroll apps (optional, per-site opt-in features) ────────────────────

/**
 * The catalog of optional "Typeroll apps" — features a site owner turns on
 * per site, OFF by default (analytics is the first; visitor language
 * auto-negotiation is a planned second). The registry that describes each
 * app (label, config field schema) lives in portal code
 * (lib/apps/registry.ts), mirroring the workflow registry; this union just
 * names the members so shared code (paths, materialize, renderer) can key
 * off them.
 */
export type AppId = 'analytics' | 'integrations';

/** A consented, first-party conversion event recorded by the Analytics app. */
export interface AnalyticsEvent {
  id: string;
  name: string;
  funnel_id: string;
  destination: string;
  path: string;
  attribution: Record<string, string>;
  created_at: string;
  /** Retention marker for datastore TTL policies and cleanup jobs. */
  expires_at: string;
}

/**
 * Per-site state for one app. Mirrors the EmailConnector convention:
 * provider-agnostic `config`, secret values stored under `${key}_enc` as
 * AES-256-GCM ciphertext. Only the app's declared PUBLIC keys are ever
 * written into a publication snapshot (see publicAppsSnapshot); secrets and
 * server-only config never reach the customer site.
 */
export interface AppState {
  enabled: boolean;
  config: Record<string, unknown>;
  enabled_at?: string;
  /** Result of the last server-side provider setup, for apps that provision external resources. Never public. */
  setup?: AppSetupStatus;
}

/**
 * Which provider account an app's external resource lives in. `organization`: the Cloudflare account of the
 * site's Hosting Group (customer publishing). `installation`: the account configured for this Typeroll
 * installation.
 */
export interface AppProviderAccount {
  owner: 'organization' | 'installation';
  account_id: string | null;
  hosting_group_id?: string;
}

export interface AppSetupStatus {
  /**
   * `ready`: the provider resource works. `action_required`: the app cannot work until the next step is done.
   * `warning`: nothing is blocked, but something the site relies on does not happen (for example Analytics is
   * disabled while installed apps send events matching its event rules).
   */
  status: 'ready' | 'action_required' | 'warning';
  /** Stable machine-readable cause when action is required or a warning applies. */
  code?: string;
  message?: string;
  next_step?: string;
  settings_url?: string;
  /** The account the resource belongs to (ready) or should be created in (action_required). */
  account?: AppProviderAccount;
  checked_at: string;
}

/**
 * The per-site, UNVERSIONED apps doc (paths.apps) — a sibling of
 * SiteIntegrations, deliberately NOT SiteSettings (which is copy-on-write
 * versioned and surfaced to templates as `{{site.*}}`). Admin-only,
 * off the AI/MCP surface. The build reads a filtered PUBLIC projection of
 * this (materialize writes only enabled apps' public config).
 */
// NB: `Partial` is a local doc interface in this file (global blocks), which
// shadows TS's built-in `Partial<T>` — so spell the optional map explicitly.
export type AppStateMap = { [K in AppId]?: AppState };

export interface SiteApps {
  apps?: AppStateMap;
  updated_at?: string;
}

// ─── Chat ────────────────────────────────────────────────────────────────

export type ChatRole = 'user' | 'assistant';

export interface ChatAttachment {
  cdn_url: string;
  /** Original upload filename. */
  filename?: string;
  /** Convenience alias for filename used by older code paths. */
  mime_type?: string;
  /** Legacy: mime type. Prefer mime_type. */
  type?: string;
  alt_text?: string;
}

export interface ChatAction {
  type: string;
  description: string;
  target?: string;
  /** When the action targets a page, the absolute preview URL — lets the
   *  chat surface a "Preview" button alongside "Edit page". */
  preview_url?: string;
  /** Portal editor link for the changed item (a page, global block, page
   *  template or block type). Absent for deleted items. */
  href?: string;
  /** Text for the `href` link, e.g. "Edit block type". */
  link_label?: string;
}

/**
 * One tool invocation in the chat loop. Inputs and results are stored
 * truncated — enough to understand intent and replay reasoning, not enough
 * to bloat the doc with full HTML payloads.
 */
export interface ChatToolCall {
  name: string;
  input_preview: string;
  ok: boolean;
  result_preview: string;
  /** Set when the tool threw. */
  error?: string;
}

export interface ChatMessage {
  id: string;
  user_id: string;
  role: ChatRole;
  content: string;
  attachments?: ChatAttachment[];
  actions_taken?: ChatAction[];
  tool_calls?: ChatToolCall[];
  /** Wall-clock ms the assistant spent on the turn. Helps spot slow paths. */
  duration_ms?: number;
  /** Number of tool-loop iterations consumed (1 = single shot, MAX = hit the cap). */
  iterations?: number;
  created_at: string;
}

// ─── Deploys ─────────────────────────────────────────────────────────────

export type DeployStatus = 'queued' | 'running' | 'succeeded' | 'failed';
export type DeployEnvironment = 'staging' | 'production';

/**
 * What one site build cost the platform to run.
 *
 * Customer Git builds record only active publisher attempts; remote build
 * time and queue backoff are excluded. The marginal estimate uses active
 * wall-clock time × the resources allocated to that instance.
 * That's the model here: duration × (vCPU rate + memory rate), plus the
 * per-request fee.
 *
 * ALWAYS AN ESTIMATE. This is computed from a rate card, not read back from
 * a cloud billing API, so it won't match an invoice to the cent — free-tier
 * allowances, committed-use discounts, sustained-use and per-region pricing
 * all land outside this number. It's here to compare builds against each
 * other and to see the shape of the spend, not to reconcile a bill.
 *
 * `rates` is snapshotted onto every row on purpose: when the rate card
 * changes, historical builds keep the numbers they were costed with instead
 * of silently re-pricing themselves.
 */
export interface DeployCost {
  /** ISO-4217-ish currency label for `total` and the component costs. */
  currency: string;
  /** cpu + memory + request, in `currency`. */
  total: number;
  cpu: number;
  memory: number;
  request: number;
  /** Active worker requests for a customer Git publication. Queue backoff is excluded. */
  requests?: number;
  /** Wall-clock seconds the build held the instance. */
  duration_s: number;
  /** Resources the instance had allocated while it ran. */
  vcpu: number;
  memory_gib: number;
  /** Rate card used for THIS row. See the note above on why it's stored. */
  rates: {
    cpu_per_vcpu_second: number;
    memory_per_gib_second: number;
    per_request: number;
  };
  /** Seconds spent per runner phase — where the money actually went. */
  phases?: Record<string, number>;
  /** Size of the generated site. Drives upload time, not compute. */
  output_bytes?: number;
  output_files?: number;
  /** Always true. Reserved so a future billing-API-backed row can say false. */
  estimated: boolean;
}

/**
 * The tail of a failed build's provider log, credential-shaped values removed.
 * `summary` is the most specific failure line; `lines` are the last lines in order.
 */
export interface BuildFailureLog {
  provider: 'cloudflare';
  build_id: string;
  /** The static build itself, or the verification of its output on the build engine. */
  step: 'build' | 'verification';
  error_code: string | null;
  fetched_at: string;
  summary: string | null;
  lines: string[];
  truncated: boolean;
}

/** What a failed build step printed, redacted: the line naming the cause and the last lines in order. */
export interface BuildDiagnostic {
  cause: string | null;
  lines: string[];
}

/** How a failed publication is resumed without a build (DeployJob.failure.retry). */
export interface DeployFailureRetry {
  without_build: true;
  /** The MCP tool, e.g. retry_publication_upload or retry_deploy_verification. */
  action: string;
  /** The REST call, e.g. `POST /api/v1/sites/{site_id}/deploy`, and its JSON body. */
  rest: string;
  body: Record<string, string>;
  /** What the retry does again, e.g. upload (the retained built site) or verification. */
  scope: 'upload' | 'verification';
}

export interface DeployJob {
  /** A publication queued behind the same site/version; never a worker outage. */
  waiting_for_job_id?: string | null;
  /** Actual HTML work reported by the frozen publication renderer, not an estimate. */
  seo_report?: { version: number; publication_id: string; artifact_sha256?: string; artifact_tree_sha256: string; source_sha256: string; configuration_sha256: string; checked_pages: number; passed: boolean; error_count: number; warning_count: number; errors: Array<{ code: string; url: string; source: { file: string; line: number; field?: string; block_id?: string; page_id?: string }; message: string; remediation: string }>; warnings: Array<{ code: string; url: string; source: { file: string; line: number; field?: string; block_id?: string; page_id?: string }; message: string; remediation: string }> };
  render_report?: { format: 1; mode: 'full' | 'partial'; rendered: number; reused: number; total: number; removed: number; reason: string; cache?: { read?: string; save?: string; encoding?: string; transfer?: string; transfer_reason?: string; storage?: string; read_bytes?: number; stored_bytes?: number; decoded_bytes?: number; retained_routes?: number; omitted_routes?: number; invalidations?: string[]; inputs?: { renderer: string; globals: string; environment: string } } };
  /** Numeric build diagnostics. Missing phases are unmeasured, never zero. */
  build_report?: { format: 1; source: 'runner' | 'provider_log'; total_ms?: number; phases: { [phase in 'source' | 'sandbox' | 'dependencies' | 'media' | 'extension_assets' | 'rendering' | 'artifact']?: number };
    dependencies?: { cache: 'hit' | 'miss' | 'ineligible'; bytes: number;
      /** Negotiated dependency-cache format; absent on older engine reports. */
      format?: 2 | 3 };
    verification?: { execution: 'warm' | 'cold'; duration_ms: number; checked: number };
    media?: { metadata_reused?: number;
      /** Attempt totals; absent on older engines. These are operation counts, not a byte-cache hit rate. */
      batching?: { prepasses: number; grant_requests: number; sandbox_starts: number; skipped_windows: number };
      reused_files: number; reused_bytes: number; materialization_ms: number; rendering_ms: number } };
  /** Last completed CMS checkpoint, excluding time waiting on the customer's build provider. */
  coordinator?: { phase: string; duration_ms: number; updated_at: string };
  /** Last queue observation; scheduled recovery only wakes abandoned chains. */
  coordinator_observed_at?: string;
  execution_backend?: 'customer_git' | 'organization_cloudflare' | 'organization_github';
  /**
   * The runner that claimed this publication's build step. Set when a local
   * build agent claims it; absent means the Organization's cloud build engine
   * (`execution_backend`) built it.
   */
  runner?: BuildRunner | null;
  id: string;
  version_id: string;
  environment: DeployEnvironment;
  status: DeployStatus;
  /** Free-text phase the runner is in — shown in the UI while running. */
  phase?: string;
  verification_message?: string | null;
  /** Observed public identity is separate from whether final checks passed. Never inferred from an upload. */
  serving?: { state: 'live_unverified' | 'verified' | 'different_publication' | 'unavailable';
    url: string; publication_id: string; observed_publication: string | null; checked_at: string };
  /** Resulting public URL on success. */
  deploy_url?: string;
  /** Final error message on failure. */
  error?: string;
  /** Where a failed publication stopped, and the build provider's own log when one was read. */
  failure?: { stage: string; code: string; diagnostic?: BuildDiagnostic; provider_log?: BuildFailureLog;
    /** media_missing: referenced files whose copy to organization storage failed (at most 100), and their total. */
    missing_media?: Array<{ media_id: string; filename: string; source_host: string | null; code: string; reason: string }>; missing_media_total?: number;
    /**
     * publication_validation_failed: every finding that stopped validation (at most 100) with the page, block and field
     * it is in, and their total. From the build's validation report or a dry run's source checks. See portal validation-issues.ts.
     */
    validation_issues?: Array<{ code: string; message: string; page_id: string | null; path: string; block_id: string | null; block_type: string | null; field: string | null }>;
    validation_issues_total?: number;
    /**
     * Present when this failure can be resumed without building the site again: the MCP tool and the
     * REST call that do it, with the body to send. Absent means a new publication is needed.
     */
    retry?: DeployFailureRetry };
  /** The static candidate was verified, but Pages still serves removed public URLs from its regional cache. */
  pages_cache_retention?: Array<{ origin: string; route: string; cf_ray: string | null; checked_at: string;
    expected_status: 404; actual_status: 200; uncached_status: 404; response_headers: Record<string, string | number> }>;
  /** Non-blocking editorial, preflight or hosting-cache findings. */
  warnings?: string[];
  /**
   * Blocks published with a required field empty (an image without a file, a button without a link), at most 100;
   * `warnings` holds the same finding as one sentence with the total. Non-blocking. See portal empty-required-fields.ts.
   */
  empty_required_fields?: Array<{ kind: 'page' | 'global_block' | 'page_template'; id: string; label: string; path?: string;
    block_id: string; block_type: string; block_label: string; field: string; field_label: string }>;
  /**
   * Link findings of the pre-build gate that do not block (malformed URLs the build tolerates, redirected links),
   * at most 100, with `link_warnings_total` counting them all; `warnings` summarizes them. See portal publication-link-gate.ts.
   */
  link_warnings?: Array<{ code: string; message: string; href: string; from: string; page_id: string | null; page_title: string | null; path: string | null;
    block_id: string | null; block_type: string | null; field: string | null }>;
  link_warnings_total?: number;
  /**
   * What the pre-build link check read, recorded when it passed (from Core 0.3.132): the links it checked in the
   * version content, the distinct internal targets, the addresses it planned and the warnings it found. Absent on
   * older jobs and when no link check ran (a domain change republishes the last publication).
   */
  link_check?: { checked_at: string; checked_links: number; unique_internal_links: number; routes: number; errors: number; warnings: number };
  /** When the build engine's result (render, validation and build reports) was recorded on the job. */
  build_receipt_at?: string;
  /**
   * The built site's file list as the publication recorded it before the upload (from Core 0.3.132): counts, and
   * how it differs from the previous publication of the same version. `list_published_files` lists the files.
   */
  published_files?: PublishedFilesSummary;
  /**
   * Pages whose built HTML differs from the previous publication of the same version, at most 200 (from Core 0.3.132).
   * `compared: false` when there was no previous file list to compare with (a first publication).
   */
  changed_pages?: ChangedPagesRecord;
  /**
   * Byte checks of the published files at an address, once each completed: the address, how many files were requested
   * and compared, and when. `scope` is `candidate` (the exact deployment before it goes live) or `public`.
   */
  static_verifications?: Array<{ origin: string; scope: 'candidate' | 'public'; checked: number; checked_at: string }>;
  /**
   * Whether this publication sends compressed HTML on its website host. `enabled`: Typeroll's Configuration Rule
   * (`response_body_buffering: "none"`) was read back in the host's zone and the publication drops `no-transform` for
   * `hosts`. Every other state keeps `no-transform`: HTML stays byte-exact and uncompressed. Never blocks a publication.
   */
  transport_compression?: { state: 'enabled' | 'permission_required' | 'unavailable' | 'not_applicable' | 'degraded'; code: string; message: string;
    hosts?: string[]; zone_id?: string; rule_ref?: string; next_step?: string | null; action?: 'approve_update' | null; checked_at: string;
    /** With code provider_error: Cloudflare's HTTP status, numeric error codes and the operation, when it answered. */
    provider_error?: { status: number; codes: number[]; operation: string | null };
    /**
     * The live home page read once after publishing. `no_transform` (from Core 0.3.134) says whether it still carried
     * Cache-Control no-transform, which keeps Cloudflare from compressing it. `content_encoding` is what the check
     * saw; null alone is not proof of an uncompressed page, because Cloudflare answers the check's Worker uncompressed.
     */
    observed?: { checked_at: string; url: string; content_encoding: string | null; no_transform?: boolean; answered: boolean };
    /**
     * Read in the same single check: the heaviest other page of the build output, and one of its own stylesheets
     * (else scripts). At most one entry each; absent when the build output has none. `size` is the built file's bytes.
     */
    observed_pages?: Array<{ checked_at: string; url: string; content_encoding: string | null; no_transform?: boolean; answered: boolean; size?: number }>;
    observed_assets?: Array<{ checked_at: string; url: string; content_encoding: string | null; no_transform?: boolean; answered: boolean; size?: number }> };
  /**
   * External iframes of the publication, read once after it went live: whether this host may show each one
   * (iframe allowlist, X-Frame-Options, CSP frame-ancestors). Informational; never blocks a publication.
   */
  embed_checks?: { checked_at: string; host: string; omitted: number; embeds: Array<{ url: string; pages: string[];
    verdict: 'ok' | 'host_not_allowed' | 'x_frame_options' | 'frame_ancestors' | 'http_status' | 'unreachable' | 'not_checked';
    message: string; http_status?: number; x_frame_options?: string | null; frame_ancestors?: string | null }> };
  /** True when the build deliberately skipped its hosting upload. */
  dry_run?: boolean;
  /** What app derivation consulted and produced for this publication (dry runs too), without the data. */
  derivation_receipt?: {
    status: 'none' | 'succeeded' | 'failed';
    content_revision: string;
    config_digest: string;
    apps: Array<{ installation_id: string; extension_id: string; version: string }>;
    data_digest: string | null;
    receipts: Array<{ kind: string; id: string; count: number }>;
    cache_keys: Record<string, string>;
    skipped: Array<{ provider: string; reason: string }>;
    error?: { message: string; provider?: string };
    computed_at: string;
  };
  /** Public URLs this publication serves when admitted: live domains first, then the temporary address. */
  targets?: string[];
  /** True when the publication reaches a live custom domain (the site is cut over). */
  production?: boolean;
  /** The caller acknowledged the live domains with confirm_live_domains: true. */
  live_domains_confirmed?: boolean;
  /** The caller accepted publishing without referenced media that is missing from storage (accept_missing_media: true); their references are left empty. */
  accept_missing_media?: boolean;
  started_at: string;
  finished_at?: string;
  triggered_by?: string;
  /** Estimated platform cost of running this build. Written when the job
   *  reaches a terminal state — failed builds cost money too, so they get
   *  a cost row as well. Absent on jobs that ran before cost accounting. */
  cost?: DeployCost;
  /** Public, non-secret evidence used to verify the exact uploaded files. */
  availability?: DeploymentAvailability;
}

/** Counts of a publication's built files (DeployJob.published_files). */
export interface PublishedFilesSummary {
  format: 1;
  recorded_at: string;
  /** HTML pages of the build. */
  pages: number;
  /** Every other file: media variants, styles, scripts, feeds, the publication marker. */
  files: number;
  /** Sum of the file sizes; null when an older build engine did not report every size. */
  bytes: number | null;
  /** Old addresses answered by a redirect to a published file (checked like the file itself). */
  file_redirects: number;
  /** Rules in the deployment's `_redirects` file. */
  redirect_rules: number;
  /** Addresses of the previous publication this one no longer serves (each must answer 404). */
  removed: number;
  previous_publication_id: string | null;
  /**
   * Entries (new or changed files, redirects and removals; every entry when nothing could be reused) the build engine
   * compares byte for byte at the exact deployment before it goes live. Null for an engine without that check.
   */
  candidate_checks: number | null;
  /** True when `candidate_checks` is a sample of the changes: an ordinary publication with many changes on unchanged hosting. */
  candidate_sampled?: boolean;
  /** Files compared again at the public address after the switch (at most 16, always the publication marker and the home page). */
  public_probes: number | null;
  /** Against the previous publication's file list; null without one. */
  changes: { added_pages: number; changed_pages: number; removed_pages: number; added_files: number; changed_files: number; removed_files: number } | null;
}

/** Pages whose published HTML changed since the previous publication (DeployJob.changed_pages). */
export interface ChangedPagesRecord {
  compared: boolean;
  previous_publication_id: string | null;
  total: number;
  added: number;
  changed: number;
  removed: number;
  pages: Array<{ path: string; change: 'added' | 'changed' | 'removed' }>;
  truncated: boolean;
}

/** Who built a step: a local build agent, or the Organization's Cloudflare or GitHub engine. */
export interface BuildRunner {
  type: 'agent' | 'cloudflare' | 'github';
  /** The build agent's id, for `type: "agent"`. */
  agent_id?: string;
  /** The build agent's name, for `type: "agent"`. */
  name?: string;
}

export interface DeploymentAvailability {
  id: string;
  uploaded_at?: string;
  content_cutoff: string;
  origins: string[];
  paths: string[];
  checked: number;
}

// ─── Workflows ───────────────────────────────────────────────────────────

export type WorkflowType =
  | 'migration'
  | 'site_planning'
  | 'seo_audit'
  | 'content_improvement'
  | 'link_check'
  | 'performance_audit'
  | 'content_generation'
  | 'schema_markup'
  | 'url_parity'
  | 'rebuild_deploy';

export type WorkflowStatus = 'pending' | 'running' | 'paused_for_review' | 'completed' | 'failed' | 'cancelled';

export interface Workflow {
  id: string;
  site_id: string;
  type: WorkflowType;
  status: WorkflowStatus;
  config: Record<string, unknown>;
  results?: Record<string, unknown>;
  current_step?: string;
  progress?: { total: number; completed: number; review: number; error: number };
  started_at?: string;
  completed_at?: string;
  triggered_by: 'manual' | 'schedule' | 'webhook' | 'chat';
  created_by: string;
}

// ─── API keys (public REST API) ─────────────────────────────────────────

/**
 * A site-scoped API key used by external clients (agencies running Claude
 * Code with the MCP server, custom scripts, Zapier-style integrations).
 *
 * Stored under organizations/{orgId}/sites/{siteId}/api_keys/{id} where id =
 * the key's prefix (8 chars). The secret is never persisted in plaintext —
 * only its sha256 hash. Lookup on every request is one direct doc.get() on
 * the prefix, then a timing-safe hash comparison.
 *
 * Distinct from Organization.api_keys, which is a map of third-party service
 * credentials (Anthropic, DataForSEO, etc.) that the platform uses on the
 * org's behalf — those are inbound credentials. SiteApiKeys are outbound:
 * tokens we mint for external clients to call us.
 */
export interface SiteApiKey {
  id: string;             // = key prefix, 8 chars (e.g. "8fJ3kL2m")
  name: string;           // human label set by the user at creation
  key_hash: string;       // sha256(secret), hex
  created_at: string;
  created_by: string;     // email of the user who created the key
  created_by_org_id?: string; // organization the creator acted for; set on new keys
  last_used_at?: string;
  last_used_ip?: string;
  revoked_at?: string;
  scopes?: string[];      // future-proofing; default ["full"]
}

// ─── Cross-org site sharing ──────────────────────────────────────────────

/**
 * Permission levels a site can be shared with. Ownership is implicit `admin`
 * (the owning org doesn't get a SiteShare row); these levels only apply to
 * other orgs the site has been granted to.
 *
 * - `read`  — list site, view pages, view content types; no mutations
 * - `write` — `read` + edit pages, manage content types, manage media. Cannot
 *             change site settings or share to others.
 * - `admin` — full access. Today this is owner-only (re-sharing by non-owners
 *             is intentionally disabled in v1).
 */
export type SharePermission = 'read' | 'write' | 'admin';

/**
 * One grant of access to a single site, from the owning org to another org.
 * Stored canonically under the owning site (so the owner's UI can list its
 * own grants without a cross-org scan) AND in a flat platform index under
 * `org_share_index/{shared_with_org_id}/shares/{shareId}` so the recipient
 * org can list shared-in sites in a single listDocs call.
 *
 * The two writes are not atomic across paths; readers always check the
 * canonical record after the index lookup so a half-written share fails
 * closed.
 */
export interface SiteShare {
  id: string;
  site_id: string;
  owner_org_id: string;
  shared_with_org_id: string;
  permission: SharePermission;
  created_at: number;
  created_by: string;
  revoked_at?: number | null;
  /** Optional human-readable note ("Acme Corp client review"). */
  label?: string;
}

// ─── Path Helpers ────────────────────────────────────────────────────────

/**
 * All path helpers. Per-site resources (media, forms, submissions) sit directly
 * under the site. Per-version resources (pages, partials, settings, redirects,
 * content types, chat) sit under sites/{siteId}/versions/{versionId}/ — every
 * versioned helper takes an optional versionId that defaults to 'main'.
 */
export const paths = {
  org: (orgId: string) => `organizations/${orgId}`,
  members: (orgId: string) => `organizations/${orgId}/members`,
  /** The organization collection (`CollectionEntry`). */
  collection: (orgId: string) => `organizations/${orgId}/collection`,
  collectionEntry: (orgId: string, entryId: string) => `organizations/${orgId}/collection/${entryId}`,
  sites: (orgId: string) => `organizations/${orgId}/sites`,
  /** Tools the Organization installed (see connectors.ts). */
  connectors: (orgId: string) => `organizations/${orgId}/connectors`,
  // The Organization's own AI key and Site access (OrganizationAiSettings).
  // One unversioned doc; the key is encrypted and never returned.
  organizationAiSettings: (orgId: string) => `organizations/${orgId}/ai_settings/default`,
  site: (orgId: string, siteId: string) => `organizations/${orgId}/sites/${siteId}`,

  // ─── Versions ─────────────────────────────────────────────────────────
  versions: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/versions`,
  version: (orgId: string, siteId: string, versionId: string) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}`,

  // ─── Per-version content (defaults to main) ───────────────────────────
  settings: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/settings/default`,
  partials: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/partials`,
  partial: (orgId: string, siteId: string, partialId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/partials/${partialId}`,
  pages: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/pages`,
  page: (orgId: string, siteId: string, pageId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/pages/${pageId}`,
  revisions: (orgId: string, siteId: string, pageId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/pages/${pageId}/revisions`,
  partialRevisions: (orgId: string, siteId: string, partialId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/partials/${partialId}/revisions`,
  /** Live snippets are not versioned: one copy per site, published on save. */
  snippets: (orgId: string, siteId: string) => `organizations/${orgId}/sites/${siteId}/snippets`,
  snippet: (orgId: string, siteId: string, snippetId: string) => `organizations/${orgId}/sites/${siteId}/snippets/${snippetId}`,
  siteFields: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/site_fields/default`,
  menus: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/menus`,
  menu: (orgId: string, siteId: string, menuId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/menus/${menuId}`,
  menuRevisions: (orgId: string, siteId: string, menuId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/menus/${menuId}/revisions`,

  redirects: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/redirects`,
  chat: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/chat_messages`,
  blockTypes: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/block_types`,
  blockType: (orgId: string, siteId: string, blockTypeId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/block_types/${blockTypeId}`,
  /** The site's Fonts library (uploaded font files, `SiteFontFile`). Site-wide, not versioned, like media. */
  fonts: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/fonts`,
  font: (orgId: string, siteId: string, fontId: string) =>
    `organizations/${orgId}/sites/${siteId}/fonts/${fontId}`,
  /** Block templates (copy-in section starters). Site-wide, not versioned: an authoring library, not published content. */
  blockTemplates: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/block_templates`,
  blockTemplate: (orgId: string, siteId: string, templateId: string) =>
    `organizations/${orgId}/sites/${siteId}/block_templates/${templateId}`,
  pageTemplates: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/page_templates`,
  pageTemplate: (orgId: string, siteId: string, templateId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/page_templates/${templateId}`,
  contentTypes: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/content_types`,
  contentType: (orgId: string, siteId: string, name: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/content_types/${name}`,

  // Editor working copies (autosaved unsaved edits). Per-version, no chain
  // fallback — see the WorkingCopy interface. Key format: `page--{id}`,
  // `partial--{id}`.
  workingCopies: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/working_copies`,
  workingCopy: (orgId: string, siteId: string, key: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/working_copies/${key}`,

  // ─── Per-site (shared across versions) ─────────────────────────────────
  media: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/media`,
  forms: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/forms`,
  submissions: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/submissions`,
  formWebhookDeliveries: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/form_webhook_deliveries`,
  // Site records (site-records.ts): working data about the Site that is never
  // published (Core's notebook, later apps' records). Per site, not per
  // version. The namespace document is its index: counts, sizes and last
  // changes per type, updated in the same transaction as each record.
  siteRecordNamespace: (orgId: string, siteId: string, namespace: string) =>
    `organizations/${orgId}/sites/${siteId}/records/${namespace}`,
  siteRecords: (orgId: string, siteId: string, namespace: string, type: string) =>
    `organizations/${orgId}/sites/${siteId}/records/${namespace}/${type}`,
  siteRecord: (orgId: string, siteId: string, namespace: string, type: string, recordId: string) =>
    `organizations/${orgId}/sites/${siteId}/records/${namespace}/${type}/${recordId}`,
  siteRecordRevisions: (orgId: string, siteId: string, namespace: string, type: string, recordId: string) =>
    `organizations/${orgId}/sites/${siteId}/records/${namespace}/${type}/${recordId}/revisions`,
  // Site-level integration config (email connectors, …) shared across all
  // Typeroll apps and across versions. Single doc; secrets stored encrypted.
  integrations: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/integrations/default`,
  // Optional per-site apps (analytics, …) opt-in state + config. Single
  // unversioned doc; secrets encrypted; admin-only on every surface (portal,
  // v1 API and MCP); not exposed to the in-portal chat assistant.
  // Materialize writes a PUBLIC projection into build snapshots.
  apps: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/apps/default`,
  // Build-derived data, frozen into the publication. Read-only output of a
  // build, never an editable mirror of the facts it was derived from.
  derived: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/derived/default`,
  extensionInstallations: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_installations`,
  extensionInstallation: (orgId: string, siteId: string, installationId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_installations/${installationId}`,
  extensionCredentials: (orgId: string, siteId: string, installationId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_installations/${installationId}/credentials`,
  extensionCredential: (orgId: string, siteId: string, installationId: string, credentialId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_installations/${installationId}/credentials/${credentialId}`,
  extensionLaunchGrants: (orgId: string, siteId: string, installationId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_installations/${installationId}/launch_grants`,
  extensionLaunchGrant: (orgId: string, siteId: string, installationId: string, grantId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_installations/${installationId}/launch_grants/${grantId}`,
  extensionAudit: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_audit`,
  extensionEventDeliveries: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_event_deliveries`,
  extensionRuntimeSnapshot: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/extension_runtime/default`,
  analyticsEvents: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/analytics_events`,

  // Cross-org site shares. Canonical record lives under the owning site so
  // the owner's UI can list its grants in one call. See sharesWithOrg below
  // for the cross-org index used by recipients.
  shares: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/shares`,
  share: (orgId: string, siteId: string, shareId: string) =>
    `organizations/${orgId}/sites/${siteId}/shares/${shareId}`,

  // Public-API keys for this site (metadata: name, created_by, last_used_at,
  // revoked_at, full key_hash). The doc id is the key prefix so the UI's
  // site-scoped listing is a directListDocs. Used by the legacy
  // site-scoped API key class.
  apiKeys: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/api_keys`,
  apiKey: (orgId: string, siteId: string, prefix: string) =>
    `organizations/${orgId}/sites/${siteId}/api_keys/${prefix}`,
  // Org-scoped API keys — used by hosted-MCP connectors that span every
  // site in the org (and shared-in sites). Distinct path from site-scoped
  // keys so listings on either page stay clean.
  orgApiKeys: (orgId: string) =>
    `organizations/${orgId}/api_keys`,
  orgApiKey: (orgId: string, prefix: string) =>
    `organizations/${orgId}/api_keys/${prefix}`,
  // Write-audit trail for the public API. Reads are not logged.
  apiAudit: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/api_audit`,
  // Audit records of permanent site deletions. Kept on the organization, not
  // the site, so the record of a deletion outlives the site it deleted.
  siteDeletions: (orgId: string) => `organizations/${orgId}/site_deletions`,
  siteDeletion: (orgId: string, auditId: string) => `organizations/${orgId}/site_deletions/${auditId}`,
  // Records of custom domains a site released after a live check proved it no
  // longer serves them, with the values cleared. On the organization, like
  // deletions, so the record outlives the site.
  domainReleases: (orgId: string) => `organizations/${orgId}/domain_releases`,
  domainRelease: (orgId: string, releaseId: string) => `organizations/${orgId}/domain_releases/${releaseId}`,

  // ─── Per-org ──────────────────────────────────────────────────────────
  workflows: (orgId: string) => `organizations/${orgId}/workflows`,
  extensions: (orgId: string) => `organizations/${orgId}/extensions`,
  extension: (orgId: string, extensionId: string) =>
    `organizations/${orgId}/extensions/${extensionId}`,
  extensionVersions: (orgId: string, extensionId: string) =>
    `organizations/${orgId}/extensions/${extensionId}/versions`,
  extensionVersion: (orgId: string, extensionId: string, version: string) =>
    `organizations/${orgId}/extensions/${extensionId}/versions/${version}`,
  trustedExtensionIssuers: (orgId: string, extensionId: string) =>
    `organizations/${orgId}/extensions/${extensionId}/trusted_issuers`,
  trustedExtensionIssuer: (orgId: string, extensionId: string, issuerId: string) =>
    `organizations/${orgId}/extensions/${extensionId}/trusted_issuers/${issuerId}`,

  // Deploy jobs — per-site so each site's history is its own and we can list
  // them without scanning the whole org. id is auto-generated.
  deploys: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/deploys`,
  deploy: (orgId: string, siteId: string, deployId: string) =>
    `organizations/${orgId}/sites/${siteId}/deploys/${deployId}`,

  // Migration URLs follow the workflow they belong to (which itself stores a
  // target version_id), so they live per-site for now.
  migrationUrls: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/migration_urls`,
  migrationUrl: (orgId: string, siteId: string, urlId: string) =>
    `organizations/${orgId}/sites/${siteId}/migration_urls/${urlId}`,
  migrationVerification: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/migration_evidence/url_parity`,
  migrationSeoAcceptance: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/migration_evidence/seo_acceptance`,

  // ─── Root-level indexes ───────────────────────────────────────────────
  // Reverse lookup so the public-API auth handler can resolve a presented
  // bearer token to its owning org+site without a scan. Doc id is the key
  // prefix; the doc carries { orgId, siteId, key_hash, revoked_at? }.
  // This is intentionally root-scoped (one of the few collections outside
  // organizations/) — auth doesn't know the orgId yet at lookup time.
  apiKeyLookup: () => `api_key_lookup`,
  apiKeyLookupEntry: (prefix: string) => `api_key_lookup/${prefix}`,

  // One-shot consumption record for MCP OAuth authorization codes. Written
  // by /api/mcp/oauth/token when an auth code is exchanged; a second
  // exchange of the same code finds the doc and is rejected as a replay.
  // Doc id is the code's JWT `jti`; body carries `exp` so a future TTL
  // sweep can prune. Multi-tenant safe (root collection, no org leakage —
  // the jti is just a random 8-byte hex).
  mcpAuthorizationCode: (id: string) => `mcp_authorization_codes/${id}`,
  mcpConsumedCode: (jti: string) => `mcp_consumed_codes/${jti}`,

  // Hosted catalog. Self-hosted instances read only this local collection;
  // they never contact Typeroll's hosted control plane implicitly.
  extensionCatalog: () => `extension_catalog`,
  extensionCatalogEntry: (extensionId: string) => `extension_catalog/${extensionId}`,

  // Global Extension id reservation. Extensions are stored per developer
  // organization, but tokens use the Extension id as their audience, so one id
  // must belong to one developer organization. Doc id is the Extension id; the
  // body is an ExtensionIdReservation. Created atomically on registration.
  extensionIdReservations: () => `extension_ids`,
  extensionIdReservation: (extensionId: string) => `extension_ids/${extensionId}`,

  // Reverse index for cross-org site sharing — "give me every site shared
  // with org X". Doc id matches the canonical SiteShare doc id so writes
  // can mirror across both paths without name juggling. The body duplicates
  // the SiteShare fields; readers always re-fetch the canonical record
  // before granting access so a stale or half-written index entry can't
  // leak permission.
  sharesWithOrg: (orgId: string) =>
    `org_share_index/${orgId}/shares`,
  sharesWithOrgEntry: (orgId: string, shareId: string) =>
    `org_share_index/${orgId}/shares/${shareId}`,

  // Site members (site-members.ts): people with access to one site, not to
  // its organization. The canonical record, the invites and the audit trail
  // live under the site. Two discovery indexes never grant access by
  // themselves; readers always re-read the canonical record.
  siteMembers: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/site_members`,
  siteMember: (orgId: string, siteId: string, userId: string) =>
    `organizations/${orgId}/sites/${siteId}/site_members/${userId}`,
  siteMemberInvites: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/site_member_invites`,
  siteMemberInvite: (orgId: string, siteId: string, inviteId: string) =>
    `organizations/${orgId}/sites/${siteId}/site_member_invites/${inviteId}`,
  siteMemberAudit: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/site_member_audit`,
  /** SiteContentAccess: which content types a limited editor changes, with an external access provider. */
  siteContentAccess: (orgId: string, siteId: string) =>
    `organizations/${orgId}/sites/${siteId}/site_content_access`,
  siteContentAccessEntry: (orgId: string, siteId: string, key: string) =>
    `organizations/${orgId}/sites/${siteId}/site_content_access/${key}`,
  /** "Who has access to one of our sites": one entry per site member, in the organization. */
  orgSiteMemberIndex: (orgId: string) =>
    `organizations/${orgId}/site_member_index`,
  orgSiteMemberIndexEntry: (orgId: string, siteId: string, userId: string) =>
    `organizations/${orgId}/site_member_index/${siteMemberIndexKey(siteId, userId)}`,
  /** "Which sites was I invited to": one entry per membership, for the person. */
  userSiteMembershipsRoot: (userId: string) =>
    `user_site_memberships/${encodeURIComponent(userId)}`,
  userSiteMemberships: (userId: string) =>
    `user_site_memberships/${encodeURIComponent(userId)}/sites`,
  userSiteMembership: (userId: string, orgId: string, siteId: string) =>
    `user_site_memberships/${encodeURIComponent(userId)}/sites/${siteMemberIndexKey(orgId, siteId)}`,
};

/**
 * One document id from several ids, for the site-member indexes: each part
 * percent-encoded (dots and the other characters encodeURIComponent leaves
 * alone included) and joined with dots, so the key is unambiguous and uses
 * only characters every store, export and seeding path accepts.
 */
export function siteMemberIndexKey(...parts: string[]): string {
  return parts.map(part => encodeURIComponent(part).replace(/[.~!*'()]/g, char => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)).join('.');
}
