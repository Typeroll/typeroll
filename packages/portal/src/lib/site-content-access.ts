// Which content types a limited editor may change on a site while an external
// access provider decides access. The provider grants `typeroll.site.content`
// (the person is limited); the choice of types is the site's own and lives
// here, because the provider knows nothing about a site's content types.
//
// A choice is made for an invited address before the person arrives. It is
// stored under a digest of the address and moves to the person the first time
// they reach the site with an account that has that address. Without a choice
// the person changes nothing.

import { createHash } from 'node:crypto';
import { normalizeContentLimit, paths, type SiteContentAccess } from '@typeroll/shared';
import { getStore } from './datastore';
import { isIdSegment } from './id-segment';
import { PORTAL_AUTH_PREFIX } from './identity/constants';

const invitedKey = (orgId: string, siteId: string, email: string) =>
  `invited-${createHash('sha256').update(`${orgId}\0${siteId}\0${email.trim().toLowerCase()}`).digest('hex')}`;

async function readEntry(orgId: string, siteId: string, key: string): Promise<string[] | null> {
  const doc = await getStore().getDoc<SiteContentAccess>(paths.siteContentAccessEntry(orgId, siteId, key));
  return doc ? normalizeContentLimit(doc.content_types) : null;
}

const entry = (contentTypes: string[], by: string, now: number): SiteContentAccess =>
  ({ content_types: contentTypes, updated_at: new Date(now).toISOString(), updated_by: by, schema_version: 1 });

/** The confirmed address of an active account here, or null. */
async function confirmedEmail(userId: string): Promise<string | null> {
  const account = await getStore().getDoc<{ email?: unknown; emailVerified?: unknown; disabled?: unknown }>(`${PORTAL_AUTH_PREFIX}_user/${userId}`);
  return account && account.disabled !== true && account.emailVerified === true && typeof account.email === 'string' ? account.email : null;
}

/**
 * The content types chosen for a person, or null when nobody chose any. A
 * choice made for their invited address is the newer one: it is moved to them.
 */
export async function contentTypesFor(orgId: string, siteId: string, userId: string): Promise<string[] | null> {
  if (![orgId, siteId, userId].every(isIdSegment)) return null;
  const [own, address] = await Promise.all([readEntry(orgId, siteId, userId), confirmedEmail(userId)]);
  if (!address) return own;
  const key = invitedKey(orgId, siteId, address);
  const invited = await readEntry(orgId, siteId, key);
  if (!invited) return own;
  const store = getStore();
  await store.setDoc(paths.siteContentAccessEntry(orgId, siteId, userId), entry(invited, 'invitation', Date.now()) as unknown as Record<string, unknown>);
  await store.deleteDoc(paths.siteContentAccessEntry(orgId, siteId, key));
  return invited;
}

/** Choose the content types of a person, replacing what their invitation said. */
export async function setContentTypes(args: { orgId: string; siteId: string; userId: string; email: string | null; contentTypes: string[]; by: string; now?: number }): Promise<void> {
  const store = getStore();
  await store.setDoc(paths.siteContentAccessEntry(args.orgId, args.siteId, args.userId), entry(args.contentTypes, args.by, args.now ?? Date.now()) as unknown as Record<string, unknown>);
  if (args.email) await store.deleteDoc(paths.siteContentAccessEntry(args.orgId, args.siteId, invitedKey(args.orgId, args.siteId, args.email)));
}

/** Choose them for an invited address, before the person has an account here. Null forgets the choice. */
export async function setInvitedContentTypes(args: { orgId: string; siteId: string; email: string; contentTypes: string[] | null; by: string; now?: number }): Promise<void> {
  const path = paths.siteContentAccessEntry(args.orgId, args.siteId, invitedKey(args.orgId, args.siteId, args.email));
  if (args.contentTypes === null) await getStore().deleteDoc(path);
  else await getStore().setDoc(path, entry(args.contentTypes, args.by, args.now ?? Date.now()) as unknown as Record<string, unknown>);
}

export const invitedContentTypes = (orgId: string, siteId: string, email: string): Promise<string[] | null> =>
  readEntry(orgId, siteId, invitedKey(orgId, siteId, email));
