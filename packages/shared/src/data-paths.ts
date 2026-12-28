import { MAIN_VERSION_ID } from './type-constants.js';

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
  // What the Organization's own AI keys were used for: one document per day
  // (UTC) and Site, and one per month that has any (portal lib/ai/usage-ledger.ts).
  aiUsage: (orgId: string) => `organizations/${orgId}/ai_usage`,
  aiUsageMonths: (orgId: string) => `organizations/${orgId}/ai_usage_months`,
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
  /** A person's conversations with the built-in assistant; each transcript is in its own conversation object. */
  chatConversations: (orgId: string, siteId: string, versionId: string = MAIN_VERSION_ID) =>
    `organizations/${orgId}/sites/${siteId}/versions/${versionId}/chat_conversations`,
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
