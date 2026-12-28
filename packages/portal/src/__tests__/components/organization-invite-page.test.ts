// @vitest-environment happy-dom
// An organization invite link opens its own page (/join/organization) that
// names the organization and joins only when the person chooses Join. The
// generic onboarding page no longer shows the organization switcher, which
// read as if joining meant picking one of your own organizations. Fetch is
// mocked; nothing reaches the network.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import OrganizationInviteAccept from '../../components/OrganizationInviteAccept';
import OrganizationContinue from '../../components/OrganizationContinue';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => fs.readFileSync(path.resolve(here, '../../pages', file), 'utf8');

describe('organization invite pages', () => {
  it('sends invite links from onboarding to the invitation page without the switcher', () => {
    const onboarding = read('onboarding.astro');
    expect(onboarding).not.toContain('OrganizationSwitcher');
    expect(onboarding).toContain('${ORGANIZATION_INVITE_PATH}?invite=');
    // The redirect leaves before any session work, keeps the token out of caches and referrers.
    expect(onboarding.indexOf('ORGANIZATION_INVITE_PATH}?invite=')).toBeLessThan(onboarding.indexOf('await getSession('));
    expect(onboarding).toMatch(/'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'/);
    // Other organizations are offered only to a person without an active one.
    expect(onboarding).toContain('session.orgId ? [] : (await listOrganizations(session))');
  });

  it('describes the invite without redeeming it and keeps the token private', () => {
    const page = read('join/organization.astro');
    expect(page).toContain("Astro.response.headers.set('Cache-Control', 'no-store')");
    // Sent to no other site; no-referrer would make the sign-out form's Origin `null`, which is refused.
    expect(page).toContain("Astro.response.headers.set('Referrer-Policy', 'same-origin')");
    expect(page).toContain('describeInvite(token, identity)');
    expect(page).not.toMatch(/redeemInvite|verifyInviteToken/);
    expect(page).toContain("t('core.join.organization.heading', { organization: invite.organization_name })");
    // Signed out: sign in or create an account, then come back to this page.
    expect(page).toContain('/login?mode=signup&next=${encodeURIComponent(here)}');
    expect(page).toContain('/login?next=${encodeURIComponent(here)}');
    expect(page).toContain('/verify-email?next=${encodeURIComponent(here)}');
  });
});

describe('OrganizationInviteAccept', () => {
  const location = { href: '' };
  let root: Root | undefined;
  let container: HTMLDivElement;
  let request: ReturnType<typeof vi.fn>;

  async function mount(props: { token: string; label: string; next?: string | null }) {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(createElement(OrganizationInviteAccept, props)));
  }
  const button = () => container.querySelector<HTMLButtonElement>('[data-join-organization]')!;

  beforeEach(() => {
    location.href = '';
    vi.spyOn(window, 'location', 'get').mockReturnValue(location as unknown as Location);
    request = vi.fn(async () => new Response(JSON.stringify({ ok: true, orgId: 'acme' }), { status: 200 }));
    vi.stubGlobal('fetch', request);
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('joins with the invite token and opens the app', async () => {
    await mount({ token: 'synthetic-token', label: 'Join organization' });
    expect(button().textContent).toBe('Join organization');
    expect(request).not.toHaveBeenCalled();
    await act(async () => { button().click(); });
    expect(request).toHaveBeenCalledWith('/api/orgs/invite/join', expect.objectContaining({ method: 'POST', body: JSON.stringify({ token: 'synthetic-token' }) }));
    expect(location.href).toBe('/app');
  });

  it('continues to the requested page after joining', async () => {
    await mount({ token: 'synthetic-token', label: 'Join organization', next: '/app/sites' });
    await act(async () => { button().click(); });
    expect(location.href).toBe('/app/sites');
  });

  it('shows the refusal and stays on the page', async () => {
    request.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'This invite was sent to a different email address.' }), { status: 403 }));
    await mount({ token: 'synthetic-token', label: 'Join organization' });
    await act(async () => { button().click(); });
    expect(container.querySelector('[role="alert"]')!.textContent).toBe('This invite was sent to a different email address.');
    expect(location.href).toBe('');
    expect(button().disabled).toBe(false);
  });
});

describe('OrganizationContinue', () => {
  const location = { href: '' };
  let root: Root | undefined;
  let container: HTMLDivElement;
  let request: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    location.href = '';
    vi.spyOn(window, 'location', 'get').mockReturnValue(location as unknown as Location);
    request = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', request);
    sessionStorage.clear();
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    await act(async () => root!.render(createElement(OrganizationContinue, { organizations: [{ id: 'acme', name: 'Acme' }, { id: 'studio', name: 'Studio' }] })));
  });
  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    root = undefined;
    document.body.innerHTML = '';
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('switches only to the organization the person opens', async () => {
    const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')];
    expect(buttons.map(button => button.textContent)).toEqual(['Open Acme', 'Open Studio']);
    expect(request).not.toHaveBeenCalled();
    await act(async () => { buttons[1].click(); });
    expect(request).toHaveBeenCalledWith('/api/orgs/switch', expect.objectContaining({ method: 'POST', body: JSON.stringify({ orgId: 'studio' }) }));
    expect(sessionStorage.getItem('typeroll:organization-switched')).toBe('Studio');
    expect(location.href).toBe('/app');
  });
});
