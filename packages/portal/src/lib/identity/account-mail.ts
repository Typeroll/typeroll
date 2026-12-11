// Account mail (email confirmation, password reset) through the platform's
// own email provider. ACCOUNT_EMAIL is a secret JSON value:
//   {"type":"postmark","from":"Typeroll <no-reply@typeroll.com>","config":{"server_token":"…"}}
// `type` is any registered provider (postmark, ses, smtp) and `config` holds
// its fields in plain text; it is never written to the store.
//
// Without ACCOUNT_EMAIL, local development prints the link instead of sending
// it; any production-mode server refuses, so a link is never lost silently.
// ACCOUNT_EMAIL=log does the same for a local Worker (`wrangler dev`, where
// NODE_ENV is production), and only on an http://localhost portal.

import '../email/providers';
import { getProvider } from '../email/provider';
import type { EmailMessage } from '../email/types';
import { restrictRecipients } from '../email/recipient-policy';

export interface AccountMail { to: string; subject: string; text: string; html: string }
export type AccountMailSender = (mail: AccountMail) => Promise<void>;

let override: AccountMailSender | null = null;

/** Test-only: capture account mail instead of sending it. */
export function _setAccountMailSenderForTests(sender: AccountMailSender | null): void {
  override = sender;
}

export function isAccountMailConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return !!env.ACCOUNT_EMAIL?.trim();
}

export async function sendAccountMail(mail: AccountMail): Promise<void> {
  // A restricted installation (a test environment) never mails anyone else. Not an error:
  // the account flow goes on, and the link is not logged.
  if (!restrictRecipients({ to: mail.to }).message) {
    console.info(JSON.stringify({ event: 'mail_withheld', kind: 'account', subject: mail.subject }));
    return;
  }
  if (override) return override(mail);
  const raw = process.env.ACCOUNT_EMAIL?.trim();
  const localWorker = raw === 'log' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(process.env.PORTAL_PUBLIC_URL?.trim() ?? '');
  if (!raw || localWorker) {
    if (!localWorker && process.env.NODE_ENV === 'production') throw new Error('Account email is not configured');
    console.info(`[account-mail] ${mail.subject} → ${mail.to}\n${mail.text}`);
    return;
  }
  const settings = JSON.parse(raw) as { type?: unknown; from?: unknown; reply_to?: unknown; config?: Record<string, unknown> };
  const provider = typeof settings.type === 'string' ? getProvider(settings.type) : undefined;
  if (!provider || typeof settings.from !== 'string' || !settings.from) throw new Error('ACCOUNT_EMAIL needs a known provider type and a From address');
  const values: Record<string, unknown> = {};
  for (const field of provider.fields) values[field.key] = settings.config?.[field.key] ?? field.default ?? '';
  const message: EmailMessage = { from: settings.from, to: mail.to, subject: mail.subject, text: mail.text, html: mail.html };
  const result = await provider.send({ from: settings.from, replyTo: typeof settings.reply_to === 'string' ? settings.reply_to : undefined, values }, message);
  if (!result.ok) throw new Error(`Account email was not accepted: ${result.error ?? 'unknown error'}`);
}

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));

function linkMail(to: string, subject: string, intro: string, action: string, url: string, outro: string): AccountMail {
  return {
    to, subject,
    text: `${intro}\n\n${action}: ${url}\n\n${outro}\n`,
    html: `<p>${escapeHtml(intro)}</p><p><a href="${escapeHtml(url)}">${escapeHtml(action)}</a></p><p style="color:#666">${escapeHtml(outro)}</p>`,
  };
}

export function verificationMail(to: string, url: string): AccountMail {
  return linkMail(to, 'Confirm your email address for Typeroll',
    'Confirm that this is your email address to finish setting up your Typeroll account.',
    'Confirm email address', url,
    'The link expires in one hour. If you did not create a Typeroll account, you can ignore this email.');
}

export function passwordResetMail(to: string, url: string): AccountMail {
  return linkMail(to, 'Reset your Typeroll password',
    'Someone asked to reset the password for your Typeroll account.',
    'Choose a new password', url,
    'The link expires in one hour and signs you out everywhere once used. If you did not ask for this, you can ignore this email.');
}

export function existingAccountSignUpMail(to: string, url: string): AccountMail {
  return linkMail(to, 'Someone tried to create a Typeroll account with your email address',
    'Someone tried to create a Typeroll account with this email address, which already has an account. No new account was created and your account was not changed.',
    'Sign in or reset your password', url,
    'If this was you, sign in, or choose "Forgot password?" on the sign-in page. If it was not you, you can ignore this email.');
}

const SITE_ROLE_WORDS: Record<string, string> = { viewer: 'view', editor: 'edit the content of', builder: 'edit and design' };

/** An invitation to one site. Sent from the platform address; the organization and site are named in the text. */
export function siteInviteMail(to: string, invite: { siteName: string; organizationName: string; role: string; url: string; inviter?: string | null }): AccountMail {
  const who = invite.inviter ? `${invite.inviter} at ${invite.organizationName}` : invite.organizationName;
  return linkMail(to, `You are invited to ${invite.siteName} in Typeroll`,
    `${who} invited you to ${SITE_ROLE_WORDS[invite.role] ?? 'work on'} the website ${invite.siteName} in Typeroll. You get access to this one site only.`,
    'Accept the invitation', invite.url,
    'Sign in, or create a Typeroll account with this email address. The invitation can be used once and expires in a few days. If you were not expecting it, you can ignore this email.');
}

/** To the owners and administrators of the Organization a site is offered to: invite-like, it links to the review. */
export function siteTransferMail(to: string, transfer: { siteName: string; fromOrganization: string; toOrganization: string; url: string; expiresAt: string }): AccountMail {
  return linkMail(to, `${transfer.fromOrganization} wants to transfer ${transfer.siteName} to ${transfer.toOrganization} in Typeroll`,
    `${transfer.fromOrganization} proposes to transfer the website ${transfer.siteName} to your Organization ${transfer.toOrganization} in Typeroll. Review what moves, what stays with ${transfer.fromOrganization} and what is revoked before you accept or decline.`,
    'Review the transfer', transfer.url,
    `An owner or administrator of ${transfer.toOrganization} can accept or decline it. The proposal expires on ${transfer.expiresAt.slice(0, 10)}. If you were not expecting it, you can ignore this email or decline it.`);
}
