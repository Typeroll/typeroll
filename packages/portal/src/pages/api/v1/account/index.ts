// GET   /api/v1/account            the signed-in person, as the Typeroll app shows them
// PATCH /api/v1/account  { name }   change their name (standard sign-in only)
//
// Only a device of the Typeroll app (lib/mobile-account.ts).

import type { APIRoute } from 'astro';
import { changeDisplayName, displayName, MAX_DISPLAY_NAME, nameManagedHere } from '../../../../lib/account-security';
import { signInMode } from '../../../../lib/identity/portal-auth';
import { accountDeletionUrl } from '../../../../lib/mobile-app';
import { accountJson, auditAccountChange, requireMobileDevice, type MobilePerson } from '../../../../lib/mobile-account';
import { organizationCreationOpen } from '../../../../lib/organization-creation';
import { accessDecisions } from '../../../../lib/access-provider';

export const prerender = false;

async function account(request: Request, person: MobilePerson, name = person.displayName) {
  const mode = signInMode().kind;
  const deletion = accountDeletionUrl(request, mode === 'misconfigured' ? 'unavailable' : mode);
  const managesMembership = accessDecisions().managesMembership;
  return {
    account: {
      id: person.userId, email: person.email, name,
      name_editable: nameManagedHere(),
      can_create_organization: managesMembership && await organizationCreationOpen(),
      can_accept_invitations: managesMembership,
      ...(deletion ? { account_deletion_url: deletion } : {}),
    },
    device_id: person.deviceId,
  };
}

export const GET: APIRoute = async ({ request }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  return accountJson(await account(request, guard.value));
};

export const PATCH: APIRoute = async ({ request }) => {
  const guard = await requireMobileDevice(request);
  if (!guard.ok) return guard.response;
  if (!nameManagedHere()) return accountJson({ error: 'Your name is managed where you sign in.', code: 'name_managed_externally' }, 409);
  const name = displayName((await request.json().catch(() => null) as { name?: unknown } | null)?.name);
  if (!name) return accountJson({ error: `Enter a name of at most ${MAX_DISPLAY_NAME} characters.`, code: 'name_invalid' }, 400);
  await changeDisplayName(guard.value, name);
  await auditAccountChange(request, guard.value, { action: 'rename', status: 200 });
  return accountJson(await account(request, guard.value, name));
};
