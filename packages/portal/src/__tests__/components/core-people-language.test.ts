// The shared people, email and hosting parts (invitations, the managed people
// list, the content type choice, the password confirmation, outgoing email,
// Hosting Groups and the hosting migration) read in the person's interface
// language when a page gives them labels, and in English without.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { INTERFACE_LANGUAGES } from '@typeroll/shared';
import AccessInvitations from '../../components/AccessInvitations';
import { groupKind, groupsManagedText, invitationDetail, ownGroupText, revokedOutcome } from '../../components/access-invitations-model';
import { ContentTypeChoice } from '../../components/ContentTypeChoice';
import PasswordConfirmation from '../../components/PasswordConfirmation';
import HostingGroups, { SiteHostingGroup } from '../../components/HostingGroups';
import { HOSTING_NO_PUBLISH_TEXT } from '../../components/HostingMigrationCard';
import { inviteProblems, inviteStateLabel, memberApiError } from '../../components/members-model';
import { richLabel } from '../../components/rich-label';
import type { AccessInvitation, AccessInvitationRole } from '../../lib/access-provider/contract';
import { PORTAL_CATALOGS, translator } from '../../i18n';
import { coreLabels } from '../../i18n/core';

const source = (path: string) => fs.readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');
const ROLES: AccessInvitationRole[] = [{ id: 'admin', name: 'Administrator', internal: true }, { id: 'client_editor', name: 'Client editor', internal: false }];
const invitation = (over: Partial<AccessInvitation> = {}): AccessInvitation => ({
  id: 'inv_1', email: 'new@example.test', role_id: 'client_editor', group_id: 'client', state: 'pending',
  created_at: '2026-12-18T10:00:00.000Z', expires_at: '2026-12-25T10:00:00.000Z', revision: 1, email_status: 'sent', ...over,
});
type Props = Parameters<typeof AccessInvitations>[0];
const invitations = (over: Partial<Props> = {}) => renderToStaticMarkup(createElement(AccessInvitations, {
  orgId: 'acme', organizationName: 'Acme', group: null, reach: { sites: [{ id: 'main', name: 'Main' }], others: 0 }, roles: ROLES, providerName: 'Example Accounts', initial: [], ...over,
}));
const sv = translator('sv');

describe('the invitation form in Swedish', () => {
  const labels = coreLabels('sv', 'invitations');

  it('has its headings, fields and buttons translated', () => {
    const html = invitations({ labels, initial: [invitation()] });
    for (const text of ['Bjud in personer', '>E-post</label>', '<legend>Roll</legend>', 'Utanför organisationen', 'Gör personen till administratör för hela Acme.', 'Skicka inbjudan', 'Väntande inbjudningar',
      'aria-label="Återkalla inbjudan till new@example.test"', '>Återkalla</button>', 'Skickad 18 dec. 2026 · gäller till 25 dec. 2026']) expect(html, text).toContain(text);
    for (const english of ['Invite people', 'Send invitation', 'Pending invitations', 'Revoke']) expect(html).not.toContain(english);
    // What the provider and people named stays.
    expect(html).toContain('Client editor');
  });

  it('says whom an invitation reaches, with the Site name emphasized where the language puts it', () => {
    const shared = { labels, site: { id: 'shop', name: 'Shop' }, group: 'client', reach: { sites: [{ id: 'blog', name: 'Blog' }, { id: 'shop', name: 'Shop' }], others: 2 } };
    expect(invitations({ ...shared, reach: { sites: [{ id: 'shop', name: 'Shop' }], others: 0 } })).toContain('Personen får åtkomst till <strong>Shop</strong> och ingen annan sajt.');
    expect(invitations(shared)).toContain('<strong>Shop</strong> delar åtkomstgrupp med andra sajter.');
    expect(invitations(shared)).toContain('<li>och 2 till</li>');
    const workspace = invitations({ ...shared, ownGroup: { href: null }, groupWords: { singular: 'workspace', plural: 'workspaces' } });
    expect(workspace).toContain('<strong>Shop</strong> delar arbetsyta med andra sajter.');
    expect(workspace).toContain('Flytta den först till en egen arbetsyta. Arbetsytor hanteras i Example Accounts.');
    expect(invitations({ ...shared, ownGroup: { href: '/move' } })).toContain('Vill du ge åtkomst till bara den här sajten? <a href="/move">Flytta den först till en egen åtkomstgrupp</a>.');
  });

  it('keeps another provider word for the group, in the sentence made for it', () => {
    const words = { singular: 'team', plural: 'teams' };
    expect(groupKind(words)).toBe('custom');
    expect(ownGroupText(words)).toEqual(['To give access to only this Site, first ', 'move it to a team of its own', '.']);
    expect(ownGroupText(words, sv).join('')).toBe('Vill du ge åtkomst till bara den här sajten? Flytta den först till en egen grupp (a team).');
    expect(groupsManagedText(words, 'Example Accounts')).toBe('Teams are managed in Example Accounts.');
    expect(groupsManagedText(words, 'Example Accounts', sv)).toBe('Teams hanteras i Example Accounts.');
  });

  it('describes an invitation and what became of it', () => {
    expect(invitationDetail(invitation({ email_status: 'failed' }), 'sv', sv)).toBe('Mejlet kunde inte skickas. Återkalla inbjudan och bjud in personen igen. Gäller till 25 dec. 2026');
    expect(invitationDetail(invitation({ email_status: 'failed' }), 'en-GB')).toBe('The email could not be sent. Revoke the invitation and invite the person again. Valid until 25 Dec 2026');
    expect(revokedOutcome(invitation({ state: 'accepted' }), sv)).toBe('new@example.test har redan tackat ja till inbjudan.');
    expect(revokedOutcome(undefined, sv)).toBe('Inbjudan finns inte längre.');
  });

  it('is English, as before, without labels', () => {
    const html = invitations({ initial: [invitation()] });
    for (const text of ['Invite people', '>Email</label>', '<legend>Role</legend>', 'Outside the organization', 'Send invitation', 'Pending invitations', '>Revoke</button>']) expect(html, text).toContain(text);
  });
});

describe('the small shared fields', () => {
  it('offer all content or chosen content types in the language given', () => {
    const props = { options: [{ id: 'post', label: 'Posts' }], value: [] as string[], onChange: () => {}, idPrefix: 'x' };
    const swedish = renderToStaticMarkup(createElement(ContentTypeChoice, { ...props, labels: coreLabels('sv', 'content_choice') }));
    for (const text of ['Får ändra', 'Allt innehåll', 'Bara vissa innehållstyper', '>Innehållstyper</legend>', 'Posts']) expect(swedish, text).toContain(text);
    const english = renderToStaticMarkup(createElement(ContentTypeChoice, props));
    for (const text of ['May change', 'All content', 'Only some content types', '>Content types</legend>']) expect(english, text).toContain(text);
  });

  it('ask for the password in the language given', () => {
    const props = { value: '', onChange: () => {} };
    expect(renderToStaticMarkup(createElement(PasswordConfirmation, { ...props, labels: coreLabels('sv', 'password_confirmation') }))).toContain('<span>Bekräfta ditt lösenord</span>');
    expect(renderToStaticMarkup(createElement(PasswordConfirmation, props))).toContain('<span>Confirm your password</span>');
  });

  it('give the members page its problems, invite states and errors in the language given', () => {
    const labels = coreLabels('sv', 'members');
    const draft = { role: 'owner' as const, email: 'nope', ttlDays: 31, maxUses: 0 };
    expect(inviteProblems(draft, labels)).toEqual({ role: 'Välj Administratör, Byggare eller Redaktör.', email: 'Ange en e-postadress eller lämna fältet tomt.', ttlDays: 'Mellan 1 och 30 dagar.', maxUses: 'Mellan 1 och 50 personer.' });
    expect(inviteProblems(draft).role).toBe('Choose Administrator, Builder or Editor.');
    expect(inviteStateLabel('revoked', labels)).toBe('Återkallad');
    expect(inviteStateLabel('revoked')).toBe('Revoked');
    expect(memberApiError({ code: 'last_owner' }, 409, 'x', labels)).toBe('En organisation behöver minst en ägare. Gör först någon annan till ägare.');
    expect(memberApiError(null, 500, 'Changing')).toBe('Changing failed (500).');
  });

  it('place emphasis and values from a catalog text without parsing the values', () => {
    const html = renderToStaticMarkup(createElement('p', null, richLabel('Till <strong>{site}</strong> och <code>KEY</code>.', { site: '<b>Shop</b>' })));
    expect(html).toBe('<p>Till <strong>&lt;b&gt;Shop&lt;/b&gt;</strong> och <code>KEY</code>.</p>');
  });
});

describe('the hosting parts', () => {
  it('show Hosting Groups in the language given, and in English without labels', () => {
    const swedish = renderToStaticMarkup(createElement(HostingGroups, { labels: coreLabels('sv', 'hosting') }));
    for (const text of ['<h2>Hostinggrupper</h2>', 'aria-label="Hostinggrupper"', 'Lägg till hostinggrupp', 'Gruppnamn', 'Adressbas för sajter', 'DNS-hantering', 'Använd organisationens DNS-anslutning', 'Skapa hostinggrupp']) expect(swedish, text).toContain(text);
    const english = renderToStaticMarkup(createElement(HostingGroups, {}));
    for (const text of ['<h2>Hosting Groups</h2>', 'Add Hosting Group', 'Group name', 'Site address base', 'DNS management', 'Create Hosting Group']) expect(english, text).toContain(text);
    expect(renderToStaticMarkup(createElement(SiteHostingGroup, { siteId: 'cafe', labels: coreLabels('sv', 'hosting') }))).toBe('<div class="stack"></div>');
  });

  it('have every migration state, button and sentence in every language', () => {
    expect(PORTAL_CATALOGS.en['core.hosting.migration.no_publish']).toBe(HOSTING_NO_PUBLISH_TEXT);
    const card = source('components/HostingMigrationCard.tsx');
    const keys = [...card.matchAll(/t\('(core\.[a-z0-9_.]+)'/g)].map(match => match[1]!);
    expect(keys.length).toBeGreaterThan(50);
    for (const language of INTERFACE_LANGUAGES) {
      for (const key of keys) expect(PORTAL_CATALOGS[language][key] ?? PORTAL_CATALOGS[language][`${key}.other`], `${language} ${key}`).toBeTruthy();
      for (const state of ['copying', 'preparing', 'ready', 'armed', 'switching', 'validating', 'live', 'cleaning', 'completed', 'attention', 'failed', 'cancelled'])
        expect(PORTAL_CATALOGS[language][`core.hosting.migration.state.${state}`], `${language} ${state}`).toBeTruthy();
      for (const button of ['start', 'create_zone', 'review_dns', 'apply_dns', 'expect_activation', 'check_activation', 'approve', 'cleanup', 'rollback', 'retry'])
        expect(PORTAL_CATALOGS[language][`core.hosting.migration.button.${button}`], `${language} ${button}`).toBeTruthy();
    }
    expect(sv('core.hosting.migration.missing', { count: 1 })).toBe('Den nya zonen saknar en post. E-post och andra tjänster behöver den innan domänen flyttas.');
    expect(sv('core.hosting.migration.missing', { count: 3 })).toContain('saknar 3 poster');
    expect(translator('en')('core.hosting.migration.manual', { count: 2 })).toBe('I will set up the 2 items that do not move with the zone myself (listed under Details).');
  });
});

describe('outgoing email and the managed people list', () => {
  it('read every text through the catalog', () => {
    const email = source('components/EmailSettings.tsx');
    expect(email).toContain("labels?: Labels | null");
    for (const english of ['Save connector', 'Send a test email', 'Campaign sending limits', 'Outgoing email account', 'Prepared settings are waiting']) expect(email, english).not.toContain(english);
    const keys = [...email.matchAll(/t\('(core\.[a-z0-9_.]+)'/g)].map(match => match[1]!);
    expect(keys.length).toBeGreaterThan(45);
    for (const language of INTERFACE_LANGUAGES) for (const key of keys) expect(PORTAL_CATALOGS[language][key], `${language} ${key}`).toBeTruthy();
    expect(sv('core.email_settings.save_connector')).toBe('Spara anslutning');
    expect(sv('core.email_settings.test.title')).toBe('Skicka ett testmejl');
    expect(sv('core.email_settings.trial_note')).toContain('formulärsvar');
  });

  it('take the language of the person on the server for the people list', () => {
    const managed = source('components/ManagedPeople.astro');
    expect(managed).toContain('const language = Astro.locals.interfaceLanguage ?? requestedInterfaceLanguage(');
    expect(managed).toContain('const t = translator(language);');
    expect(managed).toContain('ownGroupText(groupWords, t)');
    for (const english of ['Your access', 'The list cannot be shown right now.', 'Choose content', 'are not listed']) expect(managed, english).not.toContain(english);
    expect(sv('core.managed_people.your_access')).toBe('Din åtkomst');
    expect(sv('core.managed_people.manage_members', { provider: 'Pulsello' })).toBe('Hantera medlemmar i Pulsello');
    expect(sv('core.managed_people.not_listed')).toBe('Personer som ännu inte har loggat in i Typeroll visas inte i listan.');
  });
});
