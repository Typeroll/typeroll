import { readOrganizationAccess } from './organization-access';
// HMAC-signed preview tokens. Mints short-lived bearers an agent can paste
// into a browser-MCP / screenshot tool so the agent can SEE what its
// changes look like end-to-end without exposing a long-lived API key.
//
// The signed payload is the JSON-stringified ticket
// { org_id, site_id, version_id, exp, ... }. `ep` binds the link to the
// site's preview_epoch, which access revocation replaces. The token itself is
// base64url(payload) + '.' + base64url(hmac-sha256(payload, SECRET)).
// Verification recomputes the HMAC and timing-safe-compares.
//
// Scope: the token is ONLY accepted on /preview/* routes. Leaked = somebody
// can read drafts of this site until the token's TTL lapses; not write, not
// other resources, not other sites.
//
// Secret rotation: change PREVIEW_HMAC_SECRET. Any in-flight tokens stop
// validating immediately; the agent calls POST /preview-link again and gets
// a fresh one. We split this from FORMS_HMAC_SECRET so the two flows can
// rotate independently.

import crypto from 'node:crypto';
import { paths, type Site } from '@typeroll/shared';

// Default to the 24h max: preview links are paste-and-reuse working URLs
// for design/content iteration, not throwaway one-shot tokens. A whole
// working day on a single mint is the intended ergonomics; callers can pass
// a shorter ttl_seconds when they want one.
const DEFAULT_TTL_SECONDS = 24 * 60 * 60;
const MAX_TTL_SECONDS = 24 * 60 * 60;

export interface PreviewTicket {
  org_id: string;
  site_id: string;
  version_id: string;
  /** Unix seconds when the token expires. */
  exp: number;
  /**
   * Include editor working copies (unsaved autosaved edits) in the render.
   * Signed into the token so the capability is fixed at mint time — a
   * holder of a saved-content link can't flip it to see unsaved work.
   * Absent = false (saved content only), which keeps old tokens valid.
   */
  wc?: boolean;
  /** Lists include draft pages and records. */
  dl?: boolean;
  /** Render with this platform render version instead of the site's own
   *  (previewing an upgrade). Signed, so a link can't be retargeted. */
  rv?: number;
  /** Content revision (publication content digest) when the link was made.
   *  A preview whose content has changed since says so, so two links can be
   *  compared only when they show the same revision. */
  cr?: string;
  id?: string;
  /** Session-authorized editor surface; never accepted by write APIs. */
  canvas?: { page_id?: string };
  /** The site's preview_epoch when the link was minted ('' when unset).
   *  Absent on links minted before epochs existed. */
  ep?: string;
  /** The person who minted the link (their user id). Absent on links minted by
   *  API keys and Extension installations, and on links minted before this
   *  field existed. With an external access provider the link works only
   *  while this person still reaches the site (minterReachesSite). */
  by?: string;
}

function getSecret(): string {
  const secret = process.env.PREVIEW_HMAC_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error(
      'PREVIEW_HMAC_SECRET is not set or is shorter than 32 characters. ' +
      'Generate one with `node -e "console.log(require(\'node:crypto\').randomBytes(32).toString(\'base64url\'))"`.',
    );
  }
  return secret;
}

export function isPreviewSigningConfigured(): boolean {
  const s = process.env.PREVIEW_HMAC_SECRET;
  return Boolean(s && s.length >= 32);
}

export function signPreviewTicket(args: {
  orgId: string;
  siteId: string;
  versionId: string;
  ttlSeconds?: number;
  includeWorkingCopies?: boolean;
  draftsInLists?: boolean;
  renderVersion?: number;
  contentRevision?: string;
  canvas?: { page_id?: string };
  /** The site's current preview_epoch. Omitted means none is set; a link
   *  minted so on a site that has one is refused. */
  previewEpoch?: string;
  /** The signed-in person minting the link; omitted for API keys and installations. */
  mintedBy?: string;
}): { token: string; expiresAt: string } {
  const ttl = Math.max(60, Math.min(MAX_TTL_SECONDS, args.ttlSeconds ?? DEFAULT_TTL_SECONDS));
  const ticket: PreviewTicket = {
    id: crypto.randomUUID(),
    ...(args.canvas ? { canvas: args.canvas } : {}),
    org_id: args.orgId,
    site_id: args.siteId,
    version_id: args.versionId,
    exp: Math.floor(Date.now() / 1000) + ttl,
    ...(args.includeWorkingCopies ? { wc: true } : {}),
    ...(args.draftsInLists ? { dl: true } : {}),
    ...(args.renderVersion !== undefined ? { rv: args.renderVersion } : {}),
    ...(args.contentRevision ? { cr: args.contentRevision } : {}),
    ep: args.previewEpoch ?? '',
    ...(args.mintedBy ? { by: args.mintedBy } : {}),
  };
  const payload = Buffer.from(JSON.stringify(ticket), 'utf8').toString('base64url');
  const sig = crypto.createHmac('sha256', getSecret()).update(payload).digest('base64url');
  return {
    token: `${payload}.${sig}`,
    expiresAt: new Date(ticket.exp * 1000).toISOString(),
  };
}

export function verifyPreviewToken(token: string | undefined | null): PreviewTicket | null {
  if (!token || typeof token !== 'string') return null;
  const dot = token.indexOf('.');
  if (dot < 1 || dot === token.length - 1) return null;
  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  let secret: string;
  try {
    secret = getSecret();
  } catch {
    return null;
  }
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  // Timing-safe compare on equal-length buffers.
  if (expected.length !== sig.length) return null;
  try {
    if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(sig))) return null;
  } catch {
    return null;
  }
  let ticket: PreviewTicket;
  try {
    ticket = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as PreviewTicket;
  } catch {
    return null;
  }
  if (typeof ticket?.exp !== 'number' || ticket.exp * 1000 < Date.now()) return null;
  if (typeof ticket.org_id !== 'string' || typeof ticket.site_id !== 'string' || typeof ticket.version_id !== 'string') {
    return null;
  }
  return ticket;
}

/** Longest a storage URL issued for preview media stays valid; revoking a
 * link or access cannot reach URLs already issued. */
export const PREVIEW_MEDIA_GRACE_SECONDS = 60;

/**
 * With an external access provider, whether the person who minted the link
 * still reaches its site. Core's own removal paths replace the site's
 * preview_epoch; a provider removes or lowers access on its side, where Core
 * sees nothing to react to, so the minter is asked about on every use. The
 * answer is the person's kept access answer (access-provider/external.ts,
 * ACCESS_CACHE_MS), so a link outlives its minter's access by at most that
 * long. Any access to the site keeps the link: a person with read access
 * previews the same content in the portal. A provider that cannot answer
 * throws AccessProviderFailure, as for a session: the request is refused and
 * the link works again once the provider answers. Links without a minter
 * (API keys, installations, links minted by an earlier release) and every
 * link under built-in access are not asked about.
 */
async function minterReachesSite(ticket: PreviewTicket): Promise<boolean> {
  if (typeof ticket.by !== 'string' || !ticket.by) return true;
  const { externalAccessActive, AccessProviderFailure } = await import('./access-provider');
  if (!externalAccessActive()) return true;
  const { resolvePersonalSite } = await import('./personal-site-access');
  try {
    return await resolvePersonalSite(ticket.by, ticket.org_id, ticket.site_id) !== null;
  } catch (error) {
    // The provider no longer answers for this person until they sign in again: nobody to hold the link for.
    if (error instanceof AccessProviderFailure && error.code === 'access_sign_in_required') return false;
    throw error;
  }
}

/** Revocation and the minter's access are checked on every page/media request;
 * signed URLs already issued live for at most PREVIEW_MEDIA_GRACE_SECONDS. */
export async function verifyActivePreviewToken(token: string | undefined | null): Promise<PreviewTicket | null> {
  const ticket = verifyPreviewToken(token);
  if (!ticket || !(await readOrganizationAccess(ticket.org_id)).can_write) return null;
  const { getStore } = await import('./datastore');
  const key = crypto.createHash('sha256').update(token!).digest('hex');
  const [revoked, site] = await Promise.all([
    getStore().getDoc(`preview_revocations/${key}`),
    typeof ticket.ep === 'string' ? getStore().getDoc<Site>(paths.site(ticket.org_id, ticket.site_id)) : null,
  ]);
  if (revoked) return null;
  // Links minted before epochs existed (no `ep`) expire within 24 hours.
  if (typeof ticket.ep === 'string' && (!site || (site.preview_epoch ?? '') !== ticket.ep)) return null;
  if (!await minterReachesSite(ticket)) return null;
  return ticket;
}

/** End every preview link of a site minted so far. */
export async function rotateSitePreviewEpoch(ownerOrgId: string, siteId: string): Promise<void> {
  const { getStore } = await import('./datastore');
  const store = getStore();
  const sitePath = paths.site(ownerOrgId, siteId);
  if (!await store.getDoc(sitePath)) return;
  await store.updateDoc(sitePath, { preview_epoch: crypto.randomUUID() });
}

/** End the preview links of every site an organization owns or is shared,
 *  when an organization API key is revoked. */
export async function rotateOrganizationPreviewEpochs(orgId: string): Promise<void> {
  const { getStore } = await import('./datastore');
  const { listSharedWithOrg } = await import('./shares');
  const [owned, shared] = await Promise.all([getStore().listDocs<Site>(paths.sites(orgId)), listSharedWithOrg(orgId)]);
  const targets = [
    ...owned.map((site) => [orgId, site.id] as const),
    ...shared.map((share) => [share.owner_org_id, share.site_id] as const),
  ];
  for (const [ownerOrgId, siteId] of targets) await rotateSitePreviewEpoch(ownerOrgId, siteId);
}

export async function revokePreviewToken(orgId: string, siteId: string, token: unknown) {
  const ticket = typeof token === 'string' && token.length < 8192 ? verifyPreviewToken(token) : null;
  if (!ticket || ticket.org_id !== orgId || ticket.site_id !== siteId) throw new Error('Preview link is expired or does not belong to this site.');
  const { getStore } = await import('./datastore');
  const key = crypto.createHash('sha256').update(token as string).digest('hex');
  await getStore().setDoc(`preview_revocations/${key}`, { org_id: orgId, site_id: siteId, expires_at: new Date(ticket.exp * 1000).toISOString() });
  return { revoked: true, media_grace_seconds: PREVIEW_MEDIA_GRACE_SECONDS };
}
