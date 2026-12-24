// Platform administration of site transfers (feature `site_transfers`).
//
// A platform administrator can see every transfer, cancel one before it
// executes, continue an executing one, propose one on the source's behalf and
// execute one neither party accepted in Typeroll. Proposing and executing
// need a reason and evidence: both parties approved outside Typeroll, or an
// authority decided. Every action lands in both Organizations' transfer
// audit, with the administrator, the reason and the evidence reference.
//
// Every call goes through lib/site-transfer with a platform_admin actor, so
// the blockers, the id collision check, the target's media storage, the
// freeze, the drain and the bounded, resumable execution are exactly those of
// the portal and the public API. Only the two-party digest confirmation is
// replaced by the recorded authority. Pending site invites are not sent on an
// operator execution (the transfer notes it); the target's people send them
// again.
//
// After completion, continuing runs the upkeep that removes what is left in
// the source; confirming that the source's custom domain moved (with a
// reason and evidence) lets what served it go once the target published.

import { isSiteTransferSubmissions, paths, siteTransferPaths, type ExtensionInstallation, type Site, type SiteTransfer, type SiteTransferActor, type SiteTransferOperatorAuthority } from '@typeroll/shared';
import { extensionIssuer } from '../extensions/auth';
import { getStore, withStore, type ReadWriteStore } from '../datastore';
import { isIdSegment } from '../id-segment';
import { accessProviderRefusal, readTransfer, SiteTransferError, siteTransferFailure, transferView } from '../site-transfer/core';
import { AccessProviderFailure } from '../access-provider';
import { signSiteTransferHookEvent, type SiteTransferHookDecisionChoice } from '../site-transfer/hook-signature';
import type { SiteTransferServiceEvent } from '../site-transfer/hooks';
import {
  acceptSiteTransfer, cancelSiteTransfer, confirmSiteTransferDomainMoved, continueSiteTransfer, createSiteTransfer, describeSiteTransferForOperator, readSiteTransferInventory,
} from '../site-transfer/service';
import {
  OperatorApiError, type OperatorActor, type OperatorSiteTransferAuthority, type OperatorSiteTransferHookEvent, type OperatorSiteTransferResult,
} from './contract';

const REASON_MAX = 500;
const REFERENCE_MAX = 200;

function assertIds(...ids: unknown[]): void {
  for (const id of ids) if (typeof id !== 'string' || !isIdSegment(id)) throw new OperatorApiError('invalid_request', 'invalid id');
}

function assertTransferId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new OperatorApiError('invalid_request', 'invalid transfer id');
}

function operatorOf(operator: OperatorActor | undefined): OperatorActor {
  if (!operator || typeof operator.id !== 'string' || !operator.id.trim() || operator.id.length > 200) {
    throw new OperatorApiError('invalid_request', 'the acting platform administrator is required');
  }
  return { id: operator.id.trim(), email: typeof operator.email === 'string' ? operator.email : null };
}

function actorOf(operator: OperatorActor): SiteTransferActor {
  return { kind: 'platform_admin', id: operator.id, email: operator.email ?? null, role: null, via: 'operator' };
}

function reasonOf(reason: unknown): string {
  if (typeof reason !== 'string' || !reason.trim()) throw new OperatorApiError('invalid_request', 'a reason is required');
  if (reason.length > REASON_MAX) throw new OperatorApiError('invalid_request', `a reason has at most ${REASON_MAX} characters`);
  return reason.trim();
}

function authorityOf(operator: OperatorActor, authority: OperatorSiteTransferAuthority | undefined): SiteTransferOperatorAuthority {
  const evidence = authority?.evidence;
  if (!evidence || (evidence.kind !== 'both_parties_approval' && evidence.kind !== 'authority_decision')) {
    throw new OperatorApiError('invalid_request', 'evidence.kind must be "both_parties_approval" or "authority_decision"');
  }
  if (typeof evidence.reference !== 'string' || !evidence.reference.trim() || evidence.reference.length > REFERENCE_MAX) {
    throw new OperatorApiError('invalid_request', `evidence.reference is required (at most ${REFERENCE_MAX} characters): where the evidence is kept`);
  }
  const note = typeof evidence.note === 'string' && evidence.note.trim() ? evidence.note.trim().slice(0, REASON_MAX) : null;
  return {
    operator_id: operator.id, operator_email: operator.email ?? null, reason: reasonOf(authority?.reason),
    evidence: { kind: evidence.kind, reference: evidence.reference.trim(), note },
  };
}

/** A refusal by the shared transfer rules as a result, so the operator can show it. */
async function outcome<T>(work: () => Promise<T>): Promise<OperatorSiteTransferResult<T>> {
  try {
    return { ok: true, value: await work() };
  } catch (caught) {
    // An access provider that cannot answer (lib/access-provider) is a refusal the operator can retry.
    const error = caught instanceof AccessProviderFailure ? accessProviderRefusal(caught) : caught;
    const failure = siteTransferFailure(error);
    if (!failure) throw error;
    return { ok: false, status: failure.status, code: failure.body.code, error: failure.body.error, ...(failure.body.details ? { details: failure.body.details } : {}) };
  }
}

/** A run's outcome: 2xx is the progress or completion; anything else a refusal the operator can retry. */
async function ran(work: () => Promise<{ status: number; body: Record<string, unknown> }>): Promise<OperatorSiteTransferResult<Record<string, unknown>>> {
  const result = await outcome(work);
  if (!result.ok) return result;
  const { status, body } = result.value;
  if (status >= 200 && status < 300) return { ok: true, value: { http_status: status, ...body } };
  return { ok: false, status, code: String(body.code ?? 'site_transfer_failed'), error: String(body.error ?? 'The transfer did not run'), ...(body.details ? { details: body.details as Record<string, unknown> } : {}) };
}

/** An operator's decisions for a repair run: per installation of the target site, "source" or "target". */
function hookDecisionsOf(value: unknown, installations: ReadonlyArray<{ id: string }>): Record<string, SiteTransferHookDecisionChoice> | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'object' || Array.isArray(value)) throw new OperatorApiError('invalid_request', 'decisions must be an object of installation id to "source" or "target"');
  const entries = Object.entries(value as Record<string, unknown>);
  const decisions: Record<string, SiteTransferHookDecisionChoice> = {};
  for (const [installation, choice] of entries) {
    if (choice !== 'source' && choice !== 'target') throw new OperatorApiError('invalid_request', 'a decision is "source" or "target"');
    if (!installations.some(item => item.id === installation)) throw new OperatorApiError('invalid_request', `no installation ${installation} on the target site`);
    decisions[installation] = choice;
  }
  return entries.length ? decisions : undefined;
}

export class OperatorSiteTransfers {
  constructor(private readonly store?: () => ReadWriteStore, private readonly env: Record<string, string | undefined> = process.env) {}

  private run<T>(work: () => Promise<T>): Promise<T> {
    return this.store ? withStore(this.store(), work) : work();
  }

  /** Transfers by status or Organization (either side), newest first; `needsOperator` keeps those that keep failing past the commit point. */
  async listSiteTransfers(query: { operator: OperatorActor; orgId?: string; status?: string; needsOperator?: boolean; limit?: number }) {
    operatorOf(query?.operator);
    if (query.orgId !== undefined) assertIds(query.orgId);
    if (query.needsOperator !== undefined && typeof query.needsOperator !== 'boolean') throw new OperatorApiError('invalid_request', 'needsOperator must be a boolean');
    const limit = query.limit ?? 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new OperatorApiError('invalid_request', 'limit must be 1–500');
    return this.run(() => outcome(async () => {
      const store = getStore();
      const lists = query.orgId
        ? await Promise.all(['source_org_id', 'target_org_id'].map(field => store.listDocs<SiteTransfer>(siteTransferPaths.transfers(), { filters: [{ field, op: '==', value: query.orgId! }] })))
        : [await store.listDocs<SiteTransfer>(siteTransferPaths.transfers())];
      const seen = new Set<string>();
      const transfers = lists.flat().filter(transfer => !seen.has(transfer.id) && seen.add(transfer.id))
        .map(transfer => transferView(transfer, null))
        .filter(view => !query.status || view.status === query.status)
        .filter(view => query.needsOperator === undefined || Boolean(view.attention?.needs_operator) === query.needsOperator)
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      return { transfers: transfers.slice(0, limit), more: transfers.length > limit };
    }));
  }

  async getSiteTransfer(ref: { operator: OperatorActor; transferId: string }) {
    operatorOf(ref?.operator);
    assertTransferId(ref.transferId);
    return this.run(() => outcome(() => describeSiteTransferForOperator(ref.transferId)));
  }

  /** What a transfer of this site to the target would move, keep and revoke (the same inventory the owner reads). */
  async readSiteTransferInventory(ref: { operator: OperatorActor; orgId: string; siteId: string; targetOrgId: string; submissions?: string }) {
    operatorOf(ref?.operator);
    assertIds(ref.orgId, ref.siteId, ref.targetOrgId);
    return this.run(() => outcome(async () => {
      const site = await getStore().getDoc<Site>(paths.site(ref.orgId, ref.siteId));
      if (!site) throw new OperatorApiError('not_found', 'site not found');
      const { confirm: _confirm, target_organization_verified: _verified, ...inventory } = await readSiteTransferInventory({
        orgId: ref.orgId, site, query: { target_organization_id: ref.targetOrgId, submissions: ref.submissions ?? 'follow' }, confirmPath: '', viewer: 'operator',
      });
      void _confirm;
      void _verified;
      return inventory;
    }));
  }

  /** Propose a transfer on the source's behalf; the target still accepts it (or the operator executes it). */
  async proposeSiteTransfer(change: { operator: OperatorActor; authority: OperatorSiteTransferAuthority; orgId: string; siteId: string; targetOrgId: string; submissions: string }) {
    const operator = operatorOf(change?.operator);
    assertIds(change.orgId, change.siteId, change.targetOrgId);
    if (!isSiteTransferSubmissions(change.submissions)) throw new OperatorApiError('invalid_request', 'submissions must be "follow" or "export_then_delete"');
    const authority = authorityOf(operator, change.authority);
    return this.run(() => ran(async () => {
      const site = await getStore().getDoc<Site>(paths.site(change.orgId, change.siteId));
      if (!site) throw new OperatorApiError('not_found', 'site not found');
      return createSiteTransfer({
        orgId: change.orgId, site, actor: actorOf(operator), operator: authority,
        body: { target_organization_id: change.targetOrgId, submissions: change.submissions, reason: authority.reason },
      });
    }));
  }

  /**
   * Execute a pending transfer neither party accepted in Typeroll, on recorded
   * evidence. Runs the first bounded slice; continue with continueSiteTransfer.
   */
  async executeSiteTransfer(change: { operator: OperatorActor; authority: OperatorSiteTransferAuthority; transferId: string; newSiteId?: string; hostingGroupId?: string }) {
    const operator = operatorOf(change?.operator);
    assertTransferId(change.transferId);
    const authority = authorityOf(operator, change.authority);
    return this.run(() => ran(async () => {
      const transfer = await readTransfer(change.transferId);
      return acceptSiteTransfer({
        transferId: change.transferId, orgId: transfer.target_org_id, actor: actorOf(operator), operator: authority,
        body: { new_site_id: change.newSiteId, hosting_group_id: change.hostingGroupId },
      });
    }));
  }

  /** The source's custom domain points elsewhere: what served it goes once the target has published. Reason and evidence are audited. */
  async confirmSiteTransferDomainMoved(change: { operator: OperatorActor; authority: OperatorSiteTransferAuthority; transferId: string; domain: string }) {
    const operator = operatorOf(change?.operator);
    assertTransferId(change.transferId);
    const authority = authorityOf(operator, change.authority);
    return this.run(() => ran(() => confirmSiteTransferDomainMoved({
      transferId: change.transferId, orgId: null, actor: actorOf(operator), operator: true,
      body: { confirm: true, domain: change.domain, reason: `${authority.reason} (evidence: ${authority.evidence.kind} ${authority.evidence.reference})` },
    })));
  }

  /** The next bounded slice of an executing transfer; on a completed one, its upkeep. */
  async continueSiteTransfer(ref: { operator: OperatorActor; transferId: string }) {
    const operator = operatorOf(ref?.operator);
    assertTransferId(ref.transferId);
    return this.run(() => ran(() => continueSiteTransfer({ transferId: ref.transferId, orgId: null, actor: actorOf(operator) })));
  }

  /** Cancel a pending transfer; the reason lands in both Organizations' audit. */
  async cancelSiteTransfer(change: { operator: OperatorActor; transferId: string; reason: string }) {
    const operator = operatorOf(change?.operator);
    assertTransferId(change.transferId);
    const reason = reasonOf(change.reason);
    return this.run(() => ran(() => cancelSiteTransfer({ transferId: change.transferId, orgId: null, actor: actorOf(operator), body: { reason }, operator: true })));
  }

  /**
   * The site transfer hook event for an operator's repair run (feature
   * `site_transfer_hook_events`): Core's own record of a completed transfer,
   * or one in its `hooks` step, with the target site's installations, the
   * portal's issuer and the operator's `decisions`. With
   * SITE_TRANSFER_HOOK_SIGNING_KEY set it carries `signed_event`, signed now
   * (step `repair`), so a deployment that verifies hook events accepts it.
   */
  async getSiteTransferHookEvent(ref: { operator: OperatorActor; transferId: string; decisions?: Record<string, SiteTransferHookDecisionChoice> }) {
    operatorOf(ref?.operator);
    assertTransferId(ref.transferId);
    return this.run(() => outcome(async (): Promise<OperatorSiteTransferHookEvent> => {
      const transfer = await readTransfer(ref.transferId);
      const inHooks = transfer.status === 'executing' && transfer.execution?.step === 'hooks';
      if (transfer.status !== 'completed' && !inHooks) {
        throw new SiteTransferError(`The hook runs only for a completed transfer, or one in its hooks step; this one is ${transfer.status}.`, 409, 'site_transfer_not_completed');
      }
      const to = { org_id: transfer.target_org_id, site_id: transfer.target_site_id ?? transfer.source_site_id };
      const installations = (await getStore().listDocs<ExtensionInstallation>(paths.extensionInstallations(to.org_id, to.site_id)))
        .map(app => ({ id: app.id, extension_id: app.extension_id, developer_org_id: app.developer_org_id }));
      const decisions = hookDecisionsOf(ref.decisions, installations);
      const issuer = extensionIssuer();
      const event: SiteTransferServiceEvent & { decisions?: Record<string, SiteTransferHookDecisionChoice> } = {
        transfer_id: transfer.id, from: { org_id: transfer.source_org_id, site_id: transfer.source_site_id }, to,
        uid: transfer.execution?.uid ?? null, installations, completed_steps: [...(transfer.execution?.done ?? [])],
        issuer, ...(decisions ? { decisions } : {}),
      };
      const signed = await signSiteTransferHookEvent(event, { issuer, step: 'repair', env: this.env });
      return { event: { ...event, ...(signed ? { signed_event: signed } : {}) }, signed: Boolean(signed) };
    }));
  }
}
