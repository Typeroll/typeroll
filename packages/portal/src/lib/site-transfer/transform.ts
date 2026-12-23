// Rewriting a site's documents for their new Organization (and, when the id
// was taken there, their new site id).
//
// Document paths carry the organization (`organizations/{org}/sites/{site}/…`)
// and so do some fields: the owner organization of a member, an invite, an app
// installation or a mail receipt, and full paths or portal URLs stored as
// strings. Audit trails are copied verbatim (registry.ts `history`).

import { randomBytes } from 'node:crypto';
import { paths, type Site, type SiteTransferDomainResult } from '@typeroll/shared';

export interface TransferIds { fromOrg: string; fromSite: string; toOrg: string; toSite: string }

/** The same document beneath the target site. */
export function targetPath(path: string, ids: TransferIds): string {
  const from = paths.site(ids.fromOrg, ids.fromSite), to = paths.site(ids.toOrg, ids.toSite);
  if (path === from) return to;
  if (!path.startsWith(`${from}/`)) throw new Error(`Not beneath the transferred site: ${path}`);
  return `${to}${path.slice(from.length)}`;
}

/** The path relative to the source site (`versions/main/pages/home`). */
export function relativePath(path: string, ids: Pick<TransferIds, 'fromOrg' | 'fromSite'>): string {
  const from = `${paths.site(ids.fromOrg, ids.fromSite)}/`;
  if (!path.startsWith(from)) throw new Error(`Not beneath the transferred site: ${path}`);
  return path.slice(from.length);
}

const ORG_KEYS = new Set(['owner_org_id', 'org_id', 'orgId', 'created_by_org_id']);
const SITE_KEYS = new Set(['site_id', 'siteId']);

function replacements(ids: TransferIds): Array<[string, string]> {
  const out: Array<[string, string]> = [
    [`${paths.site(ids.fromOrg, ids.fromSite)}/`, `${paths.site(ids.toOrg, ids.toSite)}/`],
    [`/public-token/${ids.fromOrg}/${ids.fromSite}/`, `/public-token/${ids.toOrg}/${ids.toSite}/`],
  ];
  if (ids.fromSite !== ids.toSite) out.push([`/api/sites/${ids.fromSite}/`, `/api/sites/${ids.toSite}/`], [`/app/sites/${ids.fromSite}/`, `/app/sites/${ids.toSite}/`]);
  return out;
}

function rewriteString(value: string, ids: TransferIds, pairs: Array<[string, string]>): string {
  if (value === paths.site(ids.fromOrg, ids.fromSite)) return paths.site(ids.toOrg, ids.toSite);
  let out = value;
  for (const [from, to] of pairs) if (out.includes(from)) out = out.split(from).join(to);
  return out;
}

function rewriteValue(value: unknown, key: string | null, ids: TransferIds, pairs: Array<[string, string]>): unknown {
  if (typeof value === 'string') {
    if (key && ORG_KEYS.has(key) && value === ids.fromOrg) return ids.toOrg;
    if (key && SITE_KEYS.has(key) && value === ids.fromSite) return ids.toSite;
    return rewriteString(value, ids, pairs);
  }
  if (Array.isArray(value)) return value.map(item => rewriteValue(item, null, ids, pairs));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [name, item] of Object.entries(value as Record<string, unknown>)) out[name] = rewriteValue(item, name, ids, pairs);
    return out;
  }
  return value;
}

/** A moved document's data for the target. `history` documents are copied as they are. */
export function rewriteDocument(data: Record<string, unknown>, ids: TransferIds, handling: 'move' | 'history'): Record<string, unknown> {
  const { id: _id, ...rest } = data;
  void _id;
  if (handling === 'history') return rest;
  return rewriteValue(rest, null, ids, replacements(ids)) as Record<string, unknown>;
}

/** Site fields that describe the source's own publishing; the target sets its publishing up again. */
const SOURCE_PUBLISHING_FIELDS = [
  'git_repository', 'publishing_migration', 'hosting_assignment_locked', 'domain', 'domain_status', 'domain_added_at',
  'domain_verified_at', 'domain_dns_target', 'domain_failure_reason', 'domain_alias', 'domain_alias_status',
  'domain_alias_failure_reason', 'domain_requirements', 'domain_notes', 'domain_alias_requirements', 'domain_alias_notes',
  'domain_canonical', 'staging_url', 'pending_deploy_at', 'pending_deploy_revision', 'scheduled_publish_pending_at',
  'scheduled_publish_revision', 'r2_path_prefix', 'cdn_url',
] as const;

export interface TargetSiteOptions {
  transferId: string;
  hostingGroupId: string | null;
  /** The source slug is taken in the target: the site uses its id instead. */
  dropSlug: boolean;
  /** The live domain already moved to the target's hosting account (domain-move.ts). */
  domain?: SiteTransferDomainResult | null;
  now: string;
}

/**
 * The site document as the target receives it: frozen (the transfer marker),
 * without the source's publishing state, automatic deploys off and a new
 * preview epoch, so preview links minted under the source end.
 */
export function targetSiteDocument(source: Site & { id?: string }, ids: TransferIds, options: TargetSiteOptions): { site: Record<string, unknown>; notes: string[] } {
  const notes: string[] = [];
  // The move of the domain ends with the hand-over; its record stays with the
  // sender. Copied along, its marker would hold the receiver's publishing for good.
  const { id: _id, transfer: _transfer, lifecycle: _lifecycle, hosting_migration: _migration, ...rest } = source as Site & { id?: string };
  void _id; void _transfer; void _lifecycle; void _migration;
  const site = rewriteValue(rest, null, ids, replacements(ids)) as Record<string, unknown>;
  const hosted = source.publishing_mode === 'hosted';
  if (!hosted) {
    for (const field of SOURCE_PUBLISHING_FIELDS) delete site[field];
    if (site.hosting_config && typeof site.hosting_config === 'object') {
      const { pages_project: _project, ...config } = site.hosting_config as Record<string, unknown>;
      void _project;
      site.hosting_config = config;
    }
    if (options.domain) {
      Object.assign(site, { domain: options.domain.website_host, domain_status: 'live', hosting_assignment_locked: true });
      for (const field of ['domain_added_at', 'domain_verified_at'] as const) if (source[field]) site[field] = source[field];
      notes.push(`${options.domain.website_host} is served from the target's own hosting account, project ${options.domain.project}. Publish the site once: until then the live pages load images from the sender's storage, and the sender's old deployment is kept.`);
      if (options.domain.dns_mode === 'external') notes.push(`The DNS record of ${options.domain.website_host} stays in the zone ${options.domain.zone_name ?? ''} of the sending Organization, so the site uses external DNS.`);
    } else if (source.domain) notes.push(`The custom domain ${source.domain} was not moved. The source's deployment keeps serving it until the target sets the domain up and cuts over.`);
  } else {
    for (const field of ['pending_deploy_at', 'pending_deploy_revision', 'scheduled_publish_pending_at', 'scheduled_publish_revision'] as const) delete site[field];
  }
  site.hosting_group_id = options.hostingGroupId ?? 'default';
  // An access group belongs to the sending Organization's access provider
  // setup; in the target the Site joins the target's default group.
  if (typeof source.access_group === 'string' && source.access_group) {
    delete site.access_group;
    notes.push('The site joined the target Organization\'s default access group; move it to another group there if needed.');
  }
  if (source.auto_deploy?.enabled) {
    site.auto_deploy = { ...source.auto_deploy, enabled: false };
    notes.push('Automatic publishing was turned off; turn it on again after publishing is set up.');
  }
  if (options.dropSlug && source.slug) {
    delete site.slug;
    notes.push(`The slug "${source.slug}" is taken in the target Organization, so the site uses its id instead.`);
  }
  site.preview_epoch = randomBytes(16).toString('hex');
  const history = Array.isArray((source as { transferred_from?: unknown }).transferred_from) ? (source as { transferred_from: unknown[] }).transferred_from : [];
  site.transferred_from = [...history, { org_id: ids.fromOrg, site_id: ids.fromSite, transfer_id: options.transferId, at: options.now }];
  site.transfer = { id: options.transferId, status: 'executing', started_at: options.now };
  return { site, notes };
}
