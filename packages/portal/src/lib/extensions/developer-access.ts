import type { AstroCookies } from 'astro';
import { json, requireOrganizationOwnerOrAdmin } from '../access';
import { requireAnyApiKey } from '../api-auth';

export type DeveloperAccessResult =
  | { ok: true; orgId: string; actorId: string }
  | { ok: false; response: Response };

/** Cookie auth for the portal and org-scoped API-key auth for the CLI. */
export async function requireDeveloperAccess(
  request: Request,
  cookies: AstroCookies,
): Promise<DeveloperAccessResult> {
  if (request.headers.get('authorization')?.toLowerCase().startsWith('bearer ')) {
    const key = await requireAnyApiKey(request);
    if (!key.ok) return key;
    if (key.value.tokenSiteId !== null) {
      return { ok: false, response: json({ error: 'Developer API requires an organization-scoped API key' }, 403) };
    }
    return { ok: true, orgId: key.value.tokenOrgId, actorId: `api:${key.value.keyPrefix}` };
  }
  // Developer credentials: an owner or admin role, also without role enforcement.
  const session = await requireOrganizationOwnerOrAdmin(cookies, 'Only Organization owners and admins can manage Extensions.');
  if (!session.ok) return session;
  return { ok: true, orgId: session.value.orgId, actorId: session.value.userId };
}
