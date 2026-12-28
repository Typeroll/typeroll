// What Core does, on access, when the access provider no longer knows a
// person. Nothing here runs on a schedule: it happens when someone (or
// something acting for them) asks for that person's access.
//
// Two answers of the provider's `access` are told apart:
//
// - `sign_in_required`: the provider holds no usable link for the person.
//   That is also the answer for someone who only removed Typeroll's link or
//   must sign in again, so nothing of theirs is deleted. Their devices of the
//   Typeroll app are signed out: a device acts for a link that has ended, and
//   signing in again in a browser should not bring it back unasked. Browser
//   sessions are left alone, since the sign-in page that follows needs
//   nothing from them and a session that asks again gets the same answer.
//
// - `account_deleted`: the provider states that the account no longer exists
//   and never will again. Only then is the account removed here, exactly as
//   for the provider's account-deleted event (./access-events.ts), which this
//   makes up for when that event was lost. A provider that cannot tell a
//   deleted account from an unlinked one must answer `sign_in_required`.
//
// Only with provider-only sign-in, where the account is the provider's.

import { removingProviderDeletedPerson } from './sign-in';

export const ACCOUNT_DELETED_AT_PROVIDER = 'account_deleted';

/** Never throws: the caller refuses the request either way. */
export async function providerNoLongerKnows(userId: string, code: 'sign_in_required' | typeof ACCOUNT_DELETED_AT_PROVIDER): Promise<void> {
  try {
    const { signInMode } = await import('../identity/portal-auth');
    if (signInMode().kind !== 'provider_only') return;
    if (code === ACCOUNT_DELETED_AT_PROVIDER) {
      const { removeAccount } = await import('../account-deletion');
      const removal = await removingProviderDeletedPerson(userId, () => removeAccount({ userId }, 'provider'));
      console.log(JSON.stringify({ event: 'access_provider_account_gone', user_id: userId, removed: removal.ok, ...(removal.ok ? {} : { code: removal.code }) }));
      return;
    }
    const { revokeMobileDevices } = await import('../api-keys');
    const devices = await revokeMobileDevices(userId);
    if (devices) console.log(JSON.stringify({ event: 'access_provider_devices_signed_out', user_id: userId, devices }));
  } catch (error) {
    console.error(JSON.stringify({ event: 'access_provider_unlinked_cleanup_failed', code, error: error instanceof Error ? error.message.slice(0, 200) : 'unknown' }));
  }
}
