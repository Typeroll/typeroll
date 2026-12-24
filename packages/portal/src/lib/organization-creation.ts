// Who may create an Organization on this installation.
//
//   ORGANIZATION_CREATION=open      anyone with a confirmed account (the default)
//   ORGANIZATION_CREATION=invited   nobody, once the installation has its first
//                                   Organization: people join through an
//                                   Organization or Site invitation instead
//
// Accounts are not limited by this setting: an Organization invitation is a
// link that names no address, so sign-up cannot tell an invited person from
// anyone else. An account without an Organization or Site reaches only
// /onboarding, which says the installation is by invitation.
//
// With an external access provider, Organizations come from the provider
// (lib/access-provider/organizations.ts) and this setting does not apply.

import { getStore } from './datastore';

export type OrganizationCreationMode = 'open' | 'invited';

export const ORGANIZATION_CREATION_BY_INVITATION = 'organization_creation_by_invitation';
export const ORGANIZATION_CREATION_REFUSAL = 'This installation is by invitation: ask a member of an Organization for an invite. New Organizations cannot be created here.';

/** A value that is neither `open` nor `invited` closes creation rather than leaving it open. */
export function organizationCreationMode(env: Record<string, string | undefined> = process.env): OrganizationCreationMode {
  const value = (env.ORGANIZATION_CREATION ?? '').trim().toLowerCase();
  if (!value || value === 'open') return 'open';
  if (value !== 'invited') console.error('[organization-creation] ORGANIZATION_CREATION must be open or invited; treating it as invited');
  return 'invited';
}

/**
 * Whether a new Organization may be created now. By invitation, only the
 * installation's first one, so its operator can start.
 */
export async function organizationCreationOpen(env: Record<string, string | undefined> = process.env): Promise<boolean> {
  if (organizationCreationMode(env) === 'open') return true;
  return (await getStore().listDocs('organizations', { limit: 1 })).length === 0;
}
