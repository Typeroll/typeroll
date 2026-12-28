// Mail to the people of an Organization (invitations, a transfer to review, account messages, notices about
// access) in the recipient's own language, else in that of the person who caused it, else in English.

import { beforeEach, describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { existingAccountSignUpMail, passwordResetMail, siteInviteMail, siteTransferMail, verificationMail } from '../../lib/identity/account-mail';
import { LANGUAGE_COOKIE, saveInterfaceLanguage } from '../../lib/interface-language';
import { mailLanguage, ownMailLanguage } from '../../lib/mail-language';
import { withAccessRequest } from '../../lib/organization-access';

const url = 'https://portal.test/x';
const invite = { siteName: 'Acme', organizationName: 'Studio', role: 'editor', url, inviter: 'ann@studio.test' };
const transfer = { siteName: 'Acme', fromOrganization: 'Studio', toOrganization: 'Acme AB', url, expiresAt: '2026-12-31T08:00:00.000Z' };

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
});

describe('the language of a mail', () => {
  const inRequest = <T,>(headers: Record<string, string>, work: () => Promise<T>) => withAccessRequest(new Request('https://portal.test/api/sites/s/members', { headers }), work);

  it('is the recipient\'s own choice before anything else', async () => {
    await saveInterfaceLanguage('recipient', 'de');
    await saveInterfaceLanguage('sender', 'sv');
    expect(await inRequest({ cookie: `${LANGUAGE_COOKIE}=fr` }, () => mailLanguage({ recipientUserId: 'recipient', senderUserId: 'sender' }))).toBe('de');
  });

  it('is the sender\'s choice for a recipient without one, then the language of the request', async () => {
    await saveInterfaceLanguage('sender', 'sv');
    expect(await inRequest({ cookie: `${LANGUAGE_COOKIE}=fr` }, () => mailLanguage({ recipientUserId: 'new-person', senderUserId: 'sender' }))).toBe('sv');
    expect(await inRequest({ cookie: `${LANGUAGE_COOKIE}=fr` }, () => mailLanguage({ recipientUserId: 'new-person', senderUserId: 'someone' }))).toBe('fr');
    expect(await inRequest({ 'accept-language': 'nl-BE, en;q=0.5' }, () => mailLanguage({ recipientUserId: 'new-person' }))).toBe('nl');
  });

  it('is English when nobody chose and the request names no language', async () => {
    expect(await mailLanguage({ recipientUserId: 'new-person', senderUserId: 'someone' })).toBe('en');
    expect(await mailLanguage({ recipientEmail: 'nobody@example.test' })).toBe('en');
    expect(await inRequest({}, () => mailLanguage({}))).toBe('en');
  });

  it('is the recipient\'s choice or English for a notice nobody caused', async () => {
    await saveInterfaceLanguage('owner', 'es');
    expect(await inRequest({ cookie: `${LANGUAGE_COOKIE}=fr` }, () => ownMailLanguage('owner'))).toBe('es');
    expect(await inRequest({ cookie: `${LANGUAGE_COOKIE}=fr` }, () => ownMailLanguage('other'))).toBe('en');
    expect(await ownMailLanguage(null)).toBe('en');
  });
});

describe('the mails in English', () => {
  it('are word for word what they were', () => {
    expect(verificationMail('a@b.test', url)).toEqual({
      to: 'a@b.test', subject: 'Confirm your email address for Typeroll',
      text: `Confirm that this is your email address to finish setting up your Typeroll account.\n\nConfirm email address: ${url}\n\nThe link expires in one hour. If you did not create a Typeroll account, you can ignore this email.\n`,
      html: `<p>Confirm that this is your email address to finish setting up your Typeroll account.</p><p><a href="${url}">Confirm email address</a></p><p style="color:#666">The link expires in one hour. If you did not create a Typeroll account, you can ignore this email.</p>`,
    });
    expect(passwordResetMail('a@b.test', url).text).toBe(`Someone asked to reset the password for your Typeroll account.\n\nChoose a new password: ${url}\n\nThe link expires in one hour and signs you out everywhere once used. If you did not ask for this, you can ignore this email.\n`);
    expect(passwordResetMail('a@b.test', url).subject).toBe('Reset your Typeroll password');
    expect(existingAccountSignUpMail('a@b.test', url)).toMatchObject({
      subject: 'Someone tried to create a Typeroll account with your email address',
      text: `Someone tried to create a Typeroll account with this email address, which already has an account. No new account was created and your account was not changed.\n\nSign in or reset your password: ${url}\n\nIf this was you, sign in, or choose "Forgot password?" on the sign-in page. If it was not you, you can ignore this email.\n`,
    });
    expect(siteInviteMail('a@b.test', invite)).toMatchObject({
      subject: 'You are invited to Acme in Typeroll',
      text: `ann@studio.test at Studio invited you to edit the content of the website Acme in Typeroll. You get access to this one site only.\n\nAccept the invitation: ${url}\n\nSign in, or create a Typeroll account with this email address. The invitation can be used once and expires in a few days. If you were not expecting it, you can ignore this email.\n`,
    });
    expect(siteInviteMail('a@b.test', { ...invite, role: 'viewer', inviter: null }).text).toContain('Studio invited you to view the website Acme in Typeroll.');
    expect(siteInviteMail('a@b.test', { ...invite, role: 'builder' }).text).toContain('invited you to edit and design the website Acme in Typeroll.');
    expect(siteInviteMail('a@b.test', { ...invite, role: 'constructor' }).text).toContain('invited you to work on the website Acme in Typeroll.');
    expect(siteTransferMail('a@b.test', transfer)).toMatchObject({
      subject: 'Studio wants to transfer Acme to Acme AB in Typeroll',
      text: `Studio proposes to transfer the website Acme to your Organization Acme AB in Typeroll. Review what moves, what stays with Studio and what is revoked before you accept or decline.\n\nReview the transfer: ${url}\n\nAn owner or administrator of Acme AB can accept or decline it. The proposal expires on 2026-12-31. If you were not expecting it, you can ignore this email or decline it.\n`,
    });
  });
});

describe('the mails in Swedish', () => {
  it('are an invitation, a transfer and the account messages', () => {
    const invitation = siteInviteMail('a@b.test', invite, 'sv');
    expect(invitation.subject).toBe('Du är inbjuden till Acme i Typeroll');
    expect(invitation.text).toBe(`ann@studio.test på Studio har bjudit in dig att redigera innehållet på sajten Acme i Typeroll. Du får åtkomst till enbart den här sajten.\n\nTacka ja till inbjudan: ${url}\n\nLogga in, eller skapa ett Typeroll-konto med den här e-postadressen. Inbjudan kan användas en gång och går ut om några dagar. Om du inte väntade dig den kan du bortse från det här mejlet.\n`);
    expect(invitation.html).toContain(`<a href="${url}">Tacka ja till inbjudan</a>`);
    expect(siteInviteMail('a@b.test', { ...invite, inviter: null, role: 'viewer' }, 'sv').text).toContain('Studio har bjudit in dig att se sajten Acme i Typeroll.');
    const moved = siteTransferMail('a@b.test', transfer, 'sv');
    expect(moved.subject).toBe('Studio vill flytta Acme till Acme AB i Typeroll');
    expect(moved.text).toContain('Granska flytten: https://portal.test/x');
    expect(moved.text).toContain('Förslaget går ut 2026-12-31.');
    expect(verificationMail('a@b.test', url, 'sv').subject).toBe('Bekräfta din e-postadress för Typeroll');
    expect(passwordResetMail('a@b.test', url, 'sv').text).toContain(`Välj ett nytt lösenord: ${url}`);
    expect(existingAccountSignUpMail('a@b.test', url, 'sv').text).toContain('välj ”Glömt lösenordet?” på inloggningssidan');
  });
});

describe('the mails in every language', () => {
  it('have a subject and a body of their own, with every name filled in', () => {
    for (const language of INTERFACE_LANGUAGES) {
      const mails = [verificationMail('a@b.test', url, language), passwordResetMail('a@b.test', url, language), existingAccountSignUpMail('a@b.test', url, language),
        siteInviteMail('a@b.test', invite, language), siteInviteMail('a@b.test', { ...invite, role: 'viewer', inviter: null }, language), siteTransferMail('a@b.test', transfer, language)];
      for (const mail of mails) {
        expect(`${mail.subject}\n${mail.text}\n${mail.html}`, language).not.toMatch(/system\.email|[{}]|undefined/);
        expect(mail.text, language).toContain(url);
      }
      if (language === 'en') continue;
      const english = [verificationMail('a@b.test', url), passwordResetMail('a@b.test', url), existingAccountSignUpMail('a@b.test', url), siteInviteMail('a@b.test', invite), siteInviteMail('a@b.test', { ...invite, role: 'viewer', inviter: null }), siteTransferMail('a@b.test', transfer)];
      mails.forEach((mail, index) => { expect(mail.subject, language).not.toBe(english[index]!.subject); expect(mail.text, language).not.toBe(english[index]!.text); });
    }
  });

  it('name the sign-in page\'s own link for a forgotten password', () => {
    for (const language of INTERFACE_LANGUAGES.filter(code => code !== 'en')) {
      // Read from the catalog files of the sign-in page, so the two cannot drift apart.
      expect(existingAccountSignUpMail('a@b.test', url, language).text, language).toMatch(/[”»“« ‘][^.]*\?[ ]?[”»“’]/);
    }
  });
});
