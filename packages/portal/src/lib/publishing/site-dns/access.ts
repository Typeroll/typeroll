// Who may see and change a site's DNS records, one answer for the portal,
// the public API (and MCP, which calls it) and the platform operator:
//
//   - owners and administrators of the organization that owns the site:
//     `manage` (records, CAA, enabling DNS, protection rules). Their member
//     role is read as it is, whether or not the organization enforces roles;
//   - site members with the `dns` capability: `edit` (records except CAA);
//   - with an external access provider, other people it grants `dns` on the
//     site (its group): `edit` as well;
//   - organization and site API keys of the owning organization: `view`
//     only. Changes need a person, so every change has a name in the log;
//   - shares, other organization members, site members without `dns` and
//     Extension credentials: nothing.
//
// The capability gate of lib/site-authority.ts runs first, so a site member
// without `dns` gets the same `capability_required` refusal everywhere.

import { paths, roleCanManageOrganization, type Member, type SiteDnsAccessLevel } from '@typeroll/shared';
import { json, type GuardResult, type SiteContext } from '../../access';
import { apiError, isApiSiteOwner, type ApiContext } from '../../api-auth';
import { getStore } from '../../datastore';
import { requireApiSiteCapability, requireSiteCapability } from '../../site-authority';
import { readSiteMember } from '../../site-member-access';
import { accessDecisions } from '../../access-provider';

export interface SiteDnsActor {
  kind: 'org_member' | 'site_member' | 'key' | 'platform_admin';
  id: string;
  email: string | null;
  level: SiteDnsAccessLevel;
  /** A person acts (session, personal connection or platform administrator). Only people change records. */
  person: boolean;
  /** Enabling DNS and protection rules: organization owners and administrators. */
  canConfigure: boolean;
  via: 'portal' | 'api' | 'operator';
  /** Platform administrators give one for every change. */
  reason?: string | null;
}

const SHARE_REFUSED = 'DNS records are managed by the organization that owns this site and by people it gives DNS access. A shared site does not include DNS.';
const ROLE_REFUSED = 'Only owners and administrators of the organization, and people given DNS access to this site, manage its DNS records.';

async function member(orgId: string, userId: string): Promise<Pick<Member, 'role' | 'email'> | null> {
  // With an external access provider the role is the provider's (lib/access-provider); it keeps no address here.
  if (!accessDecisions().managesMembership) {
    const role = await accessDecisions().organizationRole(userId, orgId);
    return role ? { role, email: undefined as unknown as string } : null;
  }
  return getStore().getDoc<Member>(`${paths.members(orgId)}/${userId}`);
}

export async function sessionDnsActor(ctx: SiteContext): Promise<GuardResult<SiteDnsActor>> {
  if (ctx.access === 'share') return { ok: false, response: json({ error: SHARE_REFUSED, code: 'dns_share_not_allowed' }, 403) };
  const capability = requireSiteCapability(ctx, 'dns');
  if (!capability.ok) return capability;
  const userId = ctx.session.userId;
  if (ctx.access === 'site_member') {
    const record = await readSiteMember(ctx.owner_org_id, ctx.site.id, userId);
    return { ok: true, value: { kind: 'site_member', id: userId, email: record?.email ?? ctx.session.email ?? null, level: 'edit', person: true, canConfigure: false, via: 'portal' } };
  }
  const own = await member(ctx.owner_org_id, userId);
  if (own && roleCanManageOrganization(own.role)) {
    return { ok: true, value: { kind: 'org_member', id: userId, email: own.email ?? ctx.session.email ?? null, level: 'manage', person: true, canConfigure: true, via: 'portal' } };
  }
  // The provider granted `dns` on this Site (checked above): records, like a site member given DNS access.
  if (!accessDecisions().managesMembership) {
    return { ok: true, value: { kind: 'org_member', id: userId, email: ctx.session.email ?? null, level: 'edit', person: true, canConfigure: false, via: 'portal' } };
  }
  return { ok: false, response: json({ error: ROLE_REFUSED, code: 'dns_role_required' }, 403) };
}

export async function apiDnsActor(ctx: ApiContext): Promise<GuardResult<SiteDnsActor>> {
  const refuse = (error: string, code: string) => ({ ok: false as const, response: apiError(error, 403, ctx, { code }) });
  if (ctx.extensionIdentity) return refuse('Extension credentials cannot reach DNS records.', 'dns_not_allowed');
  if (ctx.access === 'share') return refuse(SHARE_REFUSED, 'dns_share_not_allowed');
  const capability = requireApiSiteCapability(ctx, 'dns');
  if (!capability.ok) return capability;
  if (ctx.access === 'site_member') {
    if (!ctx.personalUserId) return refuse(ROLE_REFUSED, 'dns_role_required');
    const record = await readSiteMember(ctx.orgId, ctx.siteId, ctx.personalUserId);
    return { ok: true, value: { kind: 'site_member', id: ctx.personalUserId, email: record?.email ?? null, level: 'edit', person: true, canConfigure: false, via: 'api' } };
  }
  if (!await isApiSiteOwner(ctx)) return refuse(SHARE_REFUSED, 'dns_share_not_allowed');
  if (ctx.personalUserId) {
    const own = await member(ctx.orgId, ctx.personalUserId);
    if (!own || !roleCanManageOrganization(own.role)) {
      // The provider granted `dns` on this Site (checked above): records, like a site member given DNS access.
      if (!accessDecisions().managesMembership) {
        return { ok: true, value: { kind: 'org_member', id: ctx.personalUserId, email: null, level: 'edit', person: true, canConfigure: false, via: 'api' } };
      }
      return refuse(ROLE_REFUSED, 'dns_role_required');
    }
    return { ok: true, value: { kind: 'org_member', id: ctx.personalUserId, email: own.email ?? null, level: 'manage', person: true, canConfigure: true, via: 'api' } };
  }
  return { ok: true, value: { kind: 'key', id: `api_key:${ctx.keyPrefix}`, email: null, level: 'view', person: false, canConfigure: false, via: 'api' } };
}

/** A platform administrator through the operator: records like an organization administrator, never the settings. */
export function platformDnsActor(operator: { id: string; email?: string | null }, reason: string | null): SiteDnsActor {
  return { kind: 'platform_admin', id: operator.id, email: operator.email ?? null, level: 'manage', person: true, canConfigure: false, via: 'operator', reason };
}
