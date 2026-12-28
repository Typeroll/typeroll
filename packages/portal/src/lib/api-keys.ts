// Site-scoped API keys for the public REST API.
//
// Storage uses two docs per key, written together at create time:
//
//   1. organizations/{orgId}/sites/{siteId}/api_keys/{prefix}
//        Full SiteApiKey doc — used by the settings UI to list, revoke,
//        and show last-used metadata. Site-scoped so the UI's listDocs
//        is bounded to the current site.
//
//   2. api_key_lookup/{prefix}
//        Root-level reverse index — used by the public-API auth handler
//        to resolve a presented bearer token to its owning org+site
//        without a session. Carries the minimum needed to verify:
//        { orgId, siteId, key_hash, revoked_at? }.
//
// Why two: at auth time the route handler has siteId (URL param) and the
// token (header) but NOT orgId. Without the root lookup we'd have to scan
// every org. With it, auth is one direct getDoc.
//
// Atomicity: cross-doc writes aren't transactional in either backend; the
// fixtures store does per-doc atomic file replace, Firestore is per-doc.
// If the lookup write succeeds and the metadata write fails the key works
// but is invisible in UI; if the reverse, the key is visible but doesn't
// work. Both are fail-safe (either no access, or fully revocable from the
// UI on retry). Documented here so a future refactor doesn't try to be
// clever about ordering.
//
// Key format on the wire:
//   typeroll_live_<12-hex-prefix>_<48-hex-secret>
//
// Both parts are hex-encoded so the `_` separator parses unambiguously
// (base64url contains underscores in its alphabet and would collide).
// The fixed scheme/variant prefix lets us add typeroll_test_/typeroll_admin_
// variants later without breaking parsers, and the all-hex body makes
// leaked tokens trivially grep-able in logs.

import { identifyRequest, logSkipped } from './runtime/error-log';
import crypto from 'node:crypto';
import { paths } from '@typeroll/shared';
import { SITE_CAPABILITIES, type SiteApiKey, type SiteCapability } from '@typeroll/shared';
import { getStore } from './datastore';
import { accessDecisions } from './access-provider';
import { organizationMembership } from './organization-session';
import { accountAllowsDelegatedAccess } from './identity/account-standing';

const KEY_VARIANT = 'live';
const PREFIX_BYTES = 6;  // hex-encoded → 12 chars
const SECRET_BYTES = 24; // hex-encoded → 48 chars

export interface ApiKeyLookupEntry {
  id: string;          // = prefix (auto-injected by the store)
  org_id: string;
  /**
   * Site this key is scoped to. `null` for org-scoped keys that span every
   * site in the org (and shared-in sites — resolved at request time via the
   * sharing model). The auth helper branches on null vs. set to decide
   * whether to enforce `urlSiteId === site_id` at request time.
   */
  site_id: string | null;
  key_hash: string;
  revoked_at?: string;
  personal_user_id?: string;
  oauth_user_id?: string;
  oauth_created_at?: string;
  /** Personal API tokens: organizations the token may use (all when absent). */
  allowed_org_ids?: string[];
  /** Personal API tokens: reads only, whatever the person's role. */
  read_only?: boolean;
  /** Personal API tokens: optional end of validity (ISO time). */
  expires_at?: string;
  /**
   * A device signed in with the Typeroll app (lib/mobile-app.ts). Its key is
   * accepted only inside the app's own access tokens, never presented as is.
   */
  mobile_app?: boolean;
  /**
   * A device of the Typeroll app whose sign-in was approved but whose code is
   * not exchanged yet: the key works until this time (the code's lifetime).
   * Cleared when the app exchanges the code.
   */
  pending_until?: string | null;
  /**
   * Organization and site keys created while an external access provider decides access: the site
   * capabilities (publish, dns, forms) the key holds, which are those its creator held then. Unset: the
   * key's permission decides them (lib/site-authority.ts), as for every key created before.
   */
  capabilities?: SiteCapability[];
}

export interface NewKey {
  /** Full token including prefix. Shown to the user once. */
  token: string;
  /** Persisted doc id; the part the UI shows in the keys list. */
  prefix: string;
}

export interface ParsedKey {
  prefix: string;
  secret: string;
}

export function generateNewKey(): NewKey {
  const prefix = crypto.randomBytes(PREFIX_BYTES).toString('hex');
  const secret = crypto.randomBytes(SECRET_BYTES).toString('hex');
  return { token: `typeroll_${KEY_VARIANT}_${prefix}_${secret}`, prefix };
}

/**
 * Parse a `typeroll_live_<prefix>_<secret>` token. Returns null on any shape
 * deviation. The caller MUST treat null as "401 Unauthorized" without
 * leaking which part was off.
 */
export function parseKey(token: string | undefined | null): ParsedKey | null {
  if (!token) return null;
  const parts = token.split('_');
  if (parts.length !== 4) return null;
  const [scheme, variant, prefix, secret] = parts;
  if (scheme !== 'typeroll') return null;
  if (variant !== KEY_VARIANT) return null;
  if (!prefix || !secret) return null;
  return { prefix, secret };
}

export function hashSecret(secret: string): string {
  return crypto.createHash('sha256').update(secret).digest('hex');
}

/** Timing-safe equality of two hex strings of the same length. */
export function constantTimeHexEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
  } catch {
    return false;
  }
}

export interface CreateKeyArgs {
  orgId: string;
  /** `null` creates an org-scoped key spanning every site in the org. */
  siteId: string | null;
  name: string;
  createdBy: string;
  /**
   * Organization of the person minting the key. Keys are minted only by the
   * organization that owns them, so this defaults to `orgId`; it is recorded
   * so a key's provenance is explicit rather than inferred from an email.
   */
  createdByOrgId?: string;
  oauthUserId?: string;
  /** The site capabilities the key holds (ApiKeyLookupEntry.capabilities); omit for built-in access. */
  capabilities?: SiteCapability[] | null;
}

/** Stored key metadata. `created_by_org_id` is absent on keys minted before it was recorded. */
type StoredApiKey = SiteApiKey & { created_by_org_id?: string };

export interface CreateKeyResult {
  key: SiteApiKey;
  /** The plaintext token; shown to the user once. Never returned again. */
  token: string;
}

/**
 * Path for the metadata doc. Site-scoped keys live under the site so the
 * existing /settings/api-keys page lists them; org-scoped keys live under
 * the org so a future cross-site listing has a stable home.
 */
function metaPath(orgId: string, siteId: string | null, prefix: string): string {
  return siteId === null
    ? paths.orgApiKey(orgId, prefix)
    : paths.apiKey(orgId, siteId, prefix);
}

function metaCollectionPath(orgId: string, siteId: string | null): string {
  return siteId === null ? paths.orgApiKeys(orgId) : paths.apiKeys(orgId, siteId);
}

export async function createApiKey(args: CreateKeyArgs): Promise<CreateKeyResult> {
  const { token, prefix } = generateNewKey();
  const secret = parseKey(token)!.secret;
  const keyHash = hashSecret(secret);
  const createdAt = new Date().toISOString();

  const doc: StoredApiKey = {
    id: prefix,
    name: args.name.trim() || 'Untitled key',
    key_hash: keyHash,
    created_at: createdAt,
    created_by: args.createdBy,
    created_by_org_id: args.createdByOrgId ?? args.orgId,
  };
  const lookup: ApiKeyLookupEntry = {
    id: prefix,
    org_id: args.orgId,
    site_id: args.siteId,
    key_hash: keyHash,
    ...(args.oauthUserId ? { oauth_user_id: args.oauthUserId, oauth_created_at: createdAt } : {}),
    ...(args.capabilities ? { capabilities: SITE_CAPABILITIES.filter(capability => args.capabilities!.includes(capability)) } : {}),
  };

  // Write metadata first, lookup second. If metadata fails we never created
  // a working key (good — minimal blast radius). If lookup fails the key is
  // visible in UI but doesn't auth (user retries or revokes).
  const store = getStore();
  await store.setDoc(metaPath(args.orgId, args.siteId, prefix), doc);
  await store.setDoc(paths.apiKeyLookupEntry(prefix), lookup);

  return { key: doc, token };
}

/**
 * List API keys for a site OR for an org (siteId = null → org-scoped).
 * The two listings are kept separate so a site's settings page only sees
 * its own keys and the org-wide settings page only sees org-scoped keys.
 */
export async function listApiKeys(
  orgId: string,
  siteId: string | null,
): Promise<SiteApiKey[]> {
  const docs = await getStore().listDocs<SiteApiKey>(metaCollectionPath(orgId, siteId));
  // Newest first; revoked at the bottom.
  return docs.sort((a, b) => {
    if (!!a.revoked_at !== !!b.revoked_at) return a.revoked_at ? 1 : -1;
    return (b.created_at ?? '').localeCompare(a.created_at ?? '');
  });
}

/**
 * The only projection of a key that leaves the server. The hash stays
 * inside even though it is already a hash: no client needs it, and exposing
 * it offers nothing. Shared by the session routes and the public API.
 */
export function apiKeySummary(k: SiteApiKey) {
  return {
    id: k.id,
    name: k.name,
    created_at: k.created_at,
    created_by: k.created_by,
    last_used_at: k.last_used_at,
    last_used_ip: k.last_used_ip,
    revoked_at: k.revoked_at,
  };
}

/** apiKeySummary for a caller that reaches the site through a share: without
 * the owner organization's personal data (creator email, last client IP). */
export function apiKeyShareSummary(k: SiteApiKey) {
  const { created_by: _createdBy, last_used_ip: _lastUsedIp, ...rest } = apiKeySummary(k);
  return rest;
}

/** Validate the human label for a new key. Same rule for UI and API. */
export function parseApiKeyName(body: unknown): { name: string } | { error: string } {
  const raw = (body as { name?: unknown } | null)?.name;
  const name = typeof raw === 'string' ? raw.trim() : '';
  if (!name) return { error: 'name required' };
  if (name.length > 80) return { error: 'name too long (max 80 chars)' };
  return { name };
}

/** A key id as generateNewKey mints it. Anything else cannot name a key. */
export function isApiKeyPrefix(value: string | undefined): value is string {
  return typeof value === 'string' && /^[a-f0-9]{12}$/.test(value);
}

/** Create-response shape: metadata plus the plaintext token, exactly once. */
export function createdApiKeyResponse(result: CreateKeyResult) {
  return {
    key: {
      id: result.key.id,
      name: result.key.name,
      created_at: result.key.created_at,
      created_by: result.key.created_by,
    },
    token: result.token,
  };
}

/**
 * Revoke a key. Returns false when no key with this id exists in the given
 * scope (org + site, or org-scoped when siteId is null); true when it is
 * revoked now or was revoked already.
 */
export async function revokeApiKey(
  orgId: string,
  siteId: string | null,
  prefix: string,
): Promise<boolean> {
  const store = getStore();
  const existing = await store.getDoc<SiteApiKey>(metaPath(orgId, siteId, prefix));
  if (!existing) return false;
  if (existing.revoked_at) return true;
  const revokedAt = new Date().toISOString();
  // Mark both. Revoke the lookup FIRST so the key stops authing the moment
  // the user clicks revoke; the metadata write afterwards is just UI state.
  const lookup = await store.getDoc<ApiKeyLookupEntry>(paths.apiKeyLookupEntry(prefix));
  if (lookup) {
    await store.setDoc(paths.apiKeyLookupEntry(prefix), { ...lookup, revoked_at: revokedAt });
  }
  await store.setDoc(metaPath(orgId, siteId, prefix), { ...existing, revoked_at: revokedAt });
  // Preview links carry no key identity: end those of the key's site, or of
  // every site an organization key reaches, so links the key minted stop too.
  const { rotateOrganizationPreviewEpochs, rotateSitePreviewEpoch } = await import('./preview-signing');
  if (siteId) await rotateSitePreviewEpoch(orgId, siteId);
  else await rotateOrganizationPreviewEpochs(orgId);
  return true;
}

export interface VerifiedKey {
  orgId: string;
  /** `null` for org-scoped keys; caller is responsible for resolving
   *  `allowedSiteIds` from sites + shares when this happens. */
  siteId: string | null;
  prefix: string;
  /** Personal OAuth grants never confer an organization-wide API-key role. */
  personalUserId?: string;
  /** Limits a personal API token chose when it was created. */
  allowedOrgIds?: string[];
  readOnly?: boolean;
  /** A device signed in with the Typeroll app (ApiKeyLookupEntry.mobile_app). */
  mobileApp?: boolean;
  /** Organization and site keys: the site capabilities recorded at creation (ApiKeyLookupEntry.capabilities). */
  capabilities?: SiteCapability[];
}

/**
 * Verify a presented token. Pure data-layer function — Astro routes wrap
 * this in requireApiKey() (lib/api-auth.ts) for response shaping.
 *
 * Returns null on any failure mode (missing doc, revoked, bad secret).
 * Callers must NOT differentiate between failure reasons in the response
 * or they create a hash-existence oracle.
 *
 * On success the caller MAY narrow the result with an explicit site check
 * (URL siteId must equal returned siteId) — the route's "this token can
 * touch this site" decision is the caller's, not ours.
 */
export async function verifyApiToken(token: string): Promise<VerifiedKey | null> {
  const parsed = parseKey(token);
  // The prefix becomes a document path segment: only an id generateNewKey can
  // mint may reach the store.
  if (!parsed || !isApiKeyPrefix(parsed.prefix)) return null;
  const lookup = await getStore().getDoc<ApiKeyLookupEntry>(
    paths.apiKeyLookupEntry(parsed.prefix),
  );
  if (!lookup) return null;
  if (lookup.revoked_at) return null;
  if (!constantTimeHexEquals(lookup.key_hash, hashSecret(parsed.secret))) return null;
  identifyRequest({ key: parsed.prefix, ...(lookup.personal_user_id ? { user_id: lookup.personal_user_id } : {}) });
  if (lookup.personal_user_id) {
    // A connection has no fixed lifetime: it lasts until revoked, and the
    // checks below end it as soon as the person loses access.
    const createdAt = Date.parse(lookup.oauth_created_at || '');
    if (!Number.isFinite(createdAt)) return null;
    // Delegated credentials follow the person: a disabled account, revoked
    // credentials or an unconfirmed email address end access at once.
    if (!await accountAllowsDelegatedAccess(lookup.personal_user_id, createdAt)) return null;
    if (lookup.expires_at && Date.now() >= Date.parse(lookup.expires_at)) return null;
    // An approval of the Typeroll app whose code was never exchanged is no credential.
    if (lookup.pending_until && !(Date.now() < Date.parse(lookup.pending_until))) return null;
    void recordPersonalUse(lookup.personal_user_id, parsed.prefix);
    return { orgId: '', siteId: null, prefix: parsed.prefix, personalUserId: lookup.personal_user_id,
      ...(Array.isArray(lookup.allowed_org_ids) ? { allowedOrgIds: lookup.allowed_org_ids } : {}),
      ...(lookup.read_only ? { readOnly: true } : {}),
      ...(lookup.mobile_app ? { mobileApp: true } : {}) };
  }
  if (lookup.oauth_user_id) {
    const member = await organizationMembership(lookup.oauth_user_id, lookup.org_id);
    const createdAt = Date.parse(lookup.oauth_created_at || '');
    if (!Number.isFinite(createdAt)) return null;
    if (!member || !['owner', 'admin'].includes(member.role)) return null;
    if (!await accountAllowsDelegatedAccess(lookup.oauth_user_id, createdAt)) return null;
  }
  return { orgId: lookup.org_id, siteId: lookup.site_id, prefix: parsed.prefix,
    ...(Array.isArray(lookup.capabilities) ? { capabilities: SITE_CAPABILITIES.filter(capability => lookup.capabilities!.includes(capability)) } : {}) };
}

/**
 * Best-effort update of last_used_at / last_used_ip after a successful
 * request. Failure here must not affect the caller — the response is
 * already sent, we just lose one row of telemetry. Updates the
 * metadata doc (site or org collection per the key's scope), not the
 * root lookup (which only carries auth-critical fields).
 */
export async function recordKeyUse(
  orgId: string,
  siteId: string | null,
  prefix: string,
  ip?: string,
): Promise<void> {
  // A personal connection has no organization and no key metadata document
  // (recordPersonalUse covers it); `organizations//…` is not a document path.
  if (!orgId) return;
  try {
    const store = getStore();
    const existing = await store.getDoc<SiteApiKey>(metaPath(orgId, siteId, prefix));
    if (!existing) return;
    await store.setDoc(metaPath(orgId, siteId, prefix), {
      ...existing,
      last_used_at: new Date().toISOString(),
      ...(ip ? { last_used_ip: ip } : {}),
    });
  } catch (error) {
    logSkipped('api-keys/recordKeyUse/getStore', error);
    /* swallow */
  }
}

/** Email addresses of the Organization's people, as access decides them (Core's members or an external provider's). */
async function memberEmails(orgId: string): Promise<Set<string>> {
  const people = await accessDecisions().organizationPeople(orgId);
  return new Set(people.map((person) => String(person.email ?? '').trim().toLowerCase()).filter(Boolean));
}

/**
 * Whether a site-scoped key of `orgId` was minted by someone outside that
 * organization. Before minting was restricted to the owning organization, an
 * administrator of a share recipient could mint a site key, stored under the
 * owner like any other. Such a key must not perform owner-only actions.
 *
 * New keys record the minting organization. A key minted before that is
 * attributed by its creator's email: unless a current member of the owning
 * organization has that email, the key is treated as minted outside it.
 * Missing metadata fails closed.
 */
export async function apiKeyCreatedOutsideOwner(orgId: string, siteId: string, prefix: string): Promise<boolean> {
  const key = await getStore().getDoc<StoredApiKey>(metaPath(orgId, siteId, prefix));
  if (!key) return true;
  if (key.created_by_org_id) return key.created_by_org_id !== orgId;
  const creator = String(key.created_by ?? '').trim().toLowerCase();
  return !creator || !(await memberEmails(orgId)).has(creator);
}

/**
 * Revoke the site keys a share recipient minted through its share, when that
 * share is revoked or loses `admin`. A key minted with the recorded
 * organization is matched on it; an older key is matched when its creator's
 * email belongs to a member of the recipient organization and to no member of
 * the owning organization. Returns the revoked key ids.
 */
export async function revokeSiteKeysMintedByOrg(
  ownerOrgId: string,
  siteId: string,
  recipientOrgId: string,
): Promise<string[]> {
  const keys = (await getStore().listDocs<StoredApiKey>(paths.apiKeys(ownerOrgId, siteId)))
    .filter((key) => !key.revoked_at);
  if (keys.length === 0) return [];
  const legacy = keys.some((key) => !key.created_by_org_id);
  const [recipientEmails, ownerEmails] = legacy
    ? await Promise.all([memberEmails(recipientOrgId), memberEmails(ownerOrgId)])
    : [new Set<string>(), new Set<string>()];
  const revoked: string[] = [];
  for (const key of keys) {
    const creator = String(key.created_by ?? '').trim().toLowerCase();
    const mintedByRecipient = key.created_by_org_id
      ? key.created_by_org_id === recipientOrgId
      : Boolean(creator) && recipientEmails.has(creator) && !ownerEmails.has(creator);
    if (mintedByRecipient && await revokeApiKey(ownerOrgId, siteId, key.id)) revoked.push(key.id);
  }
  return revoked;
}

/**
 * Creating a key (or any other new secret) happens only in the portal: the
 * token is shown once there and never passes through an agent conversation,
 * MCP transcript or tool log. The API and MCP can list and revoke keys.
 */
export const CREATE_KEY_IN_PORTAL = 'API keys are created in the portal (Site settings → API keys, or Organization settings → API keys), so a new key is shown only to the person creating it and never lands in an agent conversation or log. Listing and revoking keys work through the API and MCP.';


/**
 * The portal page with the form for a new key open. An organization link names its organization, because the page
 * creates keys for the one the person has open: another one is refused there instead of getting the key.
 */
export function createKeyUrl(origin: string, target: { orgId: string; siteId?: string }): string {
  const url = new URL(target.siteId ? `/app/sites/${encodeURIComponent(target.siteId)}/settings/api-keys` : '/app/settings/api-keys', origin);
  url.searchParams.set('new', '1');
  if (!target.siteId) url.searchParams.set('org', target.orgId);
  return url.href;
}

/** The name suggested by a link to the form; null when the form is not asked for. */
export function suggestedKeyName(url: URL): string | null {
  return url.searchParams.get('new') === '1' ? (url.searchParams.get('name') ?? '').replace(/\s+/g, ' ').trim().slice(0, 80) : null;
}

const personalConnectionsPath = (userId: string) => `personal_connections/${encodeURIComponent(userId)}/connections`;

/** A connection belongs to a person, never to their currently selected organization. */
export interface PersonalTokenLimits { allowed_org_ids?: string[]; read_only?: boolean; expires_at?: string }

export async function createPersonalConnection(userId: string, name: string, kind: 'oauth' | 'api_token' = 'oauth', limits: PersonalTokenLimits = {}): Promise<NewKey> {
  const key = generateNewKey();
  const createdAt = new Date().toISOString();
  const store = getStore();
  const stored = {
    ...(limits.allowed_org_ids ? { allowed_org_ids: limits.allowed_org_ids } : {}),
    ...(limits.read_only ? { read_only: true } : {}),
    ...(limits.expires_at ? { expires_at: limits.expires_at } : {}),
  };
  await store.createDocIfMissing(`personal_connections/${encodeURIComponent(userId)}`, { schema_version: 1 });
  await store.setDoc(`${personalConnectionsPath(userId)}/${key.prefix}`, {
    name: name.slice(0, 80), created_at: createdAt, ...(kind === 'api_token' ? { kind } : {}), ...stored,
  });
  await store.setDoc(paths.apiKeyLookupEntry(key.prefix), {
    org_id: '', site_id: null, personal_user_id: userId,
    key_hash: hashSecret(parseKey(key.token)!.secret), oauth_created_at: createdAt, ...stored,
  });
  return key;
}

const personalUseWritten = new Map<string, number>();

/** Last use of a personal connection or token, written at most every five minutes per instance. */
async function recordPersonalUse(userId: string, prefix: string): Promise<void> {
  const now = Date.now();
  if (now - (personalUseWritten.get(prefix) ?? 0) < 5 * 60_000) return;
  personalUseWritten.set(prefix, now);
  try { await getStore().updateDoc(`${personalConnectionsPath(userId)}/${prefix}`, { last_used_at: new Date(now).toISOString() }); } catch (error) { logSkipped('api-keys/recordPersonalUse/updateDoc', error); /* telemetry only */ }
}

/** A stored personal connection: an AI connection (no `kind`), an API token or a device of the Typeroll app. */
export type PersonalConnection = {
  id: string; name: string; created_at: string; revoked_at?: string; kind?: 'api_token' | 'mobile_app'; last_used_at?: string;
} & PersonalTokenLimits & Partial<MobileDeviceRecord>;

export async function listPersonalConnections(userId: string): Promise<PersonalConnection[]> {
  return getStore().listDocs<Omit<PersonalConnection, 'id'>>(personalConnectionsPath(userId));
}

// ─── Devices of the Typeroll app (lib/mobile-app.ts) ─────────────────────

/** What a device's connection records besides its name. */
export interface MobileDeviceRecord {
  /** deviceHash() of the id the app sent; never the id itself. */
  device_hash: string;
  platform?: 'ios' | 'android';
  /**
   * Set from the approval until the app exchanges its code. A pending device
   * is not listed and its key stops at this time (the lookup entry carries
   * the same time); its record is revoked at the person's next sign-in on a
   * device.
   */
  pending_until?: string | null;
  /**
   * The identity provider's session (`sid`) of the browser sign-in that approved the device, when it had one.
   * Kept on the device, so it is found also after that browser session is gone. Used only when the provider
   * ends that session as an app session (identity/oidc-logout.ts). Never shown.
   */
  oidc_sid?: string;
}

/** Which connection is the one sign-in of a device (`hash`): claimed atomically when the app exchanges its code. */
const deviceSlotPath = (userId: string, hash: string) => `personal_connections/${encodeURIComponent(userId)}/devices/${hash}`;
interface DeviceSlot { connection_id: string; claimed_at: string }

/**
 * The connection of a device being signed in, created when the person
 * approves. It has no limits: the app has exactly the person's own access.
 */
export async function createMobileDevice(userId: string, device: { hash: string; name: string; platform?: 'ios' | 'android' | null; oidcSid?: string | null }, pendingMs: number): Promise<NewKey> {
  const key = generateNewKey();
  const now = Date.now();
  const createdAt = new Date(now).toISOString();
  const pendingUntil = new Date(now + pendingMs).toISOString();
  const store = getStore();
  // Approvals that were never completed leave nothing behind.
  for (const stale of await listPersonalConnections(userId)) {
    if (stale.kind === 'mobile_app' && !stale.revoked_at && stale.pending_until && Date.parse(stale.pending_until) <= now) await revokePersonalConnection(userId, stale.id);
  }
  await store.createDocIfMissing(`personal_connections/${encodeURIComponent(userId)}`, { schema_version: 1 });
  await store.setDoc(`${personalConnectionsPath(userId)}/${key.prefix}`, {
    name: device.name.slice(0, 80), created_at: createdAt, kind: 'mobile_app', device_hash: device.hash,
    ...(device.platform ? { platform: device.platform } : {}),
    ...(device.oidcSid ? { oidc_sid: device.oidcSid.slice(0, 512) } : {}),
    pending_until: pendingUntil,
  });
  await store.setDoc(paths.apiKeyLookupEntry(key.prefix), {
    org_id: '', site_id: null, personal_user_id: userId, mobile_app: true,
    key_hash: hashSecret(parseKey(key.token)!.secret), oauth_created_at: createdAt, pending_until: pendingUntil,
  });
  return key;
}

const deviceLastSeen = (device: PersonalConnection) => device.last_used_at || device.created_at || '';

/** The person's signed-in devices, most recently used first. */
export async function listMobileDevices(userId: string): Promise<PersonalConnection[]> {
  return (await listPersonalConnections(userId))
    .filter(entry => entry.kind === 'mobile_app' && !entry.revoked_at && !entry.pending_until)
    .sort((a, b) => deviceLastSeen(b).localeCompare(deviceLastSeen(a)));
}

/**
 * The app exchanged its code: the device is signed in. Its earlier sign-in
 * from the same device ends, and beyond `limit` devices the ones used longest
 * ago are signed out. Returns the device, or null when it is not a pending
 * device of this person or another sign-in of the same device took its place
 * meanwhile; the caller then revokes the connection.
 *
 * Exactly one sign-in of a device survives, also when two codes for it are
 * exchanged at the same moment: each exchange claims the device's slot with a
 * conditional write and signs out the connection it took the slot from. The
 * last claim is the device; an exchange that finds the slot taken from it
 * before it finished answers null, never tokens that are already dead.
 */
export async function activateMobileDevice(userId: string, prefix: string, limit: number): Promise<PersonalConnection | null> {
  const store = getStore();
  const path = `${personalConnectionsPath(userId)}/${prefix}`;
  const device = await store.getDoc<Omit<PersonalConnection, 'id'>>(path);
  if (!device || device.kind !== 'mobile_app' || device.revoked_at || !device.device_hash || !device.pending_until) return null;
  const slot = deviceSlotPath(userId, device.device_hash);
  let previous: string | null | undefined;
  for (let attempt = 0; attempt < 8 && previous === undefined; attempt++) {
    const current = await store.getDoc<DeviceSlot>(slot);
    if (await store.compareAndReplaceDoc(slot, current, { connection_id: prefix, claimed_at: new Date().toISOString() } satisfies DeviceSlot)) {
      previous = current?.connection_id ?? null;
    }
  }
  if (previous === undefined) return null;
  if (previous && previous !== prefix) await revokePersonalConnection(userId, previous);
  // Conditional, so a sign-out that came meanwhile is never undone.
  const lastUsedAt = new Date().toISOString();
  const lookup = await store.compareAndUpdateDoc<ApiKeyLookupEntry>(paths.apiKeyLookupEntry(prefix), entry => !entry.revoked_at && entry.personal_user_id === userId, { pending_until: null });
  const active = lookup && await store.compareAndUpdateDoc<Omit<PersonalConnection, 'id'>>(path, entry => !entry.revoked_at, { pending_until: null, last_used_at: lastUsedAt });
  if (!active) return null;
  // Most recently used first: what is beyond the limit is at the end.
  const others = (await listMobileDevices(userId)).filter(entry => entry.id !== prefix && entry.id !== previous);
  // The same device signed in before its slot existed: those sign-ins end too. Only completed ones, so that two
  // exchanges at the same moment never end each other (the slot decides between them, below).
  // Never the one holding the slot now: a completed sign-in of this device that is not `previous` claimed the slot
  // after this exchange did, so it, or whoever took the slot from it, is the device.
  const holder = (await store.getDoc<DeviceSlot>(slot))?.connection_id;
  if (holder !== prefix) return null;
  const sameDevice = others.filter(entry => entry.device_hash === device.device_hash);
  for (const entry of sameDevice) await revokePersonalConnection(userId, entry.id);
  const kept = others.filter(entry => entry.device_hash !== device.device_hash);
  for (const entry of kept.slice(Math.max(0, limit - 1))) await revokePersonalConnection(userId, entry.id);
  // Another exchange for the same device claimed the slot meanwhile: that one is the device.
  if ((await store.getDoc<DeviceSlot>(slot))?.connection_id !== prefix) return null;
  return { ...active, id: prefix };
}

/** Sign out every device of the person, approvals not completed yet included. Returns how many ended. */
export async function revokeMobileDevices(userId: string, only?: { oidcSid: string }): Promise<number> {
  // `only`: the devices approved in that provider session, by an exact match; a device that recorded none stays.
  const devices = (await listPersonalConnections(userId)).filter(entry => entry.kind === 'mobile_app' && !entry.revoked_at && (!only || (!!only.oidcSid && entry.oidc_sid === only.oidcSid)));
  for (const device of devices) await revokePersonalConnection(userId, device.id);
  return devices.length;
}

export async function revokePersonalConnection(userId: string, prefix: string): Promise<boolean> {
  if (!isApiKeyPrefix(prefix)) return false;
  const store = getStore();
  const lookup = await store.getDoc<ApiKeyLookupEntry>(paths.apiKeyLookupEntry(prefix));
  if (!lookup || lookup.personal_user_id !== userId) return false;
  const revokedAt = lookup.revoked_at || new Date().toISOString();
  await store.setDoc(paths.apiKeyLookupEntry(prefix), { ...lookup, revoked_at: revokedAt });
  const path = `${personalConnectionsPath(userId)}/${prefix}`;
  const metadata = await store.getDoc(path);
  if (metadata) await store.setDoc(path, { ...metadata, revoked_at: revokedAt });
  return true;
}

export async function revokeVerifiedConnection(key: VerifiedKey): Promise<boolean> {
  return key.personalUserId
    ? revokePersonalConnection(key.personalUserId, key.prefix)
    : revokeApiKey(key.orgId, key.siteId, key.prefix);
}
