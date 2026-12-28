// POST /api/account/delete (the form on /account/delete)
//   confirm_email=<the person's address>&password=<when the page asks for it>
//
// A person deletes their own account (lib/account-deletion.ts). Only with
// standard sign-in: with provider-only sign-in the account is the identity
// provider's and is deleted there. Only from the portal's own page, with a
// browser session: no API key, personal token, AI connection or device of the
// Typeroll app can delete an account. The person types their address, and
// confirms their password when their sign-in is more than ten minutes old
// (lib/password-confirmation.ts). Owning an Organization never refuses it: the
// page says which Organizations are left without a member or an owner.
// The answer is a redirect back to the page, which shows the result.

import type { APIRoute } from 'astro';
import { clearSession, getSession } from '../../../lib/auth';
import { requireAuthOrigin, limitAuthRequest, readAuthBody } from '../../../lib/auth-request';
import { removeAccount } from '../../../lib/account-deletion';
import { signInMode } from '../../../lib/identity/portal-auth';
import { ACCOUNT_DELETION_PATH } from '../../../lib/mobile-app';
import { confirmPassword } from '../../../lib/password-confirmation';
import { asksForPassword } from '../../../lib/recent-sign-in';

export const prerender = false;

const back = (result: string, more: Record<string, string> = {}) => new Response(null, { status: 303, headers: { Location: `${ACCOUNT_DELETION_PATH}?${new URLSearchParams({ result, ...more })}`, 'Cache-Control': 'no-store' } });

export const POST: APIRoute = async ({ request, cookies }) => {
  const origin = requireAuthOrigin(request);
  if (origin) return origin;
  const session = await getSession(cookies);
  if (!session) return new Response('Sign in again.', { status: 401, headers: { 'Cache-Control': 'no-store' } });
  if (signInMode().kind !== 'standard') return Response.json({ error: 'Your account is managed where you sign in.', code: 'account_managed_externally' }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
  if (session.authSource !== 'account') return Response.json({ error: 'This development identity has no account.', code: 'no_account' }, { status: 409, headers: { 'Cache-Control': 'no-store' } });
  const limited = await limitAuthRequest(`delete-account:${session.userId}`, 10, 600_000);
  if (limited) return limited;
  let form: URLSearchParams;
  try { form = new URLSearchParams(await readAuthBody(request)); } catch { return new Response('Invalid request.', { status: 400 }); }
  if ((form.get('confirm_email') ?? '').trim().toLowerCase() !== session.email.trim().toLowerCase()) return back('email_mismatch');
  const refused = await confirmPassword(session, form.get('password'));
  if (refused) {
    const { code } = await refused.clone().json().catch(() => ({})) as { code?: string };
    return asksForPassword(code) ? back(code!) : refused;
  }
  const removal = await removeAccount({ userId: session.userId, email: session.email, orgId: session.orgId }, 'core');
  if (!removal.ok) {
    // What already happened is said on the page: nothing for a refusal, ended credentials otherwise.
    if (removal.code !== 'try_again' || !removal.changed) return back('try_again');
    return back('try_again_signed_out', { ...(removal.left ? { left: String(removal.left) } : {}), ...(removal.invitationsRevoked ? { invitations: 'revoked' } : {}) });
  }
  clearSession(cookies);
  return back('deleted');
};
