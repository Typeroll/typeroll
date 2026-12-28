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
import { translate, type InterfaceLanguage } from '@typeroll/shared';
import { PORTAL_CATALOGS } from '../../i18n';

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

type Values = Readonly<Record<string, string | number>>;
/** A sentence of the mails below (the `system.email.` messages) in the recipient's language. */
const say = (language: InterfaceLanguage, key: string, values?: Values): string => translate(PORTAL_CATALOGS, language, `system.email.${key}`, values);

// Each mail is written in the language given (lib/mail-language.ts chooses it: the recipient's own, else
// that of the person who caused the mail), and in English without one.

export function verificationMail(to: string, url: string, language: InterfaceLanguage = 'en'): AccountMail {
  return linkMail(to, say(language, 'verification.subject'), say(language, 'verification.intro'), say(language, 'verification.action'), url, say(language, 'verification.outro'));
}

export function passwordResetMail(to: string, url: string, language: InterfaceLanguage = 'en'): AccountMail {
  return linkMail(to, say(language, 'reset.subject'), say(language, 'reset.intro'), say(language, 'reset.action'), url, say(language, 'reset.outro'));
}

export function existingAccountSignUpMail(to: string, url: string, language: InterfaceLanguage = 'en'): AccountMail {
  return linkMail(to, say(language, 'existing.subject'), say(language, 'existing.intro'), say(language, 'existing.action'), url, say(language, 'existing.outro'));
}

/** What each role may do, as the invitation says it; any other role is invited to "work on" the site. */
const SITE_ROLE_INTRO: Record<string, string> = { viewer: 'site_invite.intro.viewer', editor: 'site_invite.intro.editor', builder: 'site_invite.intro.builder' };

/** An invitation to one site. Sent from the platform address; the organization and site are named in the text. */
export function siteInviteMail(to: string, invite: { siteName: string; organizationName: string; role: string; url: string; inviter?: string | null }, language: InterfaceLanguage = 'en'): AccountMail {
  const who = invite.inviter ? say(language, 'site_invite.who', { inviter: invite.inviter, organization: invite.organizationName }) : invite.organizationName;
  return linkMail(to, say(language, 'site_invite.subject', { site: invite.siteName }),
    say(language, Object.hasOwn(SITE_ROLE_INTRO, invite.role) ? SITE_ROLE_INTRO[invite.role]! : 'site_invite.intro.any', { who, site: invite.siteName }),
    say(language, 'site_invite.action'), invite.url, say(language, 'site_invite.outro'));
}

/** To the owners and administrators of the Organization a site is offered to: invite-like, it links to the review. */
export function siteTransferMail(to: string, transfer: { siteName: string; fromOrganization: string; toOrganization: string; url: string; expiresAt: string }, language: InterfaceLanguage = 'en'): AccountMail {
  const names = { from: transfer.fromOrganization, site: transfer.siteName, to: transfer.toOrganization };
  return linkMail(to, say(language, 'transfer.subject', names), say(language, 'transfer.intro', names),
    say(language, 'transfer.action'), transfer.url, say(language, 'transfer.outro', { to: transfer.toOrganization, date: transfer.expiresAt.slice(0, 10) }));
}
