// What a site transfer does with each collection beneath a site.
//
// Every collection a site can hold must be named here. A transfer refuses a
// site that holds documents in a collection this registry does not know (the
// `unknown_collection` blocker), and a test reads the source for site
// collections and fails when one is missing, so a new collection is a
// decision, never a silent omission.
//
//   move      the documents move to the target, with the source organization
//             and site ids in them rewritten (transform.ts);
//   history   they move verbatim: audit trails record what happened under the
//             source and are not rewritten;
//   source    they stay behind and are removed with the source: publishing
//             state of the source's own hosting (its deployments, targets,
//             domain cutovers, public copies) and access that ends with the
//             transfer (API keys and shares, revoked first; the site's DNS
//             binding, unbound);
//   submissions  form submissions and their webhook deliveries: moved when
//             the sender chose `follow`, exported for the source and then
//             removed when it chose `export_then_delete`.

export type SiteCollectionHandling = 'move' | 'history' | 'source' | 'submissions';

export const SITE_COLLECTIONS: Readonly<Record<string, SiteCollectionHandling>> = {
  // Content and design.
  versions: 'move',
  snippets: 'move',
  fonts: 'move',
  block_templates: 'move',
  media: 'move',
  media_removals: 'move',
  derived: 'move',
  migration_urls: 'move',
  package_downloads: 'move',
  private_settings: 'move',
  owner_proposals: 'move',
  owner_review_groups: 'move',
  // Site records (the notebook, app records) with their revisions and namespace indexes.
  records: 'move',
  // Which records came from an outside source, what it said last and the proposals (lib/app-content).
  content_sources: 'move',
  // Forms.
  forms: 'move',
  form_protection: 'move',
  form_tickets: 'move',
  // Hourly counts of visitors who could not send a form, kept seven days (lib/forms/delivery-failures.ts): they stay behind and run out.
  form_failures: 'source',
  // Open while a form post writes; the drain waits for them, and they stay behind.
  form_write_fences: 'source',
  // Short-lived request counters kept under the site (lib/rate-limit.ts, `scope`): they stay behind and run out.
  rate_limits: 'source',
  conversion_log: 'move',
  submissions: 'submissions',
  form_webhook_deliveries: 'submissions',
  // Apps, integrations and analytics.
  integrations: 'move',
  apps: 'move',
  extension_installations: 'move',
  extension_event_deliveries: 'move',
  extension_runtime: 'move',
  analytics_events: 'move',
  // Site email.
  mail_bulk_pacing: 'move',
  mail_bulk_quotas: 'move',
  mail_deliveries: 'move',
  mail_inbound_quotas: 'move',
  mail_inbound_receipts: 'move',
  mail_inbound_settings: 'move',
  mail_queue_groups: 'move',
  mail_queue_optouts: 'move',
  mail_queues: 'move',
  mail_quotas: 'move',
  mail_suppressions: 'move',
  // People.
  site_members: 'move',
  site_member_invites: 'move',
  // Names people of the source's access groups; the target chooses for its own.
  site_content_access: 'source',
  // Audit trails.
  api_audit: 'history',
  extension_audit: 'history',
  site_member_audit: 'history',
  dns_audit: 'history',
  // Ends with the transfer.
  api_keys: 'source',
  shares: 'source',
  dns: 'source',
  // The source's publishing: it keeps serving the last publication until the target publishes.
  deploys: 'source',
  // Which of them the latest request started (lib/deploy/request-publication.ts).
  publication_slots: 'source',
  publishing: 'source',
  publishing_targets: 'source',
  publishing_origins: 'source',
  publishing_build_slots: 'source',
  domain_cutovers: 'source',
  previous_host_repairs: 'source',
  // What the source's hosting account last served; the target's first publication checks every rule.
  bulk_redirect_receipts: 'source',
  // Moves between the source's own Hosting Groups; a transfer waits while one is open, and closed ones stay.
  hosting_migrations: 'source',
  live_files: 'source',
  media_public_paths: 'source',
  // Import and storage-copy leases keyed by the source's storage location.
  media_transfers: 'source',
  // Originals apps keep in the source Organization's own storage (lib/app-originals). A transfer takes none:
  // it is refused while the site holds any (`app_originals_present`), and none is added while one is open.
  app_originals: 'source',
};

/** The handling of a document path relative to its site (`versions/main/pages/home` → `versions`). */
export function collectionHandling(relative: string, submissions: 'follow' | 'export_then_delete'): 'move' | 'history' | 'source' | 'unknown' {
  const top = relative.split('/')[0] ?? '';
  const handling = Object.hasOwn(SITE_COLLECTIONS, top) ? SITE_COLLECTIONS[top] : undefined;
  if (!handling) return 'unknown';
  if (handling === 'submissions') return submissions === 'follow' ? 'move' : 'source';
  return handling;
}
