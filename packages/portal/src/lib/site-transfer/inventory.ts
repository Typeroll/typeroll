// The inventory of a site transfer: what moves to the target Organization,
// what stays with the source, what is revoked and what the target has to
// connect again, what the backup taken before the move holds and what is
// removed from the source afterwards, plus what blocks the transfer. Read-only.
//
// Both parties approve one inventory, fingerprinted as `digest`. Content
// keeps changing while a proposal waits (pages are edited, forms receive
// submissions), so the digest covers the decisions, not the document counts:
// the sites, the Organizations, the submissions choice, who keeps access,
// which keys, shares and apps are affected, and every item of the lists.

import { createHash } from 'node:crypto';
import {
  SITE_TRANSFER_BACKUP_RETENTION_DAYS, SITE_TRANSFER_FORWARDING_GRACE_DAYS, SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS, isArchivedSite, paths, siteDnsPaths, siteTransferFrozen, siteTransferPaths,
  type Extension, type ExtensionInstallation, type Media, type Site, type SiteApiKey, type SiteMember, type SiteMemberInvite, type SiteShare,
  type SiteTransferBlocker, type SiteTransferInventory, type SiteTransferItem, type SiteTransferSubmissions,
} from '@typeroll/shared';
import { getStore } from '../datastore';
import { canonical, countTree, siteTree } from '../site-deletion';
import { siteInviteState } from '../site-members';
import { connectionSummary, getConnection } from '../publishing/connections';
import { generatedCloudflareNames } from '../publishing/cloudflare-account-claims';
import { collectionHandling } from './registry';
import { DOMAIN_CUTOVER_PENDING_MESSAGE, domainCutoverPending } from './cutover';
import { hostingMigrationRefusal, migrationBlocksTransfer } from '../publishing/hosting-migration-guard';
import { recordObjects, sameLocation, type BucketLocation } from './media-sources';
import { isTrustedAppDeveloper } from '../extensions/trusted-developers';
import { siteTransferHookRequirement } from './hook-requirement';
import { accessDecisions } from '../access-provider';
import { appOriginalsHeld } from '../app-originals/service';

export interface TransferInventoryFacts {
  /** Media and font records whose bytes are in the source Organization's own R2 bucket. */
  organizationStorageRecords: number;
  sourceStorage: { account_id: string; bucket: string } | null;
  sourceStorageReady: boolean;
  activeInvites: number;
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** The site's documents by collection, from one walk of its tree. */
function documentSummary(orgId: string, siteId: string, tree: string[]) {
  const counts = countTree(orgId, siteId, tree);
  const collections: Record<string, number> = {};
  const prefix = `${paths.site(orgId, siteId)}/`;
  for (const item of tree) {
    const top = item.slice(prefix.length).split('/')[0]!;
    collections[top] = (collections[top] ?? 0) + 1;
  }
  return { total: counts.total, collections };
}

function storedInOrganization(record: { storage?: { provider?: string; account_id?: string; bucket?: string } }): boolean {
  return record.storage?.provider === 'organization_r2';
}

export async function buildTransferInventory(input: {
  orgId: string;
  site: Site & { id: string };
  target: { id: string; name: string } | null;
  targetOrgId: string;
  submissions: SiteTransferSubmissions;
  /** The domain moves with the site (domain-move.ts). */
  moveDomain?: boolean;
  /** The transfer this inventory belongs to; an open transfer of another id blocks. */
  transferId?: string | null;
}): Promise<{ inventory: SiteTransferInventory; facts: TransferInventoryFacts }> {
  const { orgId, site, target, submissions } = input;
  const store = getStore();
  const tree = await siteTree(orgId, site.id);
  const documents = documentSummary(orgId, site.id, tree ?? []);
  const [keys, shares, members, invites, installations, media, fonts, dns, releases, connection, activeTransfer] = await Promise.all([
    store.listDocs<SiteApiKey>(paths.apiKeys(orgId, site.id)),
    store.listDocs<SiteShare>(paths.shares(orgId, site.id)),
    store.listDocs<SiteMember>(paths.siteMembers(orgId, site.id)),
    store.listDocs<SiteMemberInvite>(paths.siteMemberInvites(orgId, site.id)),
    store.listDocs<ExtensionInstallation>(paths.extensionInstallations(orgId, site.id)),
    store.listDocs<Media>(paths.media(orgId, site.id)),
    store.listDocs<{ storage?: Media['storage'] }>(paths.fonts(orgId, site.id)),
    store.getDoc<{ enabled?: boolean; zone_name?: string | null }>(siteDnsPaths.settings(orgId, site.id)),
    store.listDocs<{ site_id?: string; status?: string; steps?: { configuration?: unknown } }>(paths.domainReleases(orgId)),
    getConnection(orgId, 'cloudflare'),
    store.getDoc<{ transfer_id?: string }>(siteTransferPaths.active(orgId, site.id)),
  ]);
  const now = Date.now();
  const activeKeys = keys.filter(key => !key.revoked_at).map(key => key.id).sort();
  const liveShares = shares.filter(share => !share.revoked_at);
  const pendingInvites = invites.filter(invite => siteInviteState(invite, now) === 'active');
  const storageRecords = [...media, ...fonts].filter(storedInOrganization).length;
  const summary = connectionSummary(connection);
  // Every Organization bucket a record names (not only the first record's).
  const buckets: BucketLocation[] = [];
  for (const [collection, records] of [['media', media], ['fonts', fonts]] as const) {
    for (const record of records) for (const object of recordObjects(collection, record as unknown as Record<string, unknown>)) {
      if (!buckets.some(bucket => sameLocation(bucket, object))) buckets.push({ account_id: object.account_id, bucket: object.bucket });
    }
  }
  const connectedBucket = summary.media_ready && connection.cloudflare?.account_id && connection.cloudflare.bucket ? { account_id: connection.cloudflare.account_id, bucket: connection.cloudflare.bucket } : null;
  const unreadable = buckets.filter(bucket => !sameLocation(bucket, connectedBucket));
  const submissionCount = documents.collections.submissions ?? 0;

  // With an external access provider Core's own site members and invitations decide nothing (lib/access-provider).
  const provider = !accessDecisions().managesMembership;
  const blockers: SiteTransferBlocker[] = [];
  if (!target) blockers.push({ code: 'target_not_found', message: `There is no Organization "${input.targetOrgId}". Ask an owner of the receiving Organization for its id (Organization settings).` });
  else if (target.id === orgId) blockers.push({ code: 'same_organization', message: 'The site already belongs to this Organization.' });
  if (tree === null) blockers.push({ code: 'store_cannot_enumerate', message: 'This installation\'s datastore cannot list a site\'s documents, so it cannot move a site completely.' });
  const unknown = Object.keys(documents.collections).filter(name => collectionHandling(name, submissions) === 'unknown').sort();
  if (unknown.length) blockers.push({ code: 'unknown_collection', message: `The site holds documents this version of Typeroll does not know how to transfer (${unknown.join(', ')}). Nothing was changed; update Typeroll or contact support.`, details: { collections: unknown } });
  // Files of gigabytes in the source Organization's own storage, which a transfer neither copies nor deletes:
  // what happens to them is decided by a person, before the transfer.
  const originals = documents.collections.app_originals ? (await appOriginalsHeld(orgId, site.id)).files : 0;
  if (originals) blockers.push({ code: 'app_originals_present', message: `Apps on this site keep ${plural(originals, 'original')} in this Organization's own storage, and a transfer takes no originals. Download the ones to keep, delete them all (GET and DELETE /api/v1/sites/{siteId}/app-originals), then read the inventory again.`, details: { count: originals } });
  if (isArchivedSite(site)) blockers.push({ code: 'site_archived', message: 'The site is archived. Restore it before transferring it.' });
  if (site.lifecycle?.deletion) blockers.push({ code: 'deletion_in_progress', message: 'A deletion of this site has started; it cannot be transferred.' });
  if (siteTransferFrozen(site) && site.transfer?.id !== input.transferId) blockers.push({ code: 'transfer_in_progress', message: 'Another transfer of this site is executing.' });
  if (!siteTransferFrozen(site) && await domainCutoverPending(orgId, site.id)) blockers.push({ code: 'domain_cutover_pending', message: DOMAIN_CUTOVER_PENDING_MESSAGE });
  // The migration copies the site's live output to another hosting account and journals its domain; moving the site meanwhile would strand both.
  // A transfer's own domain move is that transfer.
  const migrating = site.hosting_migration?.id === input.transferId || (input.transferId && !migrationBlocksTransfer(site.hosting_migration, input.transferId)) ? null : hostingMigrationRefusal(site, 'transfer');
  if (migrating) blockers.push(migrating);
  if (input.moveDomain) {
    if (site.publishing_mode === 'hosted') blockers.push({ code: 'customer_publishing_required', message: 'Typeroll\'s hosting service serves this site and its domain, and keeps doing so after a transfer. Transfer it without moving the domain.' });
    else if (!site.domain) blockers.push({ code: 'custom_domain_required', message: 'The site has no live domain of its own to move. Transfer it without moving the domain.' });
  }
  // Apps whose records only a deployment hook can move: refused while no hook is in effect.
  const hookRequired = siteTransferHookRequirement(installations);
  if (hookRequired) blockers.push(hookRequired);
  if (activeTransfer?.transfer_id && activeTransfer.transfer_id !== input.transferId) {
    const open = await store.getDoc<{ status?: string; expires_at?: string }>(siteTransferPaths.transfer(activeTransfer.transfer_id));
    if (open && (open.status === 'executing' || (open.status === 'pending' && Date.parse(open.expires_at ?? '') > now))) {
      blockers.push({ code: 'transfer_pending', message: 'This site already has an open transfer. Cancel it before proposing another.', details: { transfer_id: activeTransfer.transfer_id } });
    }
  }
  if (releases.some(release => release.site_id === site.id && (release.status === 'in_progress' || release.status === 'failed') && release.steps?.configuration)) {
    blockers.push({ code: 'domain_release_unfinished', message: 'A release of the site\'s domain did not finish. Finish it (release_site_domain) before transferring the site.' });
  }
  if (storageRecords > 0 && !summary.media_ready) {
    blockers.push({ code: 'source_media_storage_unavailable', message: `${plural(storageRecords, 'file')} of this site are stored in this Organization's R2 storage, which is not connected right now. Reconnect it in Publishing so the files can be copied.` });
  } else if (unreadable.length) {
    blockers.push({ code: 'source_media_storage_unavailable', message: `Files of this site are in ${unreadable.map(bucket => bucket.bucket).join(', ')}, which this Organization's R2 connection${connectedBucket ? ` (connected to ${connectedBucket.bucket})` : ''} cannot read. Move them into the connected storage (Publishing › Media storage) or reconnect that bucket, so every file can be backed up and copied.`, details: { buckets: unreadable.map(bucket => bucket.bucket) } });
  }

  const moves: SiteTransferItem[] = [
    { kind: 'content', count: documents.total, message: 'Pages, partials, menus, versions, content types, templates, block types, design, settings and revisions move with the site and keep their ids.' },
  ];
  if (media.length || fonts.length) moves.push({ kind: 'media', count: media.length + fonts.length, message: storageRecords
    ? `Media and font files are copied to the target Organization's R2 storage (${plural(storageRecords, 'file')} with their prepared variants). Once the target is verified, the originals in this Organization's storage are deleted; the public copies the published site serves go once the target serves the site.`
    : 'Media and font records move with the site; their files are in platform storage and need no copy.' });
  moves.push(submissions === 'follow'
    ? { kind: 'form_submissions', count: submissionCount, message: 'Forms and their existing submissions move to the target.' }
    : { kind: 'form_submissions', count: submissionCount, message: 'Forms move to the target. Existing submissions are exported for this Organization first and then deleted; the target starts with none.' });
  if (members.length) moves.push({ kind: 'site_members', count: members.length, message: provider
    ? 'Site member records move with the site but decide nothing on this deployment: its access provider decides who reaches the site in the target Organization.'
    : 'Site members keep their roles and capabilities. The target can remove them afterwards. Anyone who is already a member of the target Organization keeps access through that role instead.' });
  if (installations.length) moves.push({ kind: 'apps', count: installations.length, name: installations.map(app => app.extension_id).sort().join(', '), message: 'App installations, their settings and credentials move with the site.' });
  if (site.publishing_mode === 'hosted') moves.push({ kind: 'hosted_site', name: site.hosting_config?.fallback_subdomain as string | undefined, message: 'The site is served by Typeroll\'s hosting service, which keeps serving it, its platform address and any custom domain on that service, now for the target.' });
  moves.push({ kind: 'integrations', message: 'Site integrations (email delivery, analytics settings) and the site\'s audit trails move with the site.' });

  const stays: SiteTransferItem[] = [];
  if (site.publishing_mode !== 'hosted') {
    const generated = generatedCloudflareNames(orgId, site.id);
    stays.push({ kind: 'published_deployment', name: site.publishing_migration?.project ?? (site.hosting_config?.pages_project as string | undefined) ?? generated.pages_project, message: input.moveDomain ? 'The site\'s published deployment in this Organization\'s hosting account serves visitors until the domain has moved, and is kept until the target has published the site and that publication answers on the domain. Then Typeroll deletes it (see "Removed from this Organization").' : 'The site\'s published deployment in this Organization\'s hosting account keeps serving the last publication, unchanged, until the target publishes the site and, if it serves a custom domain, the domain has moved. Then Typeroll deletes it (see "Removed from this Organization").' });
    if (site.domain && input.moveDomain) {
      moves.push({ kind: 'custom_domain', name: site.domain, message: `The live domain ${site.domain}${site.domain_alias ? ` (with ${site.domain_alias})` : ''} moves first. Typeroll copies the live site to the target's hosting account, prepares the domain there and proves that it is served, before the site itself moves. An owner of this Organization approves the switch and the hand-over. Publishing waits meanwhile; editing does not, and what lists and files update without publishing keeps reaching visitors. If the site has a media host of its own in the domain, its images and files are copied to the target\'s storage first and served from there after the switch.` });
      stays.push({ kind: 'domain_zone', name: site.domain, message: 'What else is in the domain\'s Cloudflare zone (mail and other records are copied as reviewed; other rules, products and settings are not) is listed for the target before the switch. For a subdomain only its one DNS record changes and the zone stays where it is.' });
    } else if (site.domain) stays.push({ kind: 'custom_domain', name: site.domain, message: `The custom domain ${site.domain}${site.domain_alias ? ` (with ${site.domain_alias})` : ''} is not moved. It keeps pointing at the deployment above until the target sets it up in its own publishing and cuts over; nothing changes for visitors before that. If the target does not take the domain over, confirm here once it points elsewhere, so the deployment can be removed.` });
    if (site.git_repository || (documents.collections.deploys ?? 0) > 0) stays.push({ kind: 'git_repository', name: site.git_repository ?? generated.pages_project, message: 'The repository with the generated source stays in this Organization\'s GitHub account until the target serves the site; then Typeroll deletes it. The target publishes from its own.' });
  }
  stays.push(
    { kind: 'connections', message: 'Organization connections (GitHub, Cloudflare), Hosting Groups, the build engine, organization API keys and billing stay with this Organization.' },
    { kind: 'publishing_history', message: 'The backup keeps the site\'s deployment history and publishing state for this Organization; the target starts its own.' },
    { kind: 'organization_members', message: provider
      ? 'People of this Organization lose access to the site unless the access provider gives them access in the target Organization.'
      : 'Members of this Organization lose access to the site unless they are site members or members of the target.' },
  );

  const revoked: SiteTransferItem[] = [];
  if (activeKeys.length) revoked.push({ kind: 'site_api_keys', count: activeKeys.length, name: activeKeys.join(', '), message: 'The site\'s API keys are revoked. The target creates new ones.' });
  if (liveShares.length) revoked.push({ kind: 'shares', count: liveShares.length, name: liveShares.map(share => share.shared_with_org_id).sort().join(', '), message: 'Shares of the site with other Organizations are revoked. The target can share it again.' });
  if (pendingInvites.length) revoked.push({ kind: 'pending_invites', count: pendingInvites.length, message: provider
    ? 'Pending invites stop working under this Organization and are not sent again: the access provider manages people on this deployment.'
    : 'Pending invites stop working under this Organization; the target sends them again (same people, roles and expiry).' });
  if (dns?.enabled) revoked.push({ kind: 'site_dns', name: dns.zone_name ?? undefined, message: 'The site\'s DNS management, bound to a zone through this Organization\'s Cloudflare connection, is unbound. Records already in the zone stay as they are.' });
  revoked.push({ kind: 'links_and_sessions', message: 'Preview links, MCP site selections and media upload links made for the site end; people select the site again in the target.' });
  revoked.push({ kind: 'when_revoked', message: 'Access is revoked only after the target has passed verification. Until then either Organization can cancel the transfer: the target\'s copy is deleted and the site stays here, unchanged.' });

  const needs: SiteTransferItem[] = [];
  if (input.moveDomain) needs.push({ kind: 'publishing', message: 'The target connects Cloudflare for the Hosting Group that receives the site, and accepts the domain there if it is registered with Cloudflare. After the hand-over it publishes the site once from its own build engine: until then the live pages load images from this Organization\'s storage.' });
  else if (site.publishing_mode !== 'hosted') needs.push({ kind: 'publishing', message: 'The target publishes the site with its own Hosting Group and build engine. Until it does, the source\'s deployment keeps serving the last publication.' });
  if (provider) needs.push({ kind: 'access_group', message: 'In the target Organization the site belongs to its default access group. The target\'s access provider decides who reaches it; move it to another group there if needed.' });
  needs.push({ kind: 'forms_and_analytics', message: 'Forms, analytics and apps in the pages the source still serves keep working: their requests are forwarded to the site while the source still serves those pages, and until 30 days after the target first publishes it.' });
  needs.push({ kind: 'while_moving', message: 'While the site moves, which can take from minutes to hours for a large site, changes and publishing wait. Form posts are received and kept, and delivered to the site when it has moved (or back here if the transfer is cancelled). Typeroll continues the transfer by itself.' });
  for (const app of installations) {
    if (app.developer_org_id === orgId || app.developer_org_id === input.targetOrgId) {
      needs.push({ kind: 'app_developer_preview', name: app.extension_id, message: `${app.extension_id} is developed by ${app.developer_org_id}; installed in another Organization it runs as a regular installation, not in developer preview.` });
      continue;
    }
    const extension = await store.getDoc<Extension>(paths.extension(app.developer_org_id, app.extension_id));
    if (extension?.allowed_site_ids?.length || extension?.allowed_org_ids?.length) {
      needs.push({
        kind: 'private_app', name: app.extension_id,
        message: extension.distribution === 'private' && isTrustedAppDeveloper(app.developer_org_id)
          ? `${app.extension_id} is a private app limited to named sites or Organizations. Its developer is trusted by this installation, so its permission follows the site automatically: the target gets it for this site only, never for the whole Organization.`
          : `${app.extension_id} is a private app limited to named sites or Organizations. Its developer has to allow the site in the target Organization before it works there again.`,
      });
    }
  }
  if (installations.length) needs.push({ kind: 'app_bindings', message: 'Apps that keep their own records per Organization and site are told about the move; some may ask the target to connect them again.' });

  const backup: SiteTransferItem[] = [
    { kind: 'backup_documents', count: documents.total + 1, message: 'Before anything moves, Typeroll takes a complete backup of the frozen site: every document (all versions and revisions, settings, forms, submissions, members and invites, apps, audit trails) and the site document, checked by count and sha256 before the transfer continues.' },
    { kind: 'backup_media', count: media.length + fonts.length, message: 'Every media and font file under the site\'s storage prefixes, byte for byte, with its sha256.' },
    { kind: 'backup_retention', message: `The backup is kept in this Organization's storage (or the platform's private storage) for ${SITE_TRANSFER_BACKUP_RETENTION_DAYS} days after the transfer completes or is cancelled, then deleted automatically. Owners and administrators of this Organization can download it; the target sees its summary.` },
  ];
  if (submissions === 'follow' && submissionCount) backup.push({ kind: 'backup_submissions', count: submissionCount, message: 'The form submissions move to the target and become its data. In the backup they are kept apart, and only owners of this Organization can download them.' });
  const removed: SiteTransferItem[] = [
    { kind: 'source_documents', count: documents.total + 1, message: 'Once the target has passed verification (every document, media file, submission, member and the forwarding compared), the site\'s documents, indexes and DNS binding are deleted here. A failed verification removes nothing.' },
  ];
  if (storageRecords) removed.push({ kind: 'private_media', count: storageRecords, message: 'The site\'s original files in this Organization\'s R2 storage are deleted right after the verification; the target has its own copies.' });
  if (site.publishing_mode !== 'hosted') {
    removed.push({ kind: 'serving_resources', message: 'Once the target has published the site and serves its custom domain (or you confirmed the domain moved): the public copies of the files, the Cloudflare Pages project Typeroll created for the site with its generated addresses and DNS records, the generated Git repository, the site\'s domain claims and Bulk Redirect entries are removed, and caches purged.' });
  }
  removed.push(
    { kind: 'forwarding_alias', message: `Forwarding of forms, analytics and apps lasts while this Organization's deployment serves the site, and ends at the later of ${SITE_TRANSFER_FORWARDING_GRACE_DAYS} days after the target first publishes and ${SITE_TRANSFER_FORWARDING_RELEASE_MARGIN_DAYS} days after that deployment stops serving it; the site id stays reserved here, holding no data.` },
    { kind: 'remaining_items', message: 'Anything Typeroll cannot remove (a connection or permission this Organization no longer has, a resource it did not create) is listed as remaining with what to do, and tried again every few hours. The transfer reports clean only when nothing is left.' },
  );

  const fingerprint = {
    organization_id: orgId,
    site: site.id,
    site_name: site.name,
    target_organization_id: input.targetOrgId,
    submissions,
    // Added only when chosen, so transfers proposed before it existed keep their digest.
    ...(input.moveDomain ? { move_domain: true } : {}),
    publishing_mode: site.publishing_mode ?? 'customer_git',
    domain: site.domain ?? null,
    members: members.map(member => `${member.id}:${member.role}:${[...(member.capabilities ?? [])].sort().join('+')}`).sort(),
    invites: pendingInvites.map(invite => invite.id).sort(),
    api_keys: activeKeys,
    shares: shares.map(share => `${share.id}:${share.revoked_at ? 'revoked' : 'live'}`).sort(),
    apps: installations.map(app => `${app.id}:${app.extension_id}`).sort(),
    storage_copy: storageRecords > 0,
    blockers: blockers.map(blocker => blocker.code).sort(),
    lists: [moves, stays, revoked, needs, backup, removed].map(list => list.map(item => ({ kind: item.kind, name: item.name ?? null, message: item.message }))),
  };
  const digest = `sha256:${createHash('sha256').update(canonical(fingerprint)).digest('hex')}`;
  const inventory: SiteTransferInventory = {
    site: site.id,
    site_name: site.name || site.id,
    organization_id: orgId,
    target_organization_id: input.targetOrgId,
    target_organization_name: target?.name ?? input.targetOrgId,
    submissions,
    ...(input.moveDomain ? { move_domain: true } : {}),
    status: blockers.length ? 'blocked' : 'ready',
    moves, stays, revoked, needs_reconnect: needs, backup, removed_from_source: removed,
    members: members.map(member => ({ user_id: member.id, email: member.email, role: member.role })).sort((a, b) => a.email.localeCompare(b.email)),
    documents,
    blockers,
    digest,
    message: blockers.length
      ? 'Nothing has changed. Resolve the blockers, then read the inventory again.'
      : 'Nothing has changed. Show this inventory to an owner of the Organization. Proposing the transfer sends it to the target Organization, which must accept the same inventory before anything moves.',
  };
  const first = [...media, ...fonts].find(storedInOrganization);
  return {
    inventory,
    facts: {
      organizationStorageRecords: storageRecords,
      sourceStorage: buckets[0] ?? (first?.storage ? { account_id: first.storage.account_id, bucket: first.storage.bucket } : null),
      sourceStorageReady: summary.media_ready,
      activeInvites: pendingInvites.length,
    },
  };
}
