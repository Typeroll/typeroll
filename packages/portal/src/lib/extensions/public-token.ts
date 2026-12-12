import {
  paths,
  SITE_TRANSFER_FROZEN_MESSAGE,
  siteTransferFrozen,
  usesCustomerPublishing,
  type ExtensionInstallation,
  type Site,
} from '@typeroll/shared';
import { publishingRuntimeOrigins } from '../publishing/runtime-origins';
import { getStore } from '../datastore';
import { assertSiteAppAccess, OrganizationAccessError } from '../organization-access';
import { clientIp, rateLimit } from '../rate-limit';
import { signPublicExtensionToken } from './auth';
import { resolveExtensionVersion } from './resolution';
import { siteForToken } from '../site-transfer/forwarding';

export class PublicExtensionTokenError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
    this.name = 'PublicExtensionTokenError';
  }
}

/** The addresses of a hosted site. */
function siteOrigins(site: Site): Set<string> {
  const origins = new Set<string>();
  const add = (raw?: string | null) => {
    if (!raw) return;
    try {
      const url = new URL(raw.includes('://') ? raw : `https://${raw}`);
      if (url.protocol === 'https:' && !url.username && !url.password) origins.add(url.origin);
    } catch {
      // Invalid stored URLs are ignored and therefore fail closed.
    }
  };
  add(site.domain);
  add(site.hosting_config?.fallback_subdomain);
  add(site.staging_url);
  return origins;
}

export async function extensionSiteOrigins(orgId: string, siteId: string): Promise<Set<string>> {
  const site = await getStore().getDoc<Site>(paths.site(orgId, siteId));
  if (!site) return new Set();
  // Customer publishing allows only byte-verified deployment origins; a hosted site its own addresses.
  return usesCustomerPublishing(site) ? new Set(await publishingRuntimeOrigins(orgId, siteId)) : siteOrigins(site);
}

/**
 * Where the site a runtime token URL names is now. Pages published before a
 * site transfer keep naming the source Organization until the target
 * publishes; their hosts stay allowed for the moved site meanwhile
 * (lib/site-transfer/forwarding.ts).
 */
async function locateSite(orgId: string, siteId: string): Promise<{ orgId: string; siteId: string; previousOrigins: string[] }> {
  const located = await siteForToken<Site>(orgId, siteId);
  if (!located) return { orgId, siteId, previousOrigins: [] };
  if (siteTransferFrozen(located.site)) throw new PublicExtensionTokenError(SITE_TRANSFER_FROZEN_MESSAGE, 503);
  return { orgId: located.orgId, siteId: located.siteId, previousOrigins: located.previousHosts.map(host => `https://${host}`) };
}

export async function publicExtensionCors(args: {
  request: Request;
  orgId: string;
  siteId: string;
}): Promise<Record<string, string>> {
  const origin = args.request.headers.get('origin');
  if (!origin) throw new PublicExtensionTokenError('Origin is required', 403);
  const site = await locateSite(args.orgId, args.siteId);
  const origins = await extensionSiteOrigins(site.orgId, site.siteId);
  if (!origins.has(origin) && !site.previousOrigins.includes(origin)) throw new PublicExtensionTokenError('Origin is not allowed', 403);
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin',
  };
}

export async function issuePublicExtensionToken(args: {
  request: Request;
  /** Socket address of the caller, used when no trusted proxy hop applies. */
  clientAddress?: string;
  orgId: string;
  siteId: string;
  installationId: string;
}): Promise<{ token: string; expires_in: number; cors: Record<string, string> }> {
  const cors = await publicExtensionCors(args);
  const located = await locateSite(args.orgId, args.siteId);
  args = { ...args, orgId: located.orgId, siteId: located.siteId };
  try { await assertSiteAppAccess(args.orgId, args.siteId); }
  catch (error) {
    if (error instanceof OrganizationAccessError) throw new PublicExtensionTokenError('App access is unavailable for this Site', 403);
    throw error;
  }
  const limit = await rateLimit(
    `extension-public-token:${args.siteId}:${args.installationId}:${clientIp(args.request.headers, args.clientAddress)}`,
    60,
    60_000,
  );
  if (!limit.allowed) throw new PublicExtensionTokenError('Rate limit exceeded', 429);
  const store = getStore();
  const installation = await store.getDoc<ExtensionInstallation>(
    paths.extensionInstallation(args.orgId, args.siteId, args.installationId),
  );
  if (!installation || installation.status !== 'enabled' ||
    installation.owner_org_id !== args.orgId || installation.site_id !== args.siteId) {
    throw new PublicExtensionTokenError('Extension installation is unavailable', 404);
  }
  const version = (await resolveExtensionVersion(installation)).version;
  if (!version || !version.manifest.api ||
    (version.manifest.api.authentication ?? 'signed_installation') !== 'signed_installation') {
    throw new PublicExtensionTokenError('Signed Extension API is unavailable', 404);
  }
  const origin = args.request.headers.get('origin')!;
  return {
    token: signPublicExtensionToken({ installation, origin }).token,
    expires_in: 5 * 60,
    cors,
  };
}
