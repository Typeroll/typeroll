// The invitation form while an external access provider decides access
// (components/AccessInvitations.tsx and its model), and the pages it is on.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import AccessInvitations from '../../components/AccessInvitations';
import { administersOrganization, invitationDetail, nextRequest, orderRoles, pendingInvitations, revokedOutcome } from '../../components/access-invitations-model';
import type { AccessInvitation, AccessInvitationRole } from '../../lib/access-provider/contract';

const ROLES: AccessInvitationRole[] = [
  { id: 'admin', name: 'Administrator', internal: true },
  { id: 'editor', name: 'Editor', description: 'Edits content.', internal: true },
  { id: 'client_editor', name: 'Client editor', internal: false },
];
const invitation = (over: Partial<AccessInvitation> = {}): AccessInvitation => ({
  id: 'inv_1', email: 'new@example.test', role_id: 'client_editor', group_id: 'client', state: 'pending',
  created_at: '2026-12-18T10:00:00.000Z', expires_at: '2026-12-25T10:00:00.000Z', revision: 1, email_status: 'sent', ...over,
});
type Props = Parameters<typeof AccessInvitations>[0];
const render = (over: Partial<Props> = {}) => renderToStaticMarkup(createElement(AccessInvitations, {
  orgId: 'acme', organizationName: 'Acme', group: null, reach: { sites: [{ id: 'main', name: 'Main' }], others: 0 }, roles: ROLES, providerName: 'Example Accounts', initial: [], ...over,
}));
const source = (path: string) => fs.readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

describe('the invitation form', () => {
  it('takes no input and cannot be sent before its script has started', () => {
    const html = render();
    expect(html).toMatch(/<input[^>]*type="email"[^>]*disabled=""/);
    expect(html).toContain('<fieldset class="access-invitations__roles" disabled="">');
    expect(html).toContain('<button type="submit" class="btn" disabled="">Send invitation</button>');
  });

  it('names every Site of a shared group before the button', () => {
    const html = render({ site: { id: 'shop', name: 'Shop' }, group: 'client', reach: { sites: [{ id: 'blog', name: 'Blog' }, { id: 'shop', name: 'Shop' }], others: 1 } });
    expect(html).toContain('<strong>Shop</strong> shares its access group with other Sites.');
    expect(html).toContain('<li>Blog</li><li>Shop</li>');
    expect(html).toContain('and 1 more');
    expect(html.indexOf('<li>Blog</li>')).toBeLessThan(html.indexOf('Send invitation'));
  });

  it('says how to give access to only this Site, with a link for someone who may move it', () => {
    const shared = { site: { id: 'shop', name: 'Shop' }, group: 'client', reach: { sites: [{ id: 'blog', name: 'Blog' }, { id: 'shop', name: 'Shop' }], others: 0 } };
    const href = '/app/sites/shop/settings?section=access#access-group';
    expect(render({ ...shared, ownGroup: { href } })).toContain(`To give access to only this Site, first <a href="${href}">move it to an access group of its own</a>.`);
    const unlinked = render({ ...shared, ownGroup: { href: null } });
    expect(unlinked).toContain('first move it to an access group of its own. Access groups are managed in Example Accounts.');
    expect(unlinked).not.toContain('<a ');
    expect(render(shared)).not.toContain('group of its own');
  });

  it('uses the provider’s word for an access group', () => {
    const html = render({ site: { id: 'shop', name: 'Shop' }, group: 'client', reach: { sites: [{ id: 'blog', name: 'Blog' }, { id: 'shop', name: 'Shop' }], others: 0 },
      ownGroup: { href: null }, groupWords: { singular: 'workspace', plural: 'workspaces' } });
    expect(html).toContain('<strong>Shop</strong> shares its workspace with other Sites.');
    expect(html).toContain('first move it to a workspace of its own. Workspaces are managed in Example Accounts.');
    expect(html).not.toContain('access group');
  });

  it('says when the Site is the only one', () => {
    expect(render({ site: { id: 'shop', name: 'Shop' }, group: 'client', reach: { sites: [{ id: 'shop', name: 'Shop' }], others: 0 } })).toContain('<strong>Shop</strong> and no other Site');
  });

  it('says next to the role that an administrator of the default group administers the whole Organization', () => {
    expect(render()).toContain('Makes the person an administrator of all of Acme.');
    expect(render({ site: { id: 'shop', name: 'Shop' }, group: 'client' })).not.toContain('Makes the person an administrator');
    expect(administersOrganization({ id: 'admin', name: 'Admin', internal: false }, null)).toBe(false);
  });

  it('offers external roles first on a Site and internal ones first for the Organization', () => {
    expect(orderRoles(ROLES, true).map(role => role.id)).toEqual(['client_editor', 'admin', 'editor']);
    expect(orderRoles(ROLES, false).map(role => role.id)).toEqual(['admin', 'editor', 'client_editor']);
  });

  it('lists pending invitations with Revoke, and no others', () => {
    const html = render({ initial: [invitation(), invitation({ id: 'inv_2', email: 'done@example.test', state: 'accepted' })] });
    expect(html).toContain('aria-label="Revoke the invitation to new@example.test"');
    expect(html).toContain('Client editor');
    expect(html).not.toContain('done@example.test');
  });
});

describe('requests and outcomes', () => {
  it('keeps the request id while the same form is retried, and takes a new one for other input', () => {
    let count = 0;
    const newId = () => `id-${++count}`;
    const first = nextRequest(null, { email: 'a@example.test', roleId: 'editor', contentTypes: [] }, newId);
    expect(nextRequest(first, { email: 'a@example.test', roleId: 'editor', contentTypes: [] }, newId).requestId).toBe(first.requestId);
    expect(nextRequest(first, { email: 'b@example.test', roleId: 'editor', contentTypes: [] }, newId).requestId).not.toBe(first.requestId);
    expect(nextRequest(first, { email: 'a@example.test', roleId: 'admin', contentTypes: [] }, newId).requestId).not.toBe(first.requestId);
  });

  it('shows the current state when a revocation was refused or its answer was lost', () => {
    expect(revokedOutcome(invitation({ state: 'revoked' }))).toBe('The invitation to new@example.test is revoked.');
    expect(revokedOutcome(invitation({ state: 'accepted' }))).toContain('already accepted');
    expect(revokedOutcome(undefined)).toContain('no longer exists');
    expect(revokedOutcome(invitation())).toBeNull();
  });

  it('says how the email went', () => {
    expect(invitationDetail(invitation(), 'en-GB')).toBe('Sent 18 Dec 2026 · valid until 25 Dec 2026');
    expect(invitationDetail(invitation({ email_status: 'failed' }), 'en-GB')).toContain('could not be sent');
    expect(invitationDetail(invitation({ email_status: 'unknown', expires_at: '' }), 'en-GB')).toBe('It is not known whether the email was sent');
    expect(pendingInvitations([invitation({ created_at: '2026-12-01T00:00:00.000Z' }), invitation({ id: 'newer' })]).map(entry => entry.id)).toEqual(['newer', 'inv_1']);
  });
});

describe('the pages', () => {
  it('load the guard for forms that are not ready before anything else can be sent', () => {
    for (const layout of ['AppLayout', 'MarketingLayout']) {
      const head = source(`layouts/${layout}.astro`).split('</head>')[0];
      expect(head).toContain('<script is:inline src="/form-guard.js"></script>');
    }
  });

  it('show the form to an owner when the provider takes invitations, and the link to the provider always', () => {
    const members = source('pages/app/settings/members.astro');
    expect(members).toContain("roles && membership?.role === 'owner'");
    expect(members).toContain('{roles && invite && <AccessInvitations client:load');
    const people = source('pages/app/sites/[siteId]/settings/people.astro');
    expect(people).toContain("people.state !== 'not_allowed' && !isArchivedSite(site) ? await invitationReach(");
    expect(people).toContain('const invite = roles && await canInvite(ctx.session.userId, orgId) ? shared : null;');
    // Only for a shared group; said once, by the form or by the list, and linked to a setting that exists.
    expect(people).toContain('shared.reach.sites.length + shared.reach.others > 1 ? {');
    expect(people).toContain('ownGroup={invite ? null : ownGroup}');
    expect(people).toContain('settings?section=access#access-group` : null');
    expect(source('pages/app/sites/[siteId]/settings.astro')).toContain('<div id="access-group" data-settings-section="access"');
    expect(people).toContain('{roles && invite && <AccessInvitations client:load');
    const managed = source('components/ManagedPeople.astro');
    expect(managed).toContain("t('core.managed_people.change_roles_link', { provider: name })");
    expect(managed).toContain("t('core.managed_people.manage_members', { provider: name })");
  });
});
