import type { MigrationStatus, MigrationStepRequest } from '../migration/worker-run';
import type {
  OrganizationSiteInvite, OrganizationSitePerson, SiteInviteSummary, SiteMemberAuditView, SiteMemberSummary,
} from '../site-members';
import type {
  SiteCapability, SiteDnsAuditView, SiteDnsOverviewEntry, SiteDnsProtectionRule, SiteDnsQuota, SiteDnsRecord, SiteDnsRecordInput,
  SiteDnsScope, SiteDnsStatus, SiteRole,
} from '@typeroll/shared';
import type { SiteDnsAccessEntry } from '../publishing/site-dns/service';
import type { LeftoverTotals } from '../publishing/platform-leftovers';
import type { FormDeliveryFailures } from '../forms/delivery-failures';
// The narrow internal API that the private Typeroll Cloud operator uses on
// Cloudflare instead of writing Core data directly.
//
// Transport: Workers RPC over a Service Binding. The portal Worker exports a
// named entrypoint `OperatorApi` (a `WorkerEntrypoint` whose methods delegate
// to `createOperatorApi()`), and only the operator Worker is given a binding
// to it (`CORE_API`). There is no HTTP route, so nothing on the internet can
// reach it; the binding itself is the credential. Never bind it to another
// Worker, and never expose its methods through a route.
//
// Every value crossing the binding is plain JSON-compatible data. Refusals
// throw an `OperatorApiError` whose message starts with `operator_api/<code>:`
// so the code survives RPC error serialization. Expected outcomes (a commit
// whose condition no longer holds, a person that changed) are return values.

/** Bumped on any incompatible change; the operator declares the range it supports. */
export const OPERATOR_API_VERSION = 1;

/**
 * Additive method families, reported by describe(). An operator checks a
 * feature before calling its methods, so a newer operator works against an
 * older Core without a version bump.
 */
export const OPERATOR_API_FEATURES = ['site_members', 'site_dns', 'site_transfers', 'site_transfer_hook_events', 'platform_storage_leftovers', 'form_delivery_failures'] as const;
export type OperatorApiFeature = (typeof OPERATOR_API_FEATURES)[number];

export type DocumentData = Record<string, unknown>;
export type ApiDocument = DocumentData & { id: string };

export interface ListOptions {
  /** Equality filters only. */
  filters?: Array<{ field: string; value: string | number | boolean | null }>;
  /** Page size, at most MAX_PAGE (default MAX_PAGE). */
  limit?: number;
  /** Pages are ordered by document id; pass the previous page's `next`. */
  startAfterId?: string;
}

export interface DocumentPage { documents: ApiDocument[]; next: string | null }

/**
 * A conditional commit, like a Firestore transaction reduced to its read and
 * write sets: the writes apply only when every read still has the value the
 * caller saw (`null` = absent).
 *
 * - Every read must lie in one atomic scope: one site (its document and
 *   everything below it), one organization (its document and everything below
 *   it except its sites), or the global root collections.
 * - Writes replace whole documents (`data`) or delete them (`null`). A write
 *   outside the reads' scope is unconditional and is delivered with the commit.
 * - Deletions are applied right after the conditional commit. A deleted
 *   document that was also read is marked `_operator_deleting: true` inside
 *   the commit, so two commits cannot both delete it; if the caller dies
 *   before the deletion, the marked document remains and a retry removes it.
 */
export interface CommitRequest {
  reads: Array<{ path: string; value: ApiDocument | null }>;
  writes: Array<{ path: string; data: DocumentData | null }>;
}

export interface CommitResult { ok: boolean }

/** A portal account as the operator sees it. Dates are ISO strings or null. */
export interface PersonRecord {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  disabled: boolean;
  createdAt: string | null;
  /** Start of the newest live portal session; null when none exists. */
  lastSessionAt: string | null;
  /** Delegated credentials granted before this moment are refused. */
  credentialsValidAfter: string | null;
}

export interface PeoplePage { people: PersonRecord[]; next: string | null }

export interface PersonUpdate {
  id: string;
  /** The record the operator reviewed; the update is refused when it changed. */
  expected: PersonRecord;
  name?: string;
  disabled?: boolean;
}

export type PersonUpdateResult =
  | { ok: true; person: PersonRecord }
  | { ok: false; reason: 'not_found' | 'conflict' };

/** One E2E persona: a portal account with a password. */
export interface PersonaAccount { persona: string; uid: string; email: string; password: string; name: string }

export interface PersonaSeedRequest {
  personas: PersonaAccount[];
  /** Fixture documents; `preserve` names top-level fields kept from the existing document. */
  documents: Array<{ path: string; data: DocumentData; preserve?: string[] }>;
}

export interface PersonaInspectRequest {
  personas: Array<Pick<PersonaAccount, 'persona' | 'uid' | 'email' | 'password'>>;
  paths: string[];
}

export interface PersonaState {
  persona: string;
  uid: string;
  exists: boolean;
  email: string | null;
  emailVerified: boolean;
  disabled: boolean;
  testAccount: boolean;
  passwordValid: boolean;
}

export interface PersonaInspection { personas: PersonaState[]; documents: Record<string, ApiDocument | null> }

/** The platform administrator acting, as the operator authenticated them. */
export interface OperatorActor { id: string; email?: string | null }

export interface OperatorSiteMemberRef { orgId: string; siteId: string }

/**
 * A platform administrator's change to a site's people. `reason` is required
 * and lands in the site's own audit record; there is no way to invite.
 */
export interface OperatorSiteMemberChange extends OperatorSiteMemberRef {
  operator: OperatorActor;
  reason: string;
  /** updateSiteMember and removeSiteMember. */
  userId?: string;
  /** revokeSiteMemberInvite. */
  inviteId?: string;
  role?: SiteRole;
  capabilities?: SiteCapability[];
}

/** A refusal by the shared site-member rules is a result, not an error. */
export type OperatorSiteMemberResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; code: string; error: string };

export interface OperatorSiteAccess { members: SiteMemberSummary[]; invites: SiteInviteSummary[] }
export interface OperatorOrganizationSiteAccess { people: OrganizationSitePerson[]; invites: OrganizationSiteInvite[] }
export interface OperatorPersonSiteAccess {
  sites: Array<{ org_id: string; site_id: string; site_name: string; role: SiteRole; capabilities: SiteCapability[]; added_at: string }>;
}
export interface OperatorSiteMemberAudit { entries: SiteMemberAuditView[] }

/** A site's DNS records (feature `site_dns`). The acting administrator is named on every call. */
export interface OperatorSiteDnsRef { orgId: string; siteId: string; operator: OperatorActor }

/**
 * A platform administrator's record change. `reason` is required and lands in
 * the site's DNS log. The same protection, scope, quota and version rules
 * apply as in the portal; enabling DNS and protection rules are not here.
 */
export interface OperatorSiteDnsChange extends OperatorSiteDnsRef {
  action: 'create' | 'update' | 'delete';
  reason: string;
  recordId?: string;
  /** The record version from listSiteDnsRecords (update, delete). */
  version?: string;
  record?: SiteDnsRecordInput;
}

/** A refusal by the shared DNS rules is a result, not an error. */
export type OperatorSiteDnsResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; code: string; error: string; details?: Record<string, unknown> };

export interface OperatorSiteDnsRecords { records: SiteDnsRecord[]; quota: SiteDnsQuota; zone: string; scope: SiteDnsScope; scope_host: string | null }
export interface OperatorSiteDnsChangeResult { record: SiteDnsRecord | null; previous: Record<string, unknown> | null }
export interface OperatorOrganizationSiteDns { sites: SiteDnsOverviewEntry[]; protection: { revision: string; rules: SiteDnsProtectionRule[]; updated_at: string | null; updated_by: string | null } }

/**
 * Why a platform administrator proposes or executes a site transfer (feature
 * `site_transfers`): a reason and where the evidence is kept. Both land in the
 * transfer audit of the two Organizations.
 */
export interface OperatorSiteTransferAuthority {
  reason: string;
  evidence: { kind: 'both_parties_approval' | 'authority_decision'; reference: string; note?: string | null };
}

/** A refusal by the shared transfer rules is a result, not an error. */
export type OperatorSiteTransferResult<T> =
  | { ok: true; value: T }
  | { ok: false; status: number; code: string; error: string; details?: Record<string, unknown> };

/** A transfer as lib/site-transfer describes it (status, parties, inventory, execution, audit). */
export type OperatorSiteTransferView = Record<string, unknown>;

/**
 * The site transfer hook event for an operator's repair run (feature
 * `site_transfer_hook_events`): what the portal sends its SITE_TRANSFER_HOOK
 * service, plus the operator's `decisions`, and `signed_event` when the
 * deployment signs hook events (`signed`).
 */
export interface OperatorSiteTransferHookEvent {
  event: {
    transfer_id: string;
    issuer: string;
    from: { org_id: string; site_id: string };
    to: { org_id: string; site_id: string };
    uid: string | null;
    installations: Array<{ id: string; extension_id: string; developer_org_id: string }>;
    completed_steps: string[];
    decisions?: Record<string, 'source' | 'target'>;
    signed_event?: string;
  };
  signed: boolean;
}

/**
 * What Organizations still keep in the platform's storage (feature
 * `platform_storage_leftovers`), for one Site, one Organization or all of them.
 * A dry run unless `apply` is true. `ignoreGrace` (only with `apply`) also
 * removes earlier copies whose grace period is not over; every other
 * condition still holds (lib/publishing/platform-leftovers.ts).
 */
export interface OperatorPlatformLeftoversRequest {
  operator: OperatorActor;
  orgId?: string;
  /** Needs `orgId`. */
  siteId?: string;
  apply?: boolean;
  ignoreGrace?: boolean;
  /** The `next` of a previous call with the same scope. */
  cursor?: string | null;
  /** Pages of media records this call reads at most (default and maximum 20, 100 records each). */
  limit?: number;
}

/**
 * Counts of this call only: add them up over the calls of one run. `totals`
 * has one entry per storage provider (`draft_r2`, `legacy_r2`) and kind
 * (`media_source` and `font_source`: earlier copies of moved files, the ones
 * that can be removed; `media` and `font`: files still stored on the
 * platform), with how many are eligible, blocked and why (`blocked_by`),
 * removed and failed. Sizes are the ones recorded on the records.
 */
export interface OperatorPlatformLeftoversResult {
  dry_run: boolean;
  ignore_grace: boolean;
  /** Organizations and Sites this call finished. */
  organizations: number;
  sites: number;
  totals: LeftoverTotals[];
  /** Organizations with leftovers among those read, and whether their media storage is connected. */
  by_organization: Array<{ org_id: string; connected: boolean; sites: number; totals: LeftoverTotals[] }>;
  /** Earlier copies recorded without a time whose grace period this call started (`apply` only). */
  grace_started: number;
  /** Sites whose media migration was asked to move files still stored on the platform (`apply` only). */
  migrations_requested: number;
  /** More remains: call again with `cursor: next`. */
  next: string | null;
}

/**
 * Forms that visitors could not send (feature `form_delivery_failures`), for
 * one Site, one Organization or all of them. Read-only.
 */
export interface OperatorFormDeliveryFailuresRequest {
  operator: OperatorActor;
  orgId?: string;
  /** Needs `orgId`. */
  siteId?: string;
  /** The `next` of a previous call with the same scope. */
  cursor?: string | null;
  /** Sites this call reads at most (default and maximum 200). */
  limit?: number;
}

/**
 * The forms with a failure a visitor's browser reported in the last seven
 * days, among the Sites this call read: how many in the last 24 hours and
 * seven days, by kind (`network`, `timeout`, `http_error`, `bad_response`,
 * `security_check_error`) and stage (`ticket`, `security_check`, `submit`),
 * when the newest happened and when the Organization's administrators were
 * last notified (lib/forms/delivery-failures.ts). Counts only.
 */
export interface OperatorFormDeliveryFailuresResult {
  /** Sites this call read. */
  sites: number;
  forms: Array<FormDeliveryFailures & { org_id: string; site_id: string }>;
  /** More Sites remain: call again with `cursor: next`. */
  next: string | null;
}

export interface OperatorApiDescription { api: 'typeroll-operator'; version: number; data_schema_version: number; features: OperatorApiFeature[] }

/** The methods of the `OperatorApi` entrypoint. */
export interface OperatorApiMethods {
  describe(): Promise<OperatorApiDescription>;
  getDocument(path: string): Promise<ApiDocument | null>;
  getDocuments(paths: string[]): Promise<Array<ApiDocument | null>>;
  listDocuments(collection: string, options?: ListOptions): Promise<DocumentPage>;
  commit(request: CommitRequest): Promise<CommitResult>;
  listPeople(options?: { cursor?: string; limit?: number }): Promise<PeoplePage>;
  getPerson(id: string): Promise<PersonRecord | null>;
  updatePerson(update: PersonUpdate): Promise<PersonUpdateResult>;
  revokePersonCredentials(id: string): Promise<PersonRecord | null>;
  seedE2EPersonas(request: PersonaSeedRequest): Promise<PersonaInspection>;
  inspectE2EPersonas(request: PersonaInspectRequest): Promise<PersonaInspection>;
  /** One bounded step of the cutover data import (runbook steps 5–6). */
  runMigrationStep(request: MigrationStepRequest): Promise<MigrationStatus>;
  /** Site members (feature `site_members`). */
  listSiteMembers(ref: OperatorSiteMemberRef): Promise<OperatorSiteAccess>;
  listOrganizationSiteMembers(orgId: string): Promise<OperatorOrganizationSiteAccess>;
  listPersonSiteMemberships(userId: string): Promise<OperatorPersonSiteAccess>;
  readSiteMemberAudit(ref: OperatorSiteMemberRef & { limit?: number }): Promise<OperatorSiteMemberAudit>;
  updateSiteMember(change: OperatorSiteMemberChange): Promise<OperatorSiteMemberResult<SiteMemberSummary>>;
  removeSiteMember(change: OperatorSiteMemberChange): Promise<OperatorSiteMemberResult<{ removed: true; user_id: string }>>;
  revokeSiteMemberInvite(change: OperatorSiteMemberChange): Promise<OperatorSiteMemberResult<SiteInviteSummary>>;
  /** Site DNS records (feature `site_dns`). */
  readSiteDns(ref: OperatorSiteDnsRef): Promise<OperatorSiteDnsResult<SiteDnsStatus>>;
  listSiteDnsRecords(ref: OperatorSiteDnsRef): Promise<OperatorSiteDnsResult<OperatorSiteDnsRecords>>;
  readSiteDnsAudit(ref: OperatorSiteDnsRef & { limit?: number }): Promise<OperatorSiteDnsResult<{ entries: SiteDnsAuditView[] }>>;
  listSiteDnsAccess(ref: OperatorSiteDnsRef): Promise<OperatorSiteDnsResult<{ people: SiteDnsAccessEntry[] }>>;
  listOrganizationSiteDns(orgId: string): Promise<OperatorSiteDnsResult<OperatorOrganizationSiteDns>>;
  changeSiteDnsRecord(change: OperatorSiteDnsChange): Promise<OperatorSiteDnsResult<OperatorSiteDnsChangeResult>>;
  /** Site transfers between Organizations (feature `site_transfers`). The acting administrator is named on every call. */
  listSiteTransfers(query: { operator: OperatorActor; orgId?: string; status?: string; needsOperator?: boolean; limit?: number }): Promise<OperatorSiteTransferResult<{ transfers: OperatorSiteTransferView[]; more: boolean }>>;
  getSiteTransfer(ref: { operator: OperatorActor; transferId: string }): Promise<OperatorSiteTransferResult<OperatorSiteTransferView>>;
  readSiteTransferInventory(ref: { operator: OperatorActor; orgId: string; siteId: string; targetOrgId: string; submissions?: string }): Promise<OperatorSiteTransferResult<OperatorSiteTransferView>>;
  proposeSiteTransfer(change: { operator: OperatorActor; authority: OperatorSiteTransferAuthority; orgId: string; siteId: string; targetOrgId: string; submissions: string }): Promise<OperatorSiteTransferResult<OperatorSiteTransferView>>;
  executeSiteTransfer(change: { operator: OperatorActor; authority: OperatorSiteTransferAuthority; transferId: string; newSiteId?: string; hostingGroupId?: string }): Promise<OperatorSiteTransferResult<OperatorSiteTransferView>>;
  continueSiteTransfer(ref: { operator: OperatorActor; transferId: string }): Promise<OperatorSiteTransferResult<OperatorSiteTransferView>>;
  cancelSiteTransfer(change: { operator: OperatorActor; transferId: string; reason: string }): Promise<OperatorSiteTransferResult<OperatorSiteTransferView>>;
  /** After a completed transfer: the source's custom domain points elsewhere, so what served it may go once the target published. */
  confirmSiteTransferDomainMoved(change: { operator: OperatorActor; authority: OperatorSiteTransferAuthority; transferId: string; domain: string }): Promise<OperatorSiteTransferResult<OperatorSiteTransferView>>;
  /** Feature `site_transfer_hook_events`: the hook event of a completed transfer (or one in its hooks step) for a repair run, signed when the deployment signs. */
  getSiteTransferHookEvent(ref: { operator: OperatorActor; transferId: string; decisions?: Record<string, 'source' | 'target'> }): Promise<OperatorSiteTransferResult<OperatorSiteTransferHookEvent>>;
  /** Feature `platform_storage_leftovers`: report what Organizations still keep in platform storage; with `apply`, remove the earlier copies that may go. */
  reviewPlatformStorageLeftovers(request: OperatorPlatformLeftoversRequest): Promise<OperatorPlatformLeftoversResult>;
  /** Feature `form_delivery_failures`: the forms that visitors could not send in the last seven days, as their browsers reported it. */
  listFormDeliveryFailures(request: OperatorFormDeliveryFailuresRequest): Promise<OperatorFormDeliveryFailuresResult>;
}

export const OPERATOR_API_METHOD_NAMES = [
  'describe', 'getDocument', 'getDocuments', 'listDocuments', 'commit',
  'listPeople', 'getPerson', 'updatePerson', 'revokePersonCredentials',
  'seedE2EPersonas', 'inspectE2EPersonas', 'runMigrationStep',
  'listSiteMembers', 'listOrganizationSiteMembers', 'listPersonSiteMemberships', 'readSiteMemberAudit',
  'updateSiteMember', 'removeSiteMember', 'revokeSiteMemberInvite',
  'readSiteDns', 'listSiteDnsRecords', 'readSiteDnsAudit', 'listSiteDnsAccess', 'listOrganizationSiteDns', 'changeSiteDnsRecord',
  'listSiteTransfers', 'getSiteTransfer', 'readSiteTransferInventory', 'proposeSiteTransfer', 'executeSiteTransfer', 'continueSiteTransfer', 'cancelSiteTransfer', 'confirmSiteTransferDomainMoved',
  'getSiteTransferHookEvent',
  'reviewPlatformStorageLeftovers',
  'listFormDeliveryFailures',
] as const satisfies ReadonlyArray<keyof OperatorApiMethods>;

export const MAX_PAGE = 500;
export const MAX_BATCH = 100;
export const MAX_COMMIT_DOCUMENTS = 100;

export type OperatorApiErrorCode =
  | 'invalid_request' | 'forbidden_path' | 'cross_scope_condition' | 'not_enabled' | 'not_found' | 'conflict';

export class OperatorApiError extends Error {
  constructor(readonly code: OperatorApiErrorCode, detail: string) {
    super(`operator_api/${code}: ${detail}`);
    this.name = 'OperatorApiError';
  }
}
