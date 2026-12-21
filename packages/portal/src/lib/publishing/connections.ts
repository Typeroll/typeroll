import { randomUUID } from 'node:crypto';
import { getDocuments, getStore } from '../datastore';
import { decryptSecret, encryptSecret } from '../secret-crypto';

export class ConnectionError extends Error {
  /** `details` is returned beside the message to the person who made the request; never secrets. */
  constructor(message: string, public status = 400, public code?: string, public details?: Record<string, unknown>) { super(message); }
}

/** Structured facts a failure carries beside its message; small values only, never secrets or long lists. */
const FAILURE_DETAIL_KEYS = ['host', 'zone', 'records', 'reason', 'cutover', 'count', 'dns_mode', 'missing_scopes', 'permission_update'] as const;

/** next_step, retry_after_fix and details of a ConnectionError, when it names them (see ConnectionError.details). */
export function connectionErrorGuidance(error: ConnectionError) {
  const source = error.details ?? {};
  const details = Object.fromEntries(FAILURE_DETAIL_KEYS.filter(key => source[key] !== undefined).map(key => [key, source[key]]));
  return { ...(typeof source.next_step === 'string' && source.next_step ? { next_step: source.next_step } : {}),
    ...(typeof source.retry_after_fix === 'boolean' ? { retry_after_fix: source.retry_after_fix } : {}),
    ...(Object.keys(details).length ? { details } : {}) };
}

export type Provider = 'github' | 'cloudflare';
export interface Connection {
  revision: string;
  status: 'connected' | 'disconnected';
  connected_at?: string;
  /** When this Organization first connected its current GitHub account; kept across reconnects of the same account. */
  first_connected_at?: string;
  connected_by?: string;
  github?: { app_id: string; installation_id: string; account_id: string; owner: string; account_type?: 'Organization' | 'User' };
  cloudflare?: { account_id: string; account_name: string; bucket: string; endpoint: string; public_base_url?: string; public_bucket?: string };
  encrypted_credentials?: string | null;
  github_authorization_required?: boolean;
  auth_method?: 'api_token' | 'oauth';
  media_ready?: boolean;
  /** An exchanging marker cannot be stolen after expiry: the remote token may have rotated. */
  refresh_lease?: { id: string; expires_at: number; phase?: 'exchanging'; wait_until?: number } | null;
}

function segment(value: string): string {
  if (!value || /[/\\\x00-\x1f]/.test(value) || value === '.' || value === '..') throw new ConnectionError('Invalid connection identity');
  return value;
}

export function connectionPath(orgId: string, provider: Provider, groupId = 'default'): string {
  if (groupId !== 'default') {
    if (provider !== 'cloudflare') throw new ConnectionError('Only hosting connections belong to groups');
    return `organizations/${segment(orgId)}/hosting_groups/${segment(groupId)}/publishing_connections/cloudflare`;
  }
  return `organizations/${segment(orgId)}/publishing_connections/${provider}`;
}

export async function getConnection(orgId: string, provider: Provider, groupId = 'default'): Promise<Connection> {
  const path = connectionPath(orgId, provider, groupId);
  // Read first: the record nearly always exists, and a media import looks it
  // up several times, so the creating transaction runs only for a new organization.
  const existing = await getStore().getDoc<Connection>(path);
  if (existing) return existing;
  await getStore().createDocIfMissing(path, { status: 'disconnected', revision: randomUUID() });
  return (await getStore().getDoc<Connection>(path))!;
}

/** Only this projection may leave the server. Never serialize a stored record. */
export function connectionSummary(connection: Connection) {
  return {
    status: connection.status, revision: connection.revision,
    connected_at: connection.connected_at ?? null,
    github: connection.github ? {
      app_id: connection.github.app_id, installation_id: connection.github.installation_id,
      account_id: connection.github.account_id, owner: connection.github.owner,
      account_type: connection.github.account_type ?? 'Organization',
      repository_creation_state: connection.github.account_type === 'User' && (!connection.encrypted_credentials || connection.github_authorization_required) ? 'reconnect_required' : 'ready',
    } : null,
    cloudflare: connection.cloudflare ? {
      account_id: connection.cloudflare.account_id, account_name: connection.cloudflare.account_name,
      bucket: connection.cloudflare.bucket, endpoint: connection.cloudflare.endpoint,
      public_base_url: connection.cloudflare.public_base_url ?? null,
      public_bucket: connection.cloudflare.public_bucket ?? null,
    } : null,
    credentials_saved: connection.status === 'connected' && Boolean(connection.encrypted_credentials),
    auth_method: connection.auth_method ?? 'api_token',
    media_ready: connection.status === 'connected' && Boolean(connection.encrypted_credentials && connection.cloudflare?.bucket && connection.cloudflare.public_bucket) && connection.media_ready === true,
  };
}

export function sealCredentials(orgId: string, provider: Provider, credentials: unknown, groupId = 'default'): string {
  return encryptSecret(JSON.stringify({ org_id: orgId, provider, credentials, hosting_group_id: groupId }));
}

export function openCredentials<T>(orgId: string, provider: Provider, encrypted: string, groupId = 'default'): T {
  try {
    const payload = JSON.parse(decryptSecret(encrypted));
    if (payload.org_id !== orgId || payload.provider !== provider || (payload.hosting_group_id ?? 'default') !== groupId) throw new Error();
    return payload.credentials as T;
  } catch { throw new ConnectionError('Stored publishing credentials could not be opened', 503); }
}

/**
 * GitHub claims survive disconnects: moving an account between tenants is an explicit transfer. Cloudflare
 * accounts may be shared between Organizations; see cloudflare-account-claims.ts.
 */
export async function claimAccount(orgId: string, provider: Provider, accountId: string): Promise<void> {
  const path = `publishing_account_claims/${provider}-${segment(accountId)}`;
  const claimed = () => new ConnectionError('This account is already connected to another Typeroll organization', 409, 'claimed_by_other_organization');
  // A connection saved before claims existed still holds its account. Until every such connection has a claim,
  // an unclaimed account is not claimed here: githubAccountHolder names its holder or asks to try again.
  if (provider === 'github') {
    const holder = await githubAccountHolder(accountId, orgId);
    if (holder && holder !== orgId) throw claimed();
  }
  await getStore().createDocIfMissing(path, { org_id: orgId, claimed_at: new Date().toISOString() });
  const claim = await getStore().getDoc<{ org_id: string }>(path);
  if (claim?.org_id !== orgId) throw claimed();
}

export const githubClaimPath = (accountId: string) => `publishing_account_claims/github-${segment(accountId)}`;
/**
 * Progress of giving every GitHub connection saved before claims existed a claim: `scan`, then `decide`, then
 * `complete`. Never removed. A document with `completed_at` and no `phase` is a completed run of an earlier release.
 */
export const GITHUB_CLAIMS_BACKFILL_PATH = 'publishing_account_claims/_github_connections_backfill_v1';
/** Per account: one document per Organization whose saved connection names it, found by the scan. */
export const GITHUB_CLAIM_CANDIDATES = 'publishing_account_claim_candidates';
/**
 * Accounts that more than one Organization holds: saved connections in several Organizations, or a claim held by
 * another Organization than the one whose connection names the account. Read-only evidence for an operator; nothing
 * is moved automatically. Readable through the operator API.
 */
export const GITHUB_CLAIM_CONFLICTS = 'publishing_account_claim_conflicts';
export const githubClaimConflictPath = (accountId: string) => `${GITHUB_CLAIM_CONFLICTS}/github-${segment(accountId)}`;
const candidatePath = (accountId: string) => `${GITHUB_CLAIM_CANDIDATES}/github-${segment(accountId)}`;
const candidateOrganizations = (accountId: string) => `${candidatePath(accountId)}/organizations`;
const SCAN_PAGE = 200;
const DECIDE_PAGE = 100;
const BACKFILL_LEASE_MS = 60_000;
/** Steps a request runs when it finds the backfill unfinished; the scheduled sweep runs more. */
export const GITHUB_BACKFILL_REQUEST_STEPS = 2;
export const GITHUB_BACKFILL_SCHEDULED_STEPS = 50;

export interface GithubClaimsBackfill {
  phase?: 'scan' | 'decide' | 'complete';
  /** The last Organization (scan) or account (decide) handled. */
  cursor?: string;
  /** Only the request holding an unexpired lease advances the backfill. */
  lease?: { id: string; expires_at: number } | null;
  started_at?: string;
  completed_at?: string;
  organizations?: number;
  accounts?: number;
  conflicts?: number;
}
interface ClaimCandidate { org_id: string; status: 'connected' | 'disconnected'; connected_at: string | null; first_connected_at: string | null }
export interface GithubClaimConflict {
  provider: 'github';
  account_id: string;
  /** The Organization the claim names now. It keeps the account until an operator moves it. */
  claim_holder: string | null;
  organizations: ClaimCandidate[];
  detected_at: string;
}

const backfillComplete = (state: GithubClaimsBackfill | null) => Boolean(state && (state.phase === 'complete' || (!state.phase && state.completed_at)));
const validOrgId = (id: string) => { try { segment(id); return true; } catch { return false; } };
const numericAccount = (value: unknown): value is string => typeof value === 'string' && /^\d{1,20}$/.test(value);

/**
 * Which of several Organizations that saved the same account before claims existed keeps it: a connected one,
 * then the earliest known connection (`first_connected_at`, written since this release; older connections only
 * know their latest `connected_at`), then the lower Organization id.
 */
function byClaimPrecedence(a: ClaimCandidate, b: ClaimCandidate): number {
  if ((a.status === 'connected') !== (b.status === 'connected')) return a.status === 'connected' ? -1 : 1;
  const at = (candidate: ClaimCandidate) => candidate.first_connected_at ?? candidate.connected_at ?? '￿';
  if (at(a) !== at(b)) return at(a) < at(b) ? -1 : 1;
  return a.org_id < b.org_id ? -1 : a.org_id > b.org_id ? 1 : 0;
}

/**
 * The Typeroll Organization that holds a GitHub account, or null. Any Organization's saved GitHub connection,
 * connected or disconnected, holds its account, including connections saved before claims were written.
 *
 * While the backfill of those older connections is unfinished, an account without a claim is held by any other
 * Organization the scan has found so far. Otherwise its holder is not known yet, and this throws
 * `account_check_pending` (retry shortly) instead of guessing; claimed accounts and other providers are unaffected.
 * `orgId` is the Organization asking: its own saved connection does not make the account held by someone else.
 */
export async function githubAccountHolder(accountId: string, orgId?: string): Promise<string | null> {
  const store = getStore();
  const path = githubClaimPath(accountId);
  const claimHolder = async () => { const claim = await store.getDoc<{ org_id?: unknown }>(path); return typeof claim?.org_id === 'string' ? claim.org_id : null; };
  const claimed = await claimHolder();
  if (claimed) return claimed;
  const complete = await advanceGithubClaimsBackfill(GITHUB_BACKFILL_REQUEST_STEPS);
  const after = await claimHolder();
  if (after || complete) return after;
  const found = (await store.listDocs<ClaimCandidate>(candidateOrganizations(accountId), { limit: 1000 }))
    .filter(candidate => candidate.org_id !== orgId).sort(byClaimPrecedence);
  if (found.length) return found[0].org_id;
  throw new ConnectionError('Typeroll is still checking which organization uses this GitHub account. Try again in a minute.', 503, 'account_check_pending');
}

/**
 * Claims exist only for GitHub connections saved after claims were introduced. This gives every Organization's
 * saved GitHub connection a claim, in bounded steps that resume where the last one stopped: `scan` pages through
 * the Organizations and records which ones name each account, then `decide` writes one claim per account by
 * byClaimPrecedence and records conflicts. An existing claim is never replaced and nothing is transferred.
 * A lease lets one request at a time advance it; requests and the scheduled sweep both do. Returns whether the
 * backfill is complete. No promise is shared between requests (Workers forbid cross-request I/O).
 */
export async function advanceGithubClaimsBackfill(steps = GITHUB_BACKFILL_REQUEST_STEPS): Promise<boolean> {
  const store = getStore();
  const initial = await store.getDoc<GithubClaimsBackfill>(GITHUB_CLAIMS_BACKFILL_PATH);
  if (backfillComplete(initial)) return true;
  if (!initial) {
    await store.createDocIfMissing(GITHUB_CLAIMS_BACKFILL_PATH, { phase: 'scan', cursor: '', lease: null, started_at: new Date().toISOString(),
      organizations: 0, accounts: 0, conflicts: 0 } satisfies GithubClaimsBackfill);
  }
  const id = randomUUID();
  const lease = () => ({ id, expires_at: Date.now() + BACKFILL_LEASE_MS });
  const held = await store.compareAndUpdateDoc<GithubClaimsBackfill>(GITHUB_CLAIMS_BACKFILL_PATH,
    state => !backfillComplete(state) && (!state.lease || state.lease.expires_at <= Date.now()), { lease: lease() });
  // Another request is advancing it, or it just completed.
  if (!held) return backfillComplete(await store.getDoc<GithubClaimsBackfill>(GITHUB_CLAIMS_BACKFILL_PATH));
  let state: GithubClaimsBackfill = { ...held, phase: held.phase ?? 'scan' };
  try {
    for (let step = 0; step < steps && state.phase !== 'complete'; step++) {
      const next = state.phase === 'decide' ? await decideGithubClaims(state) : await scanGithubConnections(state);
      // Only the lease holder records progress; a run whose lease expired stops, and the next one repeats its step.
      if (!await store.compareAndUpdateDoc<GithubClaimsBackfill>(GITHUB_CLAIMS_BACKFILL_PATH, value => value.lease?.id === id, { ...next, lease: lease() })) return false;
      state = { ...state, ...next };
    }
  } finally {
    await store.compareAndUpdateDoc<GithubClaimsBackfill>(GITHUB_CLAIMS_BACKFILL_PATH, value => value.lease?.id === id, { lease: null });
  }
  return state.phase === 'complete';
}

/** One page of Organizations: record each saved GitHub connection as a candidate for its account. Idempotent. */
async function scanGithubConnections(state: GithubClaimsBackfill): Promise<Partial<GithubClaimsBackfill>> {
  const store = getStore();
  const page = await store.listDocs<{ id: string }>('organizations', { startAfterId: state.cursor ?? '', limit: SCAN_PAGE });
  const ids = page.map(org => org.id).filter(validOrgId);
  const connections = await getDocuments<Connection>(ids.map(id => connectionPath(id, 'github')));
  for (const [index, connection] of connections.entries()) {
    const accountId = connection?.github?.account_id;
    if (!numericAccount(accountId)) continue;
    await store.createDocIfMissing(candidatePath(accountId), { provider: 'github', account_id: accountId });
    await store.setDoc(`${candidateOrganizations(accountId)}/${ids[index]}`, { org_id: ids[index], status: connection!.status === 'connected' ? 'connected' : 'disconnected',
      connected_at: connection!.connected_at ?? null, first_connected_at: connection!.first_connected_at ?? null } satisfies ClaimCandidate);
  }
  const organizations = (state.organizations ?? 0) + page.length;
  return page.length < SCAN_PAGE ? { phase: 'decide', cursor: '', organizations } : { cursor: page[page.length - 1].id, organizations };
}

/** One page of accounts: claim each for its first candidate unless claimed already, and record conflicts. Idempotent. */
async function decideGithubClaims(state: GithubClaimsBackfill): Promise<Partial<GithubClaimsBackfill>> {
  const store = getStore();
  const page = await store.listDocs<{ account_id?: unknown }>(GITHUB_CLAIM_CANDIDATES, { startAfterId: state.cursor ?? '', limit: DECIDE_PAGE });
  let accounts = state.accounts ?? 0, conflicts = state.conflicts ?? 0;
  const now = new Date().toISOString();
  for (const entry of page) {
    if (!numericAccount(entry.account_id)) continue;
    const accountId = entry.account_id;
    const candidates = (await store.listDocs<ClaimCandidate>(candidateOrganizations(accountId), { limit: 1000 })).sort(byClaimPrecedence);
    if (!candidates.length) continue;
    accounts++;
    const path = githubClaimPath(accountId);
    await store.createDocIfMissing(path, { org_id: candidates[0].org_id, backfilled_at: now });
    const holder = (await store.getDoc<{ org_id?: unknown }>(path))?.org_id;
    const claimHolder = typeof holder === 'string' ? holder : null;
    const holders = new Set([...candidates.map(candidate => candidate.org_id), ...(claimHolder ? [claimHolder] : [])]);
    if (holders.size > 1) {
      conflicts++;
      await store.setDoc(githubClaimConflictPath(accountId), { provider: 'github', account_id: accountId, claim_holder: claimHolder,
        organizations: candidates.map(({ org_id, status, connected_at, first_connected_at }) => ({ org_id, status, connected_at, first_connected_at })),
        detected_at: now } satisfies GithubClaimConflict);
    }
  }
  return page.length < DECIDE_PAGE ? { phase: 'complete', cursor: '', completed_at: now, accounts, conflicts }
    : { cursor: page[page.length - 1].id, accounts, conflicts };
}

export async function saveConnection(orgId: string, provider: Provider, revision: string, data: Partial<Connection>, groupId = 'default'): Promise<void> {
  const changed = await getStore().compareAndUpdateDoc<Connection>(connectionPath(orgId, provider, groupId),
    // Metadata/media updates must not invalidate an in-flight rotating grant.
    // Disconnect and a fresh authorization explicitly replace that grant.
    (current) => current.revision === revision && (!current.refresh_lease || data.refresh_lease === null),
    { ...data, revision: randomUUID() });
  if (!changed) throw new ConnectionError('The connection changed. Reload the page and try again.', 409);
}

export async function disconnect(orgId: string, provider: Provider, revision: string, groupId = 'default'): Promise<void> {
  const before = provider === 'cloudflare' ? await getConnection(orgId, provider, groupId) : null;
  await saveConnection(orgId, provider, revision, { status: 'disconnected', encrypted_credentials: null, refresh_lease: null }, groupId);
  // Only this Hosting Group stops using the account. Other Organizations and Hosting Groups keep their membership.
  const accountId = before?.status === 'connected' ? before.cloudflare?.account_id : undefined;
  if (accountId) await (await import('./cloudflare-account-claims')).leaveCloudflareAccount(orgId, accountId, groupId);
}
