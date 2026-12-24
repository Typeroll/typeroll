import crypto from 'node:crypto';
import {
  EXTENSION_RUNTIME_VERSION,
  isRuntimeCompatible,
  paths,
  validateExtensionManifest,
  extensionRecordTypeChanges,
  type ExtensionInstallation,
  type Extension,
  type ExtensionAuditEvent,
  type ExtensionCatalogEntry,
  type ExtensionIdReservation,
  type ExtensionManifest,
  type ExtensionScope,
  type ExtensionVersion,
  type Form,
  type InstallationCredential,
  type SiteCapability,
} from '@typeroll/shared';
import { getStore, generateDocId } from '../datastore';
import { saveExtensionPublicConfig, versionedExtensionInstallation } from './version-config';
import { buildExtensionConfig } from './config';
import { provisionExtensionBlocks } from './provision';
import { isForwardRelease, requiresExplicitActivation, resolveExtensionVersion } from './resolution';
import { isTrustedAppDeveloper } from './trusted-developers';
import { grantedInstallationCapabilities } from './scope-capabilities';

export class ExtensionRegistryError extends Error {
  /** `details` is returned beside the message to the caller; never secrets. */
  constructor(message: string, readonly status = 400, readonly code?: string, readonly details?: Record<string, unknown>) {
    super(message);
    this.name = 'ExtensionRegistryError';
  }
}

/** The capabilities to store with a grant (scope-capabilities.ts), or a 403 for a scope the granter cannot give. */
function grantableCapabilities(scopes: readonly ExtensionScope[], granter: readonly SiteCapability[] | null | undefined): SiteCapability[] | null {
  const checked = grantedInstallationCapabilities(scopes, granter);
  if (!checked.ok) throw new ExtensionRegistryError(checked.message, 403, 'capability_required', { capability: checked.capability, scope: checked.scope });
  return checked.capabilities;
}

function randomSecret(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

function sha256(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function normalizeOrigin(value: string): string {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
      throw new Error();
    }
    return url.origin;
  } catch {
    throw new ExtensionRegistryError(`Invalid trusted origin: ${value}`);
  }
}

export function normalizeExtensionTrustedOrigins(values: string[]): string[] {
  return [...new Set(values.map(normalizeOrigin))];
}

function manifestExecutionOrigins(manifest: ExtensionManifest): string[] {
  const urls: string[] = [];
  for (const component of manifest.frontend?.components ?? []) {
    if ('script_url' in component.entry) {
      urls.push(component.entry.script_url);
      if (component.entry.style_url) urls.push(component.entry.style_url);
    } else if ('frame_url' in component.entry) urls.push(component.entry.frame_url);
    else if ('module_url' in component.entry && component.entry.module_url) urls.push(component.entry.module_url);
  }
  for (const page of manifest.admin?.pages ?? []) {
    urls.push(page.launch_url);
    if (page.native) urls.push(page.native.script_url, page.native.api_base_url);
  }
  if (manifest.api?.base_url) urls.push(manifest.api.base_url);
  if (manifest.events?.webhook_url) urls.push(manifest.events.webhook_url);
  if (manifest.auth?.pairing_url) urls.push(manifest.auth.pairing_url);
  if (manifest.auth?.provisioning_url) urls.push(manifest.auth.provisioning_url);
  return [...new Set(urls.map((value) => new URL(value).origin))];
}

/** Only a trusted developer organization may save, publish or run a contract manifest. */
function assertContractDeveloper(manifest: ExtensionManifest, developerOrgId: string): void {
  if (manifest.contract !== undefined && !isTrustedAppDeveloper(developerOrgId)) {
    throw new ExtensionRegistryError('App contracts are available to trusted developer organizations only', 403, 'contract_developer_untrusted');
  }
}

/**
 * A release must keep what published sites of its contract depend on: every
 * component id, and no permission the app cannot work without beyond those
 * the contract already required. A breaking change is a new contract.
 */
function assertKeepsContract(manifest: ExtensionManifest, versions: ExtensionVersion[]): void {
  const earlier = versions.filter((release) => release.version !== manifest.version && release.manifest.contract === manifest.contract &&
    ['published', 'deprecated'].includes(release.status));
  if (!earlier.length) return;
  const components = new Set((manifest.frontend?.components ?? []).map((component) => `${component.id}:${component.render_mode}`));
  const required = (release: ExtensionManifest) => new Set(release.permissions.filter((permission) => permission.optional !== true).map((permission) => permission.scope));
  const allowed = new Set(earlier.flatMap((release) => [...required(release.manifest)]));
  for (const release of earlier) {
    const missing = (release.manifest.frontend?.components ?? []).filter((component) => !components.has(`${component.id}:${component.render_mode}`));
    if (missing.length) {
      throw new ExtensionRegistryError(`Release ${manifest.version} removes component ${missing.map((component) => component.id).join(', ')} of contract ${manifest.contract}; publish it as a new contract`, 409, 'contract_broken');
    }
  }
  const added = [...required(manifest)].filter((scope) => !allowed.has(scope));
  if (added.length) {
    throw new ExtensionRegistryError(`Release ${manifest.version} requires ${added.join(', ')}, which contract ${manifest.contract} did not; declare it optional or publish a new contract`, 409, 'contract_broken');
  }
}

/**
 * Every release of a contract reads the Site records earlier releases wrote,
 * so record types only grow within it (apps without a contract share their
 * records across all releases): no type or field a running release reads is
 * removed, renamed or narrowed. A breaking change is a new contract.
 */
function assertAdditiveRecordTypes(manifest: ExtensionManifest, versions: ExtensionVersion[]): void {
  const earlier = versions.filter((release) => release.version !== manifest.version && release.manifest.contract === manifest.contract &&
    ['published', 'deprecated'].includes(release.status) && release.manifest.record_types?.length);
  const problems = [...new Set(earlier.flatMap((release) => extensionRecordTypeChanges(release.manifest, manifest)))];
  if (problems.length) {
    throw new ExtensionRegistryError(`Release ${manifest.version} changes record types that earlier releases${manifest.contract !== undefined ? ` of contract ${manifest.contract}` : ''} wrote: ${problems.slice(0, 10).join('; ')}. Record types only grow: add fields and types instead${manifest.contract !== undefined ? ', or publish a new contract' : ''}.`, 409, 'record_types_not_additive');
  }
}

export async function recordExtensionAudit(args: {
  ownerOrgId: string;
  siteId: string;
  extensionId: string;
  installationId?: string;
  action: string;
  actorId?: string;
  metadata?: ExtensionAuditEvent['metadata'];
}): Promise<void> {
  await getStore().addDoc(paths.extensionAudit(args.ownerOrgId, args.siteId), {
    extension_id: args.extensionId,
    installation_id: args.installationId,
    site_id: args.siteId,
    action: args.action,
    actor_id: args.actorId,
    created_at: new Date().toISOString(),
    metadata: args.metadata,
  } satisfies Omit<ExtensionAuditEvent, 'id'>);
}

export type ExtensionIdReservationState =
  /** This call created the reservation for the organization. */
  | 'claimed'
  /** The organization already held the reservation. */
  | 'owned'
  /** Another developer organization holds the id. */
  | 'held_by_other';

/**
 * Claim the host-wide reservation of an Extension id for a developer
 * organization, atomically and idempotently. Tokens Typeroll issues for an
 * installation use the Extension id as their audience, so only one developer
 * organization may register a given id.
 *
 * Extensions registered before reservations existed have none. Any create,
 * update or publish by an organization claims the free reservation. When the
 * id is already held by another organization this does not throw: an existing
 * (legacy) registration keeps working, only a new registration is refused by
 * createExtension.
 */
export async function claimExtensionIdReservation(
  developerOrgId: string,
  extensionId: string,
  now = new Date(),
): Promise<ExtensionIdReservationState> {
  const store = getStore();
  const path = paths.extensionIdReservation(extensionId);
  // A reservation removed between the create and the read is free again, so
  // try once more before giving up.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const created = await store.createDocIfMissing(path, {
      extension_id: extensionId,
      developer_org_id: developerOrgId,
      created_at: now.toISOString(),
    } satisfies Omit<ExtensionIdReservation, 'id'>);
    if (created) return 'claimed';
    const current = await store.getDoc<ExtensionIdReservation>(path);
    if (current) return current.developer_org_id === developerOrgId ? 'owned' : 'held_by_other';
  }
  throw new ExtensionRegistryError('Extension id reservation changed concurrently; retry', 409);
}

/** Read-only reservation state for the developer API. */
export async function readExtensionIdReservation(
  developerOrgId: string,
  extensionId: string,
): Promise<'reserved' | 'unreserved' | 'held_by_other'> {
  const current = await getStore().getDoc<ExtensionIdReservation>(paths.extensionIdReservation(extensionId));
  if (!current) return 'unreserved';
  return current.developer_org_id === developerOrgId ? 'reserved' : 'held_by_other';
}

export async function createExtension(args: {
  developerOrgId: string;
  actorId: string;
  id: string;
  name: string;
  distribution?: Extension['distribution'];
  trustedOrigins?: string[];
  allowedOrgIds?: string[];
  allowedSiteIds?: string[];
}): Promise<{ extension: Extension; client_secret: string }> {
  if (!/^[a-z0-9]+(?:[.-][a-z0-9][a-z0-9-]*){2,}$/.test(args.id)) {
    throw new ExtensionRegistryError('Extension id must be a lowercase namespaced identifier');
  }
  if (!args.name.trim()) throw new ExtensionRegistryError('Extension name is required');
  if (args.distribution && !['private', 'unlisted', 'public'].includes(args.distribution)) {
    throw new ExtensionRegistryError('Invalid Extension distribution');
  }
  const path = paths.extension(args.developerOrgId, args.id);
  if (await getStore().getDoc<Extension>(path)) throw new ExtensionRegistryError('Extension already exists', 409);
  // A public catalog entry predates reservations and also names its owner.
  const catalogEntry = await getStore().getDoc<ExtensionCatalogEntry>(paths.extensionCatalogEntry(args.id));
  if ((catalogEntry && catalogEntry.developer_org_id !== args.developerOrgId) ||
      await claimExtensionIdReservation(args.developerOrgId, args.id) === 'held_by_other') {
    throw new ExtensionRegistryError('This Extension id is registered by another developer organization', 409);
  }
  const now = new Date().toISOString();
  const clientSecret = `tre_${randomSecret()}`;
  const extension: Extension = {
    id: args.id,
    developer_org_id: args.developerOrgId,
    name: args.name.trim(),
    distribution: args.distribution ?? 'private',
    status: 'active',
    allowed_org_ids: args.allowedOrgIds,
    allowed_site_ids: args.allowedSiteIds,
    client_id: `trc_${randomSecret(18)}`,
    client_secret_hash: sha256(clientSecret),
    trusted_origins: normalizeExtensionTrustedOrigins(args.trustedOrigins ?? []),
    created_at: now,
    updated_at: now,
  };
  const { id: _id, ...body } = extension;
  await getStore().setDoc(path, body);
  return { extension, client_secret: clientSecret };
}

export async function saveExtensionVersion(args: {
  developerOrgId: string;
  extensionId: string;
  actorId: string;
  manifest: unknown;
}): Promise<ExtensionVersion> {
  const extension = await getStore().getDoc<Extension>(paths.extension(args.developerOrgId, args.extensionId));
  if (!extension || extension.developer_org_id !== args.developerOrgId) throw new ExtensionRegistryError('Extension not found', 404);
  if (extension.status !== 'active') throw new ExtensionRegistryError('Extension is suspended', 409);
  await claimExtensionIdReservation(args.developerOrgId, args.extensionId);
  const validation = validateExtensionManifest(args.manifest);
  if (!validation.valid || !validation.manifest) throw new ExtensionRegistryError(validation.errors.join('\n'));
  const manifest = validation.manifest;
  if (manifest.id !== args.extensionId) throw new ExtensionRegistryError('Manifest id does not match extension id');
  if (manifest.distribution !== extension.distribution) throw new ExtensionRegistryError('Manifest distribution does not match extension distribution');
  assertContractDeveloper(manifest, args.developerOrgId);
  const untrustedOrigins = manifestExecutionOrigins(manifest)
    .filter((origin) => !extension.trusted_origins.includes(origin));
  if (untrustedOrigins.length) {
    throw new ExtensionRegistryError(`Manifest uses unregistered execution origins: ${untrustedOrigins.join(', ')}`);
  }
  const versionPath = paths.extensionVersion(args.developerOrgId, args.extensionId, manifest.version);
  const existing = await getStore().getDoc<ExtensionVersion>(versionPath);
  if (existing && existing.status !== 'draft') throw new ExtensionRegistryError('Published extension versions are immutable', 409);
  const now = new Date().toISOString();
  const version: ExtensionVersion = {
    id: manifest.version,
    extension_id: args.extensionId,
    version: manifest.version,
    schema_version: manifest.schema_version,
    manifest,
    manifest_sha256: sha256(canonicalJson(manifest)),
    status: 'draft',
    compatibility: manifest.runtime_compatibility,
    created_at: existing?.created_at ?? now,
    created_by: existing?.created_by ?? args.actorId,
  };
  const { id: _id, ...body } = version;
  await getStore().setDoc(versionPath, body);
  return version;
}

export async function updateExtensionDistribution(args: {
  developerOrgId: string;
  extensionId: string;
  distribution: Extension['distribution'];
}): Promise<Extension> {
  if (!['private', 'unlisted', 'public'].includes(args.distribution)) {
    throw new ExtensionRegistryError('Invalid Extension distribution');
  }
  const store = getStore();
  const extensionPath = paths.extension(args.developerOrgId, args.extensionId);
  const extension = await store.getDoc<Extension>(extensionPath);
  if (!extension || extension.developer_org_id !== args.developerOrgId) {
    throw new ExtensionRegistryError('Extension not found', 404);
  }
  await claimExtensionIdReservation(args.developerOrgId, args.extensionId);
  const versions = await store.listDocs<ExtensionVersion>(paths.extensionVersions(args.developerOrgId, args.extensionId));
  const catalogEntry = await store.getDoc<ExtensionCatalogEntry>(paths.extensionCatalogEntry(args.extensionId));
  if (versions.some((version) => version.status !== 'draft') || catalogEntry?.developer_org_id === args.developerOrgId) {
    throw new ExtensionRegistryError('Extension distribution cannot change after a version has left draft', 409);
  }
  const now = new Date().toISOString();
  const previousDistribution = extension.distribution;
  const rewritten: ExtensionVersion[] = [];
  await store.updateDoc(extensionPath, { distribution: args.distribution, updated_at: now });
  try {
    for (const listedVersion of versions) {
      const versionPath = paths.extensionVersion(args.developerOrgId, args.extensionId, listedVersion.version);
      const current = await store.getDoc<ExtensionVersion>(versionPath);
      if (!current || current.status !== 'draft') {
        throw new ExtensionRegistryError('Extension distribution changed concurrently with version publication', 409);
      }
      const manifest: ExtensionManifest = { ...current.manifest, distribution: args.distribution };
      const next: ExtensionVersion = {
        ...current,
        manifest,
        manifest_sha256: sha256(canonicalJson(manifest)),
      };
      const { id: _id, ...body } = next;
      await store.setDoc(versionPath, body);
      rewritten.push(current);
    }
  } catch (error) {
    await store.updateDoc(extensionPath, { distribution: previousDistribution, updated_at: new Date().toISOString() });
    for (const previous of rewritten) {
      const { id: _id, ...body } = previous;
      await store.setDoc(paths.extensionVersion(args.developerOrgId, args.extensionId, previous.version), body);
    }
    throw error;
  }
  return { ...extension, distribution: args.distribution, updated_at: now };
}

export async function publishExtensionVersion(args: {
  developerOrgId: string;
  extensionId: string;
  version: string;
  verifyAssets: (manifest: ExtensionManifest) => Promise<void>;
}): Promise<ExtensionVersion> {
  const versionPath = paths.extensionVersion(args.developerOrgId, args.extensionId, args.version);
  const current = await getStore().getDoc<ExtensionVersion>(versionPath);
  if (!current) throw new ExtensionRegistryError('Extension version not found', 404);
  const extension = await getStore().getDoc<Extension>(paths.extension(args.developerOrgId, args.extensionId));
  if (!extension || extension.distribution !== current.manifest.distribution) {
    throw new ExtensionRegistryError('Extension distribution does not match the saved manifest', 409);
  }
  await claimExtensionIdReservation(args.developerOrgId, args.extensionId);
  if (current.status === 'published' || current.status === 'review') return current;
  if (current.status !== 'draft') throw new ExtensionRegistryError('Extension version cannot be published from its current state', 409);
  assertContractDeveloper(current.manifest, args.developerOrgId);
  const releases = await getStore().listDocs<ExtensionVersion>(paths.extensionVersions(args.developerOrgId, args.extensionId));
  if (current.manifest.contract !== undefined) assertKeepsContract(current.manifest, releases);
  assertAdditiveRecordTypes(current.manifest, releases);
  await args.verifyAssets(current.manifest);
  const now = new Date().toISOString();
  const requiresReview = current.manifest.distribution === 'public';
  if (requiresReview) {
    const existingCatalog = await getStore().getDoc<ExtensionCatalogEntry>(paths.extensionCatalogEntry(current.extension_id));
    if (existingCatalog && existingCatalog.developer_org_id !== args.developerOrgId) {
      throw new ExtensionRegistryError('This public Extension id is owned by another developer organization', 409);
    }
  }
  const published: ExtensionVersion = {
    ...current,
    status: requiresReview ? 'review' : 'published',
    published_at: requiresReview ? undefined : now,
  };
  const { id: _id, ...body } = published;
  await getStore().setDoc(versionPath, body);
  if (requiresReview) {
    const catalog: ExtensionCatalogEntry = {
      id: current.extension_id,
      extension_id: current.extension_id,
      developer_org_id: args.developerOrgId,
      version: current.version,
      name: current.manifest.name,
      developer_name: current.manifest.developer.name,
      description: current.manifest.frontend?.components[0]?.description,
      icon: current.manifest.frontend?.components[0]?.icon,
      support_url: current.manifest.developer.support_url,
      privacy_url: current.manifest.developer.privacy_url,
      permissions: current.manifest.permissions,
      data_handling: current.manifest.data_handling,
      manifest_sha256: current.manifest_sha256,
      status: 'in_review',
      submitted_at: now,
    };
    const { id: _catalogId, ...catalogBody } = catalog;
    await getStore().setDoc(paths.extensionCatalogEntry(current.extension_id), catalogBody);
  }
  return published;
}

export async function reviewPublicExtension(args: {
  extensionId: string;
  approve: boolean;
  reviewerId: string;
  note?: string;
}): Promise<ExtensionCatalogEntry> {
  const store = getStore();
  const catalogPath = paths.extensionCatalogEntry(args.extensionId);
  const entry = await store.getDoc<ExtensionCatalogEntry>(catalogPath);
  if (!entry || entry.status !== 'in_review') throw new ExtensionRegistryError('Extension review not found', 404);
  const versionPath = paths.extensionVersion(entry.developer_org_id, entry.extension_id, entry.version);
  const version = await store.getDoc<ExtensionVersion>(versionPath);
  if (!version || version.status !== 'review' || version.manifest_sha256 !== entry.manifest_sha256) {
    throw new ExtensionRegistryError('Reviewed manifest no longer matches the submitted version', 409);
  }
  const now = new Date().toISOString();
  const nextEntry: ExtensionCatalogEntry = {
    ...entry,
    status: args.approve ? 'published' : 'rejected',
    reviewed_at: now,
    reviewed_by: args.reviewerId,
    review_note: args.note?.slice(0, 2000),
  };
  const { id: _id, ...entryBody } = nextEntry;
  await store.setDoc(catalogPath, entryBody);
  const nextVersion: ExtensionVersion = {
    ...version,
    status: args.approve ? 'published' : 'draft',
    published_at: args.approve ? now : undefined,
  };
  const { id: _versionId, ...versionBody } = nextVersion;
  await store.setDoc(versionPath, versionBody);
  return nextEntry;
}

export async function rotateExtensionClientSecret(args: {
  developerOrgId: string;
  extensionId: string;
}): Promise<string> {
  const path = paths.extension(args.developerOrgId, args.extensionId);
  const extension = await getStore().getDoc<Extension>(path);
  if (!extension) throw new ExtensionRegistryError('Extension not found', 404);
  await claimExtensionIdReservation(args.developerOrgId, args.extensionId);
  const secret = `tre_${randomSecret()}`;
  await getStore().updateDoc(path, { client_secret_hash: sha256(secret), updated_at: new Date().toISOString() });
  return secret;
}

export async function setExtensionVersionLifecycle(args: {
  developerOrgId: string;
  extensionId: string;
  version: string;
  status: 'deprecated' | 'revoked';
  reason?: string;
}): Promise<ExtensionVersion> {
  const store = getStore();
  const versionPath = paths.extensionVersion(args.developerOrgId, args.extensionId, args.version);
  const current = await store.getDoc<ExtensionVersion>(versionPath);
  if (!current) throw new ExtensionRegistryError('Extension version not found', 404);
  if (current.status === 'revoked') throw new ExtensionRegistryError('Revoked versions cannot change state', 409);
  if (!['published', 'deprecated'].includes(current.status)) throw new ExtensionRegistryError('Only published versions can be deprecated or revoked', 409);
  if (args.status === 'revoked' && !args.reason?.trim()) throw new ExtensionRegistryError('A revocation reason is required');
  const now = new Date().toISOString();
  const next: ExtensionVersion = {
    ...current,
    status: args.status,
    deprecated_at: args.status === 'deprecated' ? now : current.deprecated_at,
    revoked_at: args.status === 'revoked' ? now : undefined,
    revocation_reason: args.status === 'revoked' ? args.reason!.trim().slice(0, 2000) : undefined,
  };
  const { id: _id, ...body } = next;
  await store.setDoc(versionPath, body);
  const catalogPath = paths.extensionCatalogEntry(args.extensionId);
  const catalog = await store.getDoc<ExtensionCatalogEntry>(catalogPath);
  if (catalog?.version === args.version && args.status === 'revoked') {
    await store.updateDoc(catalogPath, { status: 'withdrawn', review_note: next.revocation_reason, reviewed_at: now });
  }
  return next;
}

/**
 * Whether a private Extension's site allow-list names this site.
 *
 * A site id is unique only within its organization, so an entry is
 * `{org_id}/{site_id}`. A bare site id is still read for allow-lists written
 * before that, but it names the site only in the developer organization:
 * otherwise any organization that creates a site with the same id would match.
 */
export function privateExtensionSiteAllowed(
  extension: Pick<Extension, 'allowed_site_ids'>,
  developerOrgId: string,
  ownerOrgId: string,
  siteId: string,
): boolean {
  return (extension.allowed_site_ids ?? []).some((entry) => {
    const separator = entry.indexOf('/');
    if (separator === -1) return entry === siteId && ownerOrgId === developerOrgId;
    return entry.slice(0, separator) === ownerOrgId && entry.slice(separator + 1) === siteId;
  });
}

/** Whether the developer lets this site use a private Extension. */
export function privateExtensionAllowed(extension: Pick<Extension, 'distribution' | 'developer_org_id' | 'allowed_org_ids' | 'allowed_site_ids'>, ownerOrgId: string, siteId: string): boolean {
  return extension.distribution !== 'private' || extension.developer_org_id === ownerOrgId || (extension.allowed_org_ids?.includes(ownerOrgId) ?? false)
    || privateExtensionSiteAllowed(extension, extension.developer_org_id, ownerOrgId, siteId);
}

/**
 * Keep issued installation credentials within the current grant. A credential
 * copies the granted scopes when it is issued; when an administrator narrows
 * the grant, each live credential is narrowed with it, so a later re-grant
 * does not silently revive the scope on an old credential. Authentication
 * also intersects with the grant (lib/extensions/auth.ts).
 */
async function narrowInstallationCredentials(
  ownerOrgId: string,
  siteId: string,
  installationId: string,
  granted: readonly ExtensionScope[],
): Promise<number> {
  const store = getStore();
  const allowed = new Set(granted);
  let narrowed = 0;
  const credentials = await store.listDocs<InstallationCredential>(paths.extensionCredentials(ownerOrgId, siteId, installationId));
  for (const credential of credentials) {
    if (credential.revoked_at) continue;
    const scopes = (credential.scopes ?? []).filter((scope) => allowed.has(scope));
    if (scopes.length === (credential.scopes ?? []).length) continue;
    await store.updateDoc(paths.extensionCredential(ownerOrgId, siteId, installationId, credential.id), { scopes });
    narrowed += 1;
  }
  return narrowed;
}

/** Names the release that was asked for: a site version such as `main` passed as the release is the usual mistake. */
function notInstallable(extensionId: string, release: string): string {
  return `No installable release "${release.slice(0, 64)}" of ${extensionId}: give a published release version (for example 1.2.0), not a site version.`;
}

/** Something the caller asked for that was not done, although the request succeeded. Returned beside the installation, never stored. */
export interface InstallationWarning {
  code: 'optional_scopes_not_granted' | 'settings_not_in_installed_release';
  message: string;
  scopes?: ExtensionScope[];
  keys?: string[];
  /** The newest published release that declares the settings. */
  declared_in?: string;
}

/**
 * A setting the release's `config_schema` does not declare is never dropped
 * without a word. One that neither this release nor a newer one declares is
 * refused by name. One that a newer published release declares (the site
 * resolves an older release, or the newer one waits for activation) is not
 * saved either, and reported as a warning, so a client written for the
 * newest release keeps working.
 */
async function undeclaredConfigKeys(
  developerOrgId: string,
  release: ExtensionVersion,
  incoming: Record<string, unknown>,
): Promise<InstallationWarning | null> {
  const schema = release.manifest.config_schema;
  if (schema?.additionalProperties === true) return null;
  const unknown = Object.keys(incoming).filter((key) => !Object.hasOwn(schema?.properties ?? {}, key));
  if (!unknown.length) return null;
  const others = (await getStore().listDocs<ExtensionVersion>(paths.extensionVersions(developerOrgId, release.extension_id)))
    .filter((other) => other.status === 'published' && isForwardRelease(release.version, other.version))
    .sort((left, right) => (isForwardRelease(left.version, right.version) ? 1 : -1));
  const declaredIn = (key: string) => others.find((other) => Object.hasOwn(other.manifest.config_schema?.properties ?? {}, key))?.version;
  const nowhere = unknown.filter((key) => !declaredIn(key));
  const quoted = (keys: string[]) => keys.map((key) => `"${key.slice(0, 80)}"`).join(', ');
  if (nowhere.length) {
    const declared = Object.keys(schema?.properties ?? {});
    throw new ExtensionRegistryError(
      `Unknown ${nowhere.length === 1 ? 'setting' : 'settings'} ${quoted(nowhere)}: release ${release.version} of ${release.extension_id} does not declare ${nowhere.length === 1 ? 'it' : 'them'}. ` +
      (declared.length ? `It declares ${quoted(declared)}.` : 'It declares no settings.') + ' Nothing was changed.',
      400, 'extension_config_unknown_key', { unknown_keys: nowhere, config_schema: schema ?? null },
    );
  }
  const newest = declaredIn(unknown[0]!)!;
  return {
    code: 'settings_not_in_installed_release',
    keys: unknown,
    declared_in: newest,
    message: `The installed release ${release.version} of ${release.extension_id} does not have the ${unknown.length === 1 ? 'setting' : 'settings'} ${quoted(unknown)} yet ` +
      `(release ${newest} declares ${unknown.length === 1 ? 'it' : 'them'}), so ${unknown.length === 1 ? 'it was' : 'they were'} not saved. Set ${unknown.length === 1 ? 'it' : 'them'} again once this site runs that release.`,
  };
}

/** Files the app has Core write follow its installation, release and configuration (lib/app-files). */
async function appChanged(orgId: string, siteId: string): Promise<void> {
  await (await import('../app-files/service')).appFilesSiteChanged(orgId, siteId, { installation: true });
}

export async function installExtension(args: {
  developerOrgId: string;
  ownerOrgId: string;
  siteId: string;
  actorId: string;
  extensionId: string;
  version: string;
  grantedScopes: ExtensionScope[];
  config?: Record<string, unknown>;
  /** The installer's site capabilities while an external access provider decides access; null or absent with built-in access. */
  granterCapabilities?: readonly SiteCapability[] | null;
}): Promise<ExtensionInstallation & { credential_provisioning?: import('./credential-provisioning').CredentialProvisioningResult; warnings?: InstallationWarning[] }> {
  const store = getStore();
  const extension = await store.getDoc<Extension>(paths.extension(args.developerOrgId, args.extensionId));
  if (!extension || extension.status !== 'active') throw new ExtensionRegistryError('Extension not found or unavailable', 404);
  const version = await store.getDoc<ExtensionVersion>(paths.extensionVersion(args.developerOrgId, args.extensionId, args.version));
  const developerInstalling = args.developerOrgId === args.ownerOrgId;
  const installableStatus = version?.status === 'published'
    || (developerInstalling && (version?.status === 'draft' || version?.status === 'review'));
  if (!version || !installableStatus || version.manifest.distribution !== extension.distribution) {
    throw new ExtensionRegistryError(notInstallable(args.extensionId, args.version), 404);
  }
  assertContractDeveloper(version.manifest, args.developerOrgId);
  if (extension.distribution === 'private') {
    const orgAllowed = extension.allowed_org_ids?.includes(args.ownerOrgId) ?? false;
    const siteAllowed = privateExtensionSiteAllowed(extension, args.developerOrgId, args.ownerOrgId, args.siteId);
    if (!orgAllowed && !siteAllowed && !developerInstalling) throw new ExtensionRegistryError('Extension is not allowed for this site', 403);
  }
  const requested = new Set(version.manifest.permissions.map((entry) => entry.scope));
  if (args.grantedScopes.some((scope) => !requested.has(scope))) throw new ExtensionRegistryError('Granted scopes must be requested by the manifest');
  // Optional scopes are never part of the install grant; a site administrator turns them on later.
  // A caller that listed one is told so, since many send every scope of the manifest.
  const optional = new Set(version.manifest.permissions.filter((entry) => entry.optional === true).map((entry) => entry.scope));
  const grantedScopes = args.grantedScopes.filter((scope) => !optional.has(scope));
  const withheld = [...new Set(args.grantedScopes.filter((scope) => optional.has(scope)))];
  const warnings: InstallationWarning[] = withheld.length ? [{
    code: 'optional_scopes_not_granted',
    scopes: withheld,
    message: `${withheld.join(', ')} ${withheld.length === 1 ? 'is an optional permission' : 'are optional permissions'} of ${args.extensionId} and ${withheld.length === 1 ? 'was' : 'were'} not granted: ` +
      'an optional permission is never part of the installation. Approve it afterwards on the site\'s Extensions page, or update the installation with the full granted_scopes list and reconnect: true.',
  }] : [];
  const capabilities = grantableCapabilities(grantedScopes, args.granterCapabilities);
  const unsaved = await undeclaredConfigKeys(args.developerOrgId, version, args.config ?? {});
  if (unsaved) warnings.push(unsaved);
  const config = buildExtensionConfig(version.manifest.config_schema, args.config ?? {});
  // With the schema, so a form can ask for what is missing instead of for JSON.
  if (typeof config === 'string') throw new ExtensionRegistryError(config, 400, 'extension_config_invalid', { config_schema: version.manifest.config_schema });
  const existing = (await store.listDocs<ExtensionInstallation>(paths.extensionInstallations(args.ownerOrgId, args.siteId)))
    .find((entry) => entry.extension_id === args.extensionId && entry.status !== 'revoked');
  if (existing) throw new ExtensionRegistryError('Extension is already installed on this site', 409);
  // Records of an earlier installation whose 30 read-only days are over are deleted, not revived.
  await (await import('../site-records/app-types')).purgeExpiredAppRecords({ orgId: args.ownerOrgId, siteId: args.siteId }, args.extensionId);
  const now = new Date().toISOString();
  const installation: ExtensionInstallation = {
    id: `inst_${generateDocId()}`,
    extension_id: args.extensionId,
    developer_org_id: args.developerOrgId,
    initial_version: args.version,
    version: args.version,
    ...(version.manifest.contract !== undefined ? { contract: version.manifest.contract } : {}),
    release_policy: 'automatic',
    owner_org_id: args.ownerOrgId,
    site_id: args.siteId,
    status: 'enabled',
    granted_scopes: [...new Set(grantedScopes)],
    ...(capabilities ? { capabilities } : {}),
    ...config,
    installed_by: args.actorId,
    installed_at: now,
    updated_at: now,
  };
  const { id: _id, ...body } = installation;
  await store.setDoc(paths.extensionInstallation(args.ownerOrgId, args.siteId, installation.id), body);
  await provisionExtensionBlocks(args.ownerOrgId, args.siteId, installation, version.manifest, true);
  await appChanged(args.ownerOrgId, args.siteId);
  await recordExtensionAudit({
    ownerOrgId: args.ownerOrgId,
    siteId: args.siteId,
    extensionId: args.extensionId,
    installationId: installation.id,
    action: 'extension.installed',
    actorId: args.actorId,
    metadata: { version: args.version, runtime: EXTENSION_RUNTIME_VERSION },
  });
  await (await import('./events')).notifyExtensionLifecycle({ installation, eventType: 'extension.installed' });
  // A provider that declares a provisioning endpoint is connected now, so an
  // installation made through the API works without anyone copying a secret.
  const reported = warnings.length ? { warnings } : {};
  if (!version.manifest.auth?.provisioning_url) return { ...installation, ...reported };
  const { tryProvisionInstallationCredential } = await import('./credential-provisioning');
  const credential_provisioning = await tryProvisionInstallationCredential({
    ownerOrgId: args.ownerOrgId, siteId: args.siteId, installationId: installation.id, actorId: args.actorId,
  });
  return { ...installation, credential_provisioning, ...reported };
}

export async function setExtensionInstallationStatus(args: {
  ownerOrgId: string;
  siteId: string;
  installationId: string;
  actorId: string;
  status: 'enabled' | 'disabled';
}): Promise<ExtensionInstallation> {
  const path = paths.extensionInstallation(args.ownerOrgId, args.siteId, args.installationId);
  const installation = await getStore().getDoc<ExtensionInstallation>(path);
  if (!installation) throw new ExtensionRegistryError('Installation not found', 404);
  if (installation.status === 'revoked') throw new ExtensionRegistryError('Installation is revoked', 409);
  const version = (await resolveExtensionVersion(installation)).version;
  if (!version) throw new ExtensionRegistryError('No compatible Extension release is available', 409);
  const now = new Date().toISOString();
  await getStore().updateDoc(path, {
    status: args.status,
    updated_at: now,
    disabled_at: args.status === 'disabled' ? now : undefined,
  });
  await provisionExtensionBlocks(args.ownerOrgId, args.siteId, installation, version.manifest, args.status === 'enabled');
  await appChanged(args.ownerOrgId, args.siteId);
  await recordExtensionAudit({
    ownerOrgId: args.ownerOrgId,
    siteId: args.siteId,
    extensionId: installation.extension_id,
    installationId: installation.id,
    action: args.status === 'enabled' ? 'extension.enabled' : 'extension.disabled',
    actorId: args.actorId,
  });
  await (await import('./events')).notifyExtensionLifecycle({
    installation: { ...installation, status: args.status, updated_at: now },
    eventType: args.status === 'disabled' ? 'extension.disabled' : 'extension.updated',
  });
  return { ...installation, status: args.status, updated_at: now };
}

export async function updateExtensionInstallation(args: {
  siteVersionId?: string;
  ownerOrgId: string;
  siteId: string;
  installationId: string;
  actorId: string;
  version?: string;
  grantedScopes?: ExtensionScope[];
  config?: Record<string, unknown>;
  /** Change the version although forms post to endpoints it does not declare; their publication then fails until fixed. */
  confirmFormTargets?: boolean;
  /** The site capabilities of the person changing the grant while an external access provider decides access; null or absent with built-in access. */
  granterCapabilities?: readonly SiteCapability[] | null;
}): Promise<ExtensionInstallation & { warnings?: InstallationWarning[] }> {
  const store = getStore();
  const installationPath = paths.extensionInstallation(args.ownerOrgId, args.siteId, args.installationId);
  let current = await store.getDoc<ExtensionInstallation>(installationPath);
  if (!current) throw new ExtensionRegistryError('Installation not found', 404);
  if (current.status === 'revoked') throw new ExtensionRegistryError('Installation is revoked', 409);
  if (args.siteVersionId && args.siteVersionId !== 'main') {
    if (args.version !== undefined || args.grantedScopes !== undefined || !args.config) {
      throw new ExtensionRegistryError('Only public configuration can change on a site version. Manage releases and permissions on main.');
    }
    const release = (await resolveExtensionVersion(current)).version;
    if (!release) throw new ExtensionRegistryError('No compatible Extension release is available', 409);
    let next: ExtensionInstallation;
    try { next = await saveExtensionPublicConfig(current, release.manifest.config_schema, args.config, args.siteVersionId); }
    catch (error) { throw new ExtensionRegistryError(error instanceof Error ? error.message : 'Invalid version configuration'); }
    await recordExtensionAudit({ ownerOrgId: args.ownerOrgId, siteId: args.siteId,
      extensionId: current.extension_id, installationId: current.id, action: 'extension.config_updated',
      actorId: args.actorId, metadata: { site_version: args.siteVersionId } });
    return next;
  }
  const developerOwned = current.developer_org_id === current.owner_org_id;
  const resolvedVersion = args.version ? null : (await resolveExtensionVersion(current)).version;
  const nextVersionName = args.version ?? resolvedVersion?.version ?? current.version;
  const nextVersion = resolvedVersion ?? await store.getDoc<ExtensionVersion>(
    paths.extensionVersion(current.developer_org_id, current.extension_id, nextVersionName),
  );
  const extension = await store.getDoc<Extension>(paths.extension(current.developer_org_id, current.extension_id));
  const installableStatus = nextVersion?.status === 'published'
    || (developerOwned && (nextVersion?.status === 'draft' || nextVersion?.status === 'review'));
  if (!nextVersion || !extension || !installableStatus || nextVersion.manifest.distribution !== extension.distribution) {
    throw new ExtensionRegistryError(notInstallable(current.extension_id, nextVersionName), 404);
  }
  if (!isRuntimeCompatible(nextVersion.compatibility, EXTENSION_RUNTIME_VERSION) ||
      !isRuntimeCompatible(nextVersion.manifest.runtime_compatibility, EXTENSION_RUNTIME_VERSION)) {
    throw new ExtensionRegistryError('This release requires a different Extension runtime version', 409);
  }
  // Moving to another contract (or onto or off contracts) is the explicit activation of contract apps.
  const contractChange = args.version !== undefined && nextVersion.manifest.contract !== current.contract;
  if (args.version && !developerOwned && !contractChange) {
    const versions = await store.listDocs<ExtensionVersion>(paths.extensionVersions(current.developer_org_id, current.extension_id));
    if (current.contract !== undefined || !isForwardRelease(current.version, args.version) || !requiresExplicitActivation(current, nextVersion, versions)) {
      throw new ExtensionRegistryError(current.contract !== undefined
        ? `This installation follows the newest release of contract ${current.contract} automatically; only another contract needs activation`
        : 'Customer installations follow compatible published releases automatically', 409);
    }
  }
  if (contractChange && nextVersion.manifest.contract !== undefined && !isTrustedAppDeveloper(current.developer_org_id)) {
    throw new ExtensionRegistryError('App contracts are available to trusted developer organizations only', 403, 'contract_developer_untrusted');
  }
  const scopes = args.grantedScopes ?? current.granted_scopes;
  const requested = new Set(nextVersion.manifest.permissions.map((entry) => entry.scope));
  if (args.grantedScopes?.some((scope) => !requested.has(scope))) {
    throw new ExtensionRegistryError('Granted scopes must be requested by the manifest');
  }
  // Changing the scopes grants them again, as the person changing them (scope-capabilities.ts).
  const regranted = args.grantedScopes !== undefined ? grantableCapabilities(scopes, args.granterCapabilities) : null;
  const unsaved = await undeclaredConfigKeys(current.developer_org_id, nextVersion, args.config ?? {});
  current = await versionedExtensionInstallation(current, nextVersion.manifest.config_schema);
  const config = buildExtensionConfig(nextVersion.manifest.config_schema, args.config ?? {}, current);
  if (typeof config === 'string') throw new ExtensionRegistryError(config);
  const previousVersion = current.version !== nextVersionName ? current.version : current.previous_version;
  const now = new Date().toISOString();
  const next: ExtensionInstallation = {
    ...current,
    version: nextVersionName,
    previous_version: previousVersion,
    granted_scopes: [...new Set(scopes)],
    ...(regranted ? { capabilities: regranted } : {}),
    ...config,
    updated_at: now,
  };
  if (contractChange) {
    if (nextVersion.manifest.contract === undefined) delete next.contract;
    else next.contract = nextVersion.manifest.contract;
  }
  if (args.version !== undefined && current.version !== nextVersionName && args.confirmFormTargets !== true) {
    // A form whose endpoint the new version does not declare fails every later publication. The
    // version the change resolves to (it can follow automatic releases) is the one checked.
    const effective = (await resolveExtensionVersion(next)).version ?? nextVersion;
    const { declaresAppFormRoute } = await import('../apps/form-endpoint');
    const forms = await store.listDocs<Form>(paths.forms(args.ownerOrgId, args.siteId));
    const affected = forms.filter(form => form.target?.installation_id === current.id && !declaresAppFormRoute(effective.manifest.api, form.target.path))
      .map(form => ({ form_id: form.id, name: form.name, path: form.target!.path ?? null }));
    if (affected.length) {
      throw new ExtensionRegistryError(`Version ${effective.version} does not declare the endpoint that ${affected.length === 1 ? 'form' : 'forms'} ` +
        `${affected.map(form => `${form.form_id} (${form.path ?? 'no path'})`).join(', ')} ${affected.length === 1 ? 'posts' : 'post'} to, so publishing would fail. ` +
        'Install a version that declares it, change the form target, or repeat with confirm_form_targets: true.', 409, 'form_targets_undeclared',
      { requires_confirmation: true, version: effective.version, affected_forms: affected });
    }
  }
  if (current.version !== nextVersionName) {
    const oldVersion = await store.getDoc<ExtensionVersion>(
      paths.extensionVersion(current.developer_org_id, current.extension_id, current.version),
    );
    if (oldVersion) await provisionExtensionBlocks(args.ownerOrgId, args.siteId, current, oldVersion.manifest, false);
  }
  const { id: _id, ...body } = next;
  await store.setDoc(installationPath, body);
  const removedScopes = current.granted_scopes.filter((scope) => !next.granted_scopes.includes(scope));
  if (removedScopes.length > 0) {
    await narrowInstallationCredentials(args.ownerOrgId, args.siteId, current.id, next.granted_scopes);
  }
  await saveExtensionPublicConfig(next, nextVersion.manifest.config_schema, config.public_config, 'main');
  if (next.status === 'enabled') await provisionExtensionBlocks(args.ownerOrgId, args.siteId, next, nextVersion.manifest, true);
  await appChanged(args.ownerOrgId, args.siteId);
  await recordExtensionAudit({
    ownerOrgId: args.ownerOrgId,
    siteId: args.siteId,
    extensionId: current.extension_id,
    installationId: current.id,
    action: current.version === nextVersionName ? 'extension.config_updated' : 'extension.updated',
    actorId: args.actorId,
    metadata: current.version === nextVersionName ? undefined : { from_version: current.version, to_version: nextVersionName },
  });
  await (await import('./events')).notifyExtensionLifecycle({
    installation: next,
    eventType: 'extension.updated',
    metadata: current.version === nextVersionName ? undefined : { from_version: current.version, to_version: nextVersionName },
  });
  return unsaved ? { ...next, warnings: [unsaved] } : next;
}

export async function uninstallExtension(args: {
  ownerOrgId: string;
  siteId: string;
  installationId: string;
  actorId: string;
}): Promise<void> {
  const path = paths.extensionInstallation(args.ownerOrgId, args.siteId, args.installationId);
  const installation = await getStore().getDoc<ExtensionInstallation>(path);
  if (!installation) throw new ExtensionRegistryError('Installation not found', 404);
  const version = (await resolveExtensionVersion(installation)).version ?? await getStore().getDoc<ExtensionVersion>(
    paths.extensionVersion(installation.developer_org_id, installation.extension_id, installation.version),
  );
  if (version) await provisionExtensionBlocks(args.ownerOrgId, args.siteId, installation, version.manifest, false);
  const now = new Date().toISOString();
  // Its Site records stay read-only for 30 days from revoked_at, then go (lib/site-records/app-types.ts).
  await getStore().updateDoc(path, { status: 'revoked', updated_at: now, revoked_at: now });
  await appChanged(args.ownerOrgId, args.siteId);
  const credentials = await getStore().listDocs(paths.extensionCredentials(args.ownerOrgId, args.siteId, args.installationId));
  for (const credential of credentials) {
    await getStore().updateDoc(paths.extensionCredential(args.ownerOrgId, args.siteId, args.installationId, credential.id), { revoked_at: now });
  }
  await recordExtensionAudit({
    ownerOrgId: args.ownerOrgId,
    siteId: args.siteId,
    extensionId: installation.extension_id,
    installationId: installation.id,
    action: 'extension.uninstalled',
    actorId: args.actorId,
  });
  await (await import('./events')).notifyExtensionLifecycle({ installation, eventType: 'extension.uninstalled' });
}

/**
 * Whether the actor recorded as `installed_by` acted for `recipientOrgId` and
 * not for the owning organization. An installation records the person
 * (session) or `api:{key prefix}` (public API), not an organization, so this
 * is worked out from what is known now: an organization key belongs to its
 * organization; a site key to the organization that created it; a person to
 * the organizations they are a member of today. An actor that cannot be
 * placed (a deleted key record, a person who has since left the recipient
 * organization) is not attributed to it.
 */
async function installedForOrganization(actor: string, ownerOrgId: string, siteId: string, recipientOrgId: string): Promise<boolean> {
  const store = getStore();
  const { organizationMembership } = await import('../organization-session');
  const person = async (userId: string) =>
    Boolean(await organizationMembership(userId, recipientOrgId)) && !await organizationMembership(userId, ownerOrgId);
  if (!actor.startsWith('api:')) return actor ? person(actor) : false;
  const { isApiKeyPrefix } = await import('../api-keys');
  const prefix = actor.slice(4);
  if (!isApiKeyPrefix(prefix)) return false;
  const lookup = await store.getDoc<{ org_id?: string; site_id?: string | null; personal_user_id?: string }>(paths.apiKeyLookupEntry(prefix));
  if (!lookup) return false;
  if (lookup.personal_user_id) return person(lookup.personal_user_id);
  if (lookup.site_id == null) return lookup.org_id === recipientOrgId;
  if (lookup.org_id !== ownerOrgId || lookup.site_id !== siteId) return false;
  const key = await store.getDoc<{ created_by?: string; created_by_org_id?: string }>(paths.apiKey(ownerOrgId, siteId, prefix));
  if (!key) return false;
  if (key.created_by_org_id) return key.created_by_org_id === recipientOrgId;
  // A key from before the creating organization was recorded: by its creator's email, as api-keys.ts does.
  const creator = String(key.created_by ?? '').trim().toLowerCase();
  if (!creator) return false;
  const { accessDecisions } = await import('../access-provider');
  const emails = async (orgId: string) => new Set((await accessDecisions().organizationPeople(orgId))
    .map((entry) => String(entry.email ?? '').trim().toLowerCase()).filter(Boolean));
  return (await emails(recipientOrgId)).has(creator) && !(await emails(ownerOrgId)).has(creator);
}

/**
 * Revoke the credentials of the installations on a site that were made for
 * `recipientOrgId` (see installedForOrganization), when that organization's
 * share ends or loses `admin`. Installing is owner-only now; this covers
 * installations a share recipient made while it could. The installation
 * itself stays, disconnected: the owning organization connects it again or
 * uninstalls it. Returns the affected installation ids.
 */
export async function revokeInstallationCredentialsForOrg(ownerOrgId: string, siteId: string, recipientOrgId: string): Promise<string[]> {
  const store = getStore();
  const installations = (await store.listDocs<ExtensionInstallation>(paths.extensionInstallations(ownerOrgId, siteId)))
    .filter((installation) => installation.status !== 'revoked');
  const affected: string[] = [];
  for (const installation of installations) {
    if (!await installedForOrganization(String(installation.installed_by ?? ''), ownerOrgId, siteId, recipientOrgId)) continue;
    const now = new Date().toISOString();
    const live = (await store.listDocs<InstallationCredential>(paths.extensionCredentials(ownerOrgId, siteId, installation.id)))
      .filter((credential) => !credential.revoked_at);
    for (const credential of live) {
      await store.updateDoc(paths.extensionCredential(ownerOrgId, siteId, installation.id, credential.id), { revoked_at: now });
    }
    if (live.length === 0) continue;
    affected.push(installation.id);
    await recordExtensionAudit({
      ownerOrgId, siteId, extensionId: installation.extension_id, installationId: installation.id,
      action: 'extension.credentials_revoked', metadata: { reason: 'share_ended', credentials: live.length },
    });
  }
  return affected;
}

/**
 * Whether a change to an installation (the PATCH body of the installation
 * routes) gives the Extension more than it has: enabling it, another release,
 * or a scope it does not hold. Those are for the owning organization, like
 * installing. Disabling, removing scopes and configuration are not widening.
 */
export async function installationChangeWidens(args: {
  ownerOrgId: string; siteId: string; installationId: string; body: Record<string, unknown>;
}): Promise<boolean> {
  const { body } = args;
  if (body.status === 'enabled' || typeof body.version === 'string') return true;
  if (!Array.isArray(body.granted_scopes)) return false;
  const current = await getStore().getDoc<ExtensionInstallation>(paths.extensionInstallation(args.ownerOrgId, args.siteId, args.installationId));
  const held = new Set<string>(current?.granted_scopes ?? []);
  return body.granted_scopes.some((scope) => !held.has(String(scope)));
}
