// The language of a mail the portal sends to a person of an Organization (an
// invitation, a transfer to review, an account message, a notice about access).
//
// The recipient's own choice decides when they have an account with one
// (lib/interface-language.ts). Otherwise the mail is written in the language
// of the person who caused it: their stored choice, else the language of the
// request that is sending it. English when nothing says otherwise.
//
// Mail to a Site's visitors is not this: it follows the Site's language.
import type { InterfaceLanguage } from '@typeroll/shared';
import { storedInterfaceLanguage } from './interface-language';
import { currentRequestLanguage } from './request-language';
import { logSkipped } from './runtime/error-log';

export interface MailParties {
  /** The recipient's account, when it is known. */
  recipientUserId?: string | null;
  /** The recipient's address, to find their account by when it is not known. */
  recipientEmail?: string | null;
  /** The person who caused the mail (who invited, who proposed), when there is one. */
  senderUserId?: string | null;
}

/** A stored choice, or null: a mail is still sent when the choice cannot be read. */
async function chosen(userId: string | null | undefined): Promise<InterfaceLanguage | null> {
  if (!userId) return null;
  try { return await storedInterfaceLanguage(userId); }
  catch (error) { logSkipped('mail-language/stored', error); return null; }
}

/** The account that signs in with an address, or null when there is none or it cannot be looked up. */
async function accountOf(email: string | null | undefined): Promise<string | null> {
  const address = email?.trim().toLowerCase();
  if (!address) return null;
  try {
    const { getPortalAuth } = await import('./identity/portal-auth');
    const auth = getPortalAuth();
    if (!auth) return null;
    const found = await (await auth.$context).internalAdapter.findUserByEmail(address);
    return found?.user.id ?? null;
  } catch (error) { logSkipped('mail-language/account', error); return null; }
}

/** For a mail nobody caused (a notice sent on a schedule): the recipient's own choice, else English. */
export async function ownMailLanguage(recipientUserId: string | null | undefined): Promise<InterfaceLanguage> {
  return await chosen(recipientUserId) ?? 'en';
}

export async function mailLanguage(parties: MailParties): Promise<InterfaceLanguage> {
  return await chosen(parties.recipientUserId ?? await accountOf(parties.recipientUserId ? null : parties.recipientEmail))
    ?? await chosen(parties.senderUserId)
    ?? currentRequestLanguage()
    ?? 'en';
}
