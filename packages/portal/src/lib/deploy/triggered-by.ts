import { paths, type Member } from '@typeroll/shared';
import { accessDecisions } from '../access-provider';
import { getStore } from '../datastore';
import { listSiteAccess } from '../site-members';

/**
 * The name to show for a publication a person started with their own
 * connection: their display name, else their email. Null for a key that
 * belongs to no person. `triggered_by` keeps the key's public prefix; this
 * never carries key material. A failed lookup leaves the name out and never
 * stops the publication.
 */
export async function apiTriggerName(ctx: { orgId: string; siteId: string; personalUserId?: string }): Promise<string | null> {
  const userId = ctx.personalUserId;
  if (!userId) return null;
  try {
    const member = await getStore().getDoc<Member>(`${paths.members(ctx.orgId)}/${userId}`);
    const own = member?.display_name?.trim() || member?.email?.trim();
    if (own) return own;
    const person = (await accessDecisions().organizationPeople(ctx.orgId, { actingUserId: userId })).find(entry => entry.user_id === userId);
    const known = person?.display_name?.trim() || person?.email?.trim();
    if (known) return known;
    const guest = (await listSiteAccess({ orgId: ctx.orgId, siteId: ctx.siteId })).members.find(entry => entry.user_id === userId);
    return guest?.display_name?.trim() || guest?.email?.trim() || null;
  } catch {
    return null;
  }
}
