// What the portal (session) routes and the public API routes share for site
// transfers: the actors, the actions and how a refusal becomes a response.

import type { MemberRole, SiteTransferActor } from '@typeroll/shared';
import type { SiteMemberActor } from '../site-members';
import { siteTransferFailure } from './core';
import { readSubmissionsExportHeader, submissionsExportStream } from './submissions-export';
import { acceptSiteTransfer, cancelSiteTransfer, confirmSiteTransferDomainMoved, continueSiteTransfer, declineSiteTransfer, getSiteTransfer } from './service';
import { backupManifest, backupPartStream, backupZipFits, backupZipStream, listBackupParts } from './backup';
import { readTransfer, sideOf } from './core';
import type { SiteTransferOutcome } from './execute';
import { domainMoveAction } from './domain-move';

export const SITE_TRANSFER_ACTIONS = ['accept', 'decline', 'cancel', 'continue', 'confirm_domain_moved'] as const;
export type SiteTransferAction = (typeof SITE_TRANSFER_ACTIONS)[number];

export interface TransferPerson { userId: string; role: MemberRole; email?: string | null }

export function transferActor(person: TransferPerson, via: 'portal' | 'api'): SiteTransferActor {
  return { kind: 'org_member', id: person.userId, email: person.email ?? null, role: person.role, via };
}

/** Who sends the moved site's pending invites again: the accepting person. */
function inviteActor(person: TransferPerson): SiteMemberActor {
  return { kind: 'org_member', userId: person.userId, email: person.email ?? null, role: person.role };
}

/** Run a transfer operation; a refusal by the transfer rules becomes its status and body. */
export async function transferOutcome(work: () => Promise<SiteTransferOutcome | object>, status = 200): Promise<SiteTransferOutcome> {
  try {
    const result = await work();
    if (typeof (result as SiteTransferOutcome).status === 'number' && (result as SiteTransferOutcome).body) return result as SiteTransferOutcome;
    return { status, body: result as unknown as Record<string, unknown> };
  } catch (error) {
    const failure = siteTransferFailure(error);
    if (!failure) throw error;
    return { status: failure.status, body: failure.body };
  }
}

export function runTransferAction(input: { action: string | undefined; transferId: string; orgId: string; person: TransferPerson; via: 'portal' | 'api'; body: unknown }): Promise<SiteTransferOutcome> {
  const actor = transferActor(input.person, input.via);
  return transferOutcome(async () => {
    switch (input.action) {
      case 'accept': return acceptSiteTransfer({ transferId: input.transferId, orgId: input.orgId, actor, body: input.body ?? {}, inviteActor: inviteActor(input.person) });
      case 'decline': return declineSiteTransfer({ transferId: input.transferId, orgId: input.orgId, actor, body: input.body });
      case 'cancel': return cancelSiteTransfer({ transferId: input.transferId, orgId: input.orgId, actor, body: input.body });
      case 'continue': return continueSiteTransfer({ transferId: input.transferId, orgId: input.orgId, actor, inviteActor: inviteActor(input.person) });
      case 'confirm_domain_moved': return confirmSiteTransferDomainMoved({ transferId: input.transferId, orgId: input.orgId, actor, body: input.body });
      default: return { status: 404, body: { error: `Unknown action. Use one of: ${SITE_TRANSFER_ACTIONS.join(', ')}.`, code: 'not_found' } };
    }
  });
}

/** One action of the domain move of a transfer with `move_domain` (domain-move.ts); without an action, its status. */
export function runTransferDomainAction(input: { transferId: string; orgId: string; person: TransferPerson; via: 'portal' | 'api'; body: unknown }): Promise<SiteTransferOutcome> {
  return transferOutcome(() => domainMoveAction({ transferId: input.transferId, orgId: input.orgId, actor: transferActor(input.person, input.via), body: input.body, inviteActor: inviteActor(input.person) }));
}

export function readTransferFor(transferId: string, orgId: string): Promise<SiteTransferOutcome> {
  return transferOutcome(() => getSiteTransfer(transferId, orgId));
}

/**
 * The source's export of the form submissions a transfer deleted
 * (`export_then_delete`), as one JSON download. The source Organization only.
 */
export async function submissionsExportResponse(transferId: string, orgId: string): Promise<Response> {
  const refusal = (error: string, code: string, status: number) => new Response(JSON.stringify({ error, code }), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } });
  const found = await transferOutcome(async () => {
    const transfer = await readTransfer(transferId);
    if (sideOf(transfer, orgId) !== 'source') return { status: 404, body: { error: 'Transfer not found', code: 'site_transfer_not_found' } };
    return { status: 200, body: { site_id: transfer.source_site_id } };
  });
  if (found.status !== 200) return refusal(String(found.body.error), String(found.body.code), found.status);
  const header = await readSubmissionsExportHeader(orgId, transferId);
  if (!header) return refusal('This transfer has no export of form submissions: they moved with the site, or the export expired.', 'site_transfer_export_not_found', 404);
  if (!header.complete) return refusal('The export of form submissions is not complete yet. Continue the transfer.', 'site_transfer_export_incomplete', 409);
  return new Response(submissionsExportStream(orgId, transferId, header), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Disposition': `attachment; filename="${found.body.site_id}-form-submissions-${transferId.slice(0, 8)}.json"`,
      'Cache-Control': 'no-store',
    },
  });
}

/**
 * The backup a transfer took before anything moved, for the source
 * Organization only: the manifest (JSON), one part (`?part=<id>`), or the
 * whole backup as one zip (`?format=zip`). Kept until it expires. A backup
 * that failed its verification is not offered. When the submissions followed
 * the site, its submission parts are for owners only (administrators get the
 * rest, and the manifest says what was withheld).
 */
export async function backupResponse(transferId: string, orgId: string, url: URL, role: string | null = null): Promise<Response> {
  const headers = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
  const refusal = (error: string, code: string, status: number) => new Response(JSON.stringify({ error, code }), { status, headers });
  const found = await transferOutcome(async () => {
    const transfer = await readTransfer(transferId);
    const side = sideOf(transfer, orgId);
    if (!side) return { status: 404, body: { error: 'Transfer not found', code: 'site_transfer_not_found' } };
    if (side !== 'source') return { status: 403, body: { error: 'Only the sending Organization downloads the backup; the transfer shows its summary.', code: 'site_transfer_permission' } };
    return { status: 200, body: { transfer } };
  });
  if (found.status !== 200) return refusal(String(found.body.error), String(found.body.code), found.status);
  const transfer = found.body.transfer as Awaited<ReturnType<typeof readTransfer>>;
  const backup = transfer.backup;
  if (!backup || backup.status === 'deleted' || backup.status === 'deleting' || !(Date.parse(backup.expires_at) > Date.now())) {
    return refusal('This transfer has no backup to download: none was taken yet, or it expired and was deleted.', 'site_transfer_backup_not_found', 404);
  }
  if (backup.status === 'in_progress') return refusal('The backup is not complete yet. Continue the transfer.', 'site_transfer_backup_incomplete', 409);
  if (backup.status === 'failed') return refusal('This backup failed its verification, so it is not offered for download. The transfer takes the backup again before anything moves.', 'site_transfer_backup_failed', 409);
  const all = await listBackupParts(orgId, transferId);
  const withheld = transfer.submissions === 'follow' && role !== 'owner';
  const parts = withheld ? all.filter(part => part.kind !== 'submissions') : all;
  const name = `${transfer.source_site_id}-backup-${transferId.slice(0, 8)}`;
  const partId = url.searchParams.get('part');
  if (partId) {
    const part = parts.find(item => item.id === partId);
    if (!part && all.some(item => item.id === partId)) return refusal('The form submissions in this backup moved with the site; only owners of this Organization can download them.', 'site_transfer_backup_owner_only', 403);
    if (!part) return refusal('The backup has no such part.', 'not_found', 404);
    return new Response(backupPartStream(orgId, part), {
      status: 200,
      headers: {
        'Content-Type': part.kind !== 'media' ? 'application/x-ndjson' : 'application/octet-stream',
        'Content-Length': String(part.file.bytes),
        'Content-Disposition': `attachment; filename="${name}-${part.id}${part.kind !== 'media' ? '.jsonl' : ''}"`,
        'X-Content-SHA256': part.file.sha256,
        'Cache-Control': 'no-store',
      },
    });
  }
  const manifest = { ...backupManifest(backup, parts), ...(withheld ? { withheld: { submissions: all.length - parts.length, reason: 'The form submissions moved with the site; only owners of this Organization can download them.' } } : {}) };
  if (url.searchParams.get('format') === 'zip') {
    const bytes = new TextEncoder().encode(JSON.stringify(manifest, null, 2));
    if (!backupZipFits(parts, bytes.byteLength)) return refusal('The backup is too large for one zip. Download its parts one by one (see the manifest).', 'site_transfer_backup_too_large', 413);
    return new Response(backupZipStream(orgId, bytes, parts), {
      status: 200,
      headers: { 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${name}.zip"`, 'Cache-Control': 'no-store' },
    });
  }
  return new Response(JSON.stringify(manifest), { status: 200, headers });
}
