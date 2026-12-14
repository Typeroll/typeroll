// @vitest-environment happy-dom
// The GitHub card says one thing and offers one button. Coming back from GitHub
// without a callback it checks again by itself; it never shows who acts,
// a Check again button or accounts the person did not choose.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PublishingGithubConnection, { type GithubPublishingData } from '../../components/PublishingGithubConnection';
import { AUTO_RECHECK_INTERVAL_MS, headlineReason, offerInstalledSignIn, shouldAutoRecheck, switchQuestion } from '../../components/github-return';
import type { GithubBlocker, GithubConnectionDiagnosis } from '../../lib/publishing/github-diagnosis';

const githubUser = { id: '78', login: 'bootingbots' };
const install: GithubBlocker = { code: 'no_installation', who: 'you', message: 'The synthetic-publisher GitHub App is not installed on your personal account or on an organization you own. Install it with All repositories access.',
  action: { kind: 'install', label: 'Install the GitHub App', url: 'https://github.com/apps/synthetic-publisher/installations/new' } };
const notOwner: GithubBlocker = { code: 'not_org_owner', who: 'github_owner', message: '@bootingbots is not an owner of Moveria-AB. Only an organization owner can connect it to Typeroll.',
  action: { kind: 'link', label: 'See who owns Moveria-AB', url: 'https://github.com/orgs/Moveria-AB/people?query=role%3Aowner' } };
const setupNote: GithubBlocker = { code: 'setup_url_missing', who: 'publisher', message: 'GitHub did not send you back to Typeroll after the App installation you started here.',
  action: { kind: 'contact_publisher', label: 'What the publisher must change', url: 'https://typeroll.com/docs/guides/github-troubleshooting/#setup_url_missing' } };
const moveria = { installation_id: '35', account: { login: 'Moveria-AB', type: 'Organization' as const, id: '57' }, usable: false, blockers: [notOwner] };
const personal = { installation_id: '36', account: { login: 'bootingbots', type: 'User' as const, id: '78' }, usable: true, blockers: [] };
function diagnosis(extra: Partial<GithubConnectionDiagnosis> = {}): GithubConnectionDiagnosis {
  return { version: 1, checked_at: '2026-10-02T10:00:00.000Z', revision: 'one', attempted_by: 'dev-user', github_user: githubUser, outcome: 'action_required',
    primary_action: install.action!, blockers: [install], installations: [moveria], app: { slug: 'synthetic-publisher', install_url: install.action!.url! }, ...extra };
}
const notInstalled = diagnosis();
const ready = diagnosis({ checked_at: '2026-10-02T10:05:00.000Z', primary_action: { kind: 'sign_in', label: 'Connect @bootingbots' }, blockers: [], installations: [moveria, personal] });
const attempt = { recheck_available: true, installation_started_at: '2026-10-02T10:01:00.000Z' };
const base = { available: true, connected: false, outcome: 'action_required' as const, attempt, returned: null, working: false, lastCheck: null, now: 1_000_000 };

describe('automatic Check again', () => {
  it('runs only with a trusted identity, for a state a check can change, and not again within the interval', () => {
    expect(shouldAutoRecheck(base)).toBe(true);
    expect(shouldAutoRecheck({ ...base, outcome: 'waiting_on_owner', attempt: { ...attempt, installation_started_at: null } })).toBe(true);
    expect(shouldAutoRecheck({ ...base, attempt: { ...attempt, recheck_available: false } })).toBe(false);
    expect(shouldAutoRecheck({ ...base, attempt: undefined })).toBe(false);
    for (const outcome of ['choose', 'connected', 'needs_attention', 'unavailable'] as const) expect(shouldAutoRecheck({ ...base, outcome }), outcome).toBe(false);
    expect(shouldAutoRecheck({ ...base, connected: true })).toBe(false);
    expect(shouldAutoRecheck({ ...base, available: false })).toBe(false);
    expect(shouldAutoRecheck({ ...base, working: true })).toBe(false);
    expect(shouldAutoRecheck({ ...base, lastCheck: base.now - AUTO_RECHECK_INTERVAL_MS + 1 })).toBe(false);
    expect(shouldAutoRecheck({ ...base, lastCheck: base.now - AUTO_RECHECK_INTERVAL_MS })).toBe(true);
    // A failed sign-in is re-checked only while an installation started here, or a setup return, may have changed it.
    expect(shouldAutoRecheck({ ...base, outcome: 'sign_in_required', attempt: { ...attempt, installation_started_at: null } })).toBe(false);
    expect(shouldAutoRecheck({ ...base, outcome: 'sign_in_required' })).toBe(true);
    expect(shouldAutoRecheck({ ...base, outcome: 'retryable_error', attempt: { ...attempt, installation_started_at: null }, returned: 'installation_returned' })).toBe(true);
  });
});

const claimed: GithubBlocker = { code: 'claimed_by_other_organization', who: 'typeroll_admin', message: '@bootingbots is already used by another Typeroll organization.',
  detail: 'A GitHub account publishes for one Typeroll organization, also after a disconnect.', action: install.action && { kind: 'install', label: 'Choose another account', url: install.action.url } };
const chosenTop: GithubBlocker = { code: 'no_installation', who: 'you', message: 'The account you chose cannot be connected.', action: claimed.action };
const chosenRow = { installation_id: '160961505', account: { login: 'bootingbots', type: 'User' as const, id: '78' }, usable: false, blockers: [claimed] };
const unusable = diagnosis({ primary_action: claimed.action!, blockers: [chosenTop], installations: [chosenRow] });
const switchRow = { installation_id: '555', account: { login: 'moveria-ab', type: 'Organization' as const, id: '777' }, usable: false, blockers: [{ code: 'locked_to_account' as const, who: 'you' as const,
  message: 'Switch to moveria-ab? 3 sites keep their repositories in Pulsello.', action: { kind: 'confirm_account_change' as const, label: 'Switch', installation_id: '555' },
  previous_account: { login: 'Pulsello', id: '203', type: 'Organization' as const }, dependent_sites: 3 }] };
const switching = diagnosis({ primary_action: switchRow.blockers[0].action, blockers: [], installations: [switchRow] });

describe('the one sentence', () => {
  it('states the reason of the account the person chose, not the general one', () => {
    expect(headlineReason(unusable, unusable.primary_action)).toBe(claimed);
  });

  it('never names accounts from a sign-in that listed several', () => {
    const several = diagnosis({ primary_action: chosenTop.action!, blockers: [chosenTop], installations: [chosenRow, moveria] });
    expect(headlineReason(several, several.primary_action)).toBe(chosenTop);
  });

  it('states no problem when the next step is progress, and never a publisher note', () => {
    expect(headlineReason(ready, ready.primary_action)).toBeUndefined();
    expect(headlineReason(diagnosis({ blockers: [setupNote], installations: [personal], primary_action: null }), null)).toBeUndefined();
    expect(headlineReason(diagnosis({ blockers: [setupNote, install], installations: [] }), install.action!)).toBe(install);
  });

  it('prefers the person’s own failed step and skips the connected account', () => {
    const cancelled: GithubBlocker = { code: 'oauth_cancelled', who: 'you', message: 'GitHub sign-in was cancelled, so nothing changed.', action: { kind: 'install', label: 'Try again' } };
    expect(headlineReason(diagnosis({ blockers: [cancelled], installations: [chosenRow], primary_action: cancelled.action! }), cancelled.action!)).toBe(cancelled);
    expect(headlineReason(diagnosis({ blockers: [], installations: [personal], primary_action: null }), null, '36')).toBeUndefined();
  });

  it('turns an account change into one question', () => {
    expect(switchQuestion(switching, switching.primary_action)).toEqual({ installationId: '555', question: 'Switch to moveria-ab? 3 sites keep their repositories in Pulsello.',
      account: 'moveria-ab', label: 'Switch', previous: { id: '203', name: 'Pulsello' } });
    expect(switchQuestion(unusable, unusable.primary_action)).toBeNull();
  });
});

describe('an installation that never came back', () => {
  const started = { recheck_available: false, installation_started_at: '2026-12-13T10:00:00.000Z' };
  const connect = { kind: 'install' as const, label: 'Connect GitHub' };
  it('offers the sign-in while an installation started here is pending and the next step would open GitHub again', () => {
    expect(offerInstalledSignIn({ connected: false, attempt: started, action: connect })).toBe(true);
    expect(offerInstalledSignIn({ connected: false, attempt: started, action: null })).toBe(true);
    expect(offerInstalledSignIn({ connected: false, attempt: started, action: { kind: 'install', label: 'Try again' } })).toBe(true);
    expect(offerInstalledSignIn({ connected: false, attempt: { ...started, installation_started_at: null }, action: connect })).toBe(false);
    expect(offerInstalledSignIn({ connected: false, attempt: undefined, action: connect })).toBe(false);
    expect(offerInstalledSignIn({ connected: true, attempt: started, action: connect })).toBe(false);
    expect(offerInstalledSignIn({ connected: false, attempt: started, action: { kind: 'sign_in', label: 'Continue on GitHub' } })).toBe(false);
    expect(offerInstalledSignIn({ connected: false, attempt: started, action: { kind: 'retry', label: 'Try again' } })).toBe(false);
  });
});

describe('GitHub card', () => {
  let root: Root | undefined;
  afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

  const settle = () => act(async () => { for (let step = 0; step < 5; step++) await new Promise(resolve => setTimeout(resolve, 0)); });
  function data(value: GithubConnectionDiagnosis, extra: Partial<GithubPublishingData> = {}): GithubPublishingData {
    return { github: { status: 'disconnected', revision: 'one', github: null }, github_choices: [], github_diagnosis: value, github_attempt: attempt,
      github_setup: { available: true, app_configured: true, encryption_available: true, app_slug: 'synthetic-publisher', install_url: install.action!.url! }, ...extra };
  }
  async function render(initial: GithubPublishingData, recheckResult: GithubConnectionDiagnosis, returned: string | null = null, onDisconnect = () => undefined) {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let current = initial;
    const posts: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      posts.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      current = { ...current, github_diagnosis: recheckResult };
      return Response.json({ diagnosis: recheckResult });
    }));
    const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
    const draw = () => root!.render(createElement(PublishingGithubConnection, { data: current, disabled: false, disconnecting: false, returned,
      onRefresh: async () => draw(), onDisconnect }));
    await act(async () => draw());
    await settle();
    return { container, posts, rerender: async () => act(async () => draw()) };
  }
  const visibleButtons = (container: HTMLElement) => [...container.querySelectorAll('button')].map(node => node.textContent?.trim() || node.getAttribute('aria-label'));
  const clutter = /Who acts|Check again|Back from GitHub|installation|claim|membership|publisher/i;
  const click = async (node: Element | null | undefined) => { await act(async () => { (node as HTMLElement).click(); }); await settle(); };

  it('not connected: one sentence and one Connect GitHub button', async () => {
    const empty = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' }, blockers: [], installations: [] });
    const { container, posts } = await render(data(empty, { github_attempt: undefined }), empty);
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('GitHub stores the source of each site.');
    expect(visibleButtons(container)).toEqual(['Connect GitHub']);
    expect(container.textContent).not.toMatch(clutter);
    expect(container.querySelector('[data-github-details]')).toBeNull();
    expect(posts).toEqual([]);
  });

  it('re-checks once on load and offers the next step as the one button', async () => {
    const { container, posts, rerender } = await render(data(notInstalled), ready);
    expect(posts).toEqual([{ url: '/api/orgs/publishing/github/diagnosis', body: { action: 'recheck' } }]);
    expect(visibleButtons(container)).toEqual(['Connect @bootingbots']);
    expect(container.textContent).not.toMatch(/Moveria|Who acts|Check again|Back from GitHub/);
    // Re-rendering with new data never starts another check by itself.
    await rerender();
    expect(posts).toHaveLength(1);
  });

  it('re-checks when the tab regains focus, at most once per return', async () => {
    const { posts } = await render(data(notInstalled), notInstalled);
    expect(posts).toHaveLength(1);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(Date.now() + AUTO_RECHECK_INTERVAL_MS + 1);
      await act(async () => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
      await settle();
      expect(posts).toHaveLength(2);
      await act(async () => { window.dispatchEvent(new Event('focus')); });
      await settle();
      expect(posts).toHaveLength(2);
    } finally { vi.useRealTimers(); }
  });

  it('does not check by itself without a trusted identity', async () => {
    const { posts } = await render(data(notInstalled, { github_attempt: { recheck_available: false, installation_started_at: attempt.installation_started_at } }), ready);
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(posts).toEqual([]);
  });

  it('chosen account unusable: one sentence, one button, technical details collapsed', async () => {
    const { container } = await render(data(unusable, { github_attempt: undefined }), unusable);
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('@bootingbots is already used by another Typeroll organization.');
    expect(visibleButtons(container)).toEqual(['Choose another account']);
    const details = container.querySelector('details[data-github-details]') as HTMLDetailsElement;
    expect(details.open).toBe(false);
    expect([...details.querySelectorAll('[data-code]')].map(node => node.getAttribute('data-code'))).toEqual(['claimed_by_other_organization', 'no_installation']);
    expect(details.textContent).toContain(claimed.detail);
    // Outside Details nothing internal is shown.
    const visible = [...container.querySelector('.github-connection')!.children].filter(node => node !== details).map(node => node.textContent).join(' ');
    expect(visible).not.toMatch(clutter);
    expect(container.textContent).not.toMatch(/Who acts|Check again|Back from GitHub/);
  });

  it('account change: asks one question with Switch and Keep', async () => {
    const choices = [{ owner: 'moveria-ab', installation_id: '555', account_type: 'Organization' as const, account_change: { from_account_id: '203', from_owner: 'Pulsello', dependent_sites: 3 } }];
    const { container, posts } = await render(data(switching, { github_attempt: undefined, github_choices: choices }), switching);
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('Switch to moveria-ab? 3 sites keep their repositories in Pulsello.');
    expect(visibleButtons(container)).toEqual(['Switch', 'Keep Pulsello']);
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Keep Pulsello'));
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Switch'));
    expect(posts).toEqual([{ url: '/api/orgs/publishing/github', body: { action: 'dismiss_choice' } },
      { url: '/api/orgs/publishing/github', body: { installation_id: '555', confirm_account_change: '203' } }]);
  });

  it('connected: one line, a quiet Change, and Disconnect only behind the menu with a confirmation', async () => {
    const connected = diagnosis({ outcome: 'connected', primary_action: null, blockers: [], installations: [{ ...personal, installation_id: '191829604', account: { login: 'Pulsello', type: 'Organization', id: '203' } }] });
    let disconnected = 0;
    const { container, posts } = await render(data(connected, { github_attempt: undefined, github: { status: 'connected', revision: 'one', github: { owner: 'Pulsello', account_type: 'Organization', repository_creation_state: 'ready' } } }),
      connected, null, () => { disconnected++; });
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { posts.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
      return Response.json(String(url).endsWith('/permissions') ? { state: 'up_to_date', revision: 'one', message: 'Up to date.' } : { authorization_url: '#github' }); }));
    expect(container.querySelector('.publishing-card__status')?.textContent?.replace(/\s+/g, ' ')).toBe('Connected to Pulsello ✓');
    expect(container.querySelector('.publishing-card__body')?.textContent).not.toContain('Connected');
    expect(visibleButtons(container)).toEqual(['Change', 'More GitHub options']);
    expect(container.textContent).not.toMatch(/Disconnect/);
    // Disconnect sits behind the menu and asks first, saying what stops working.
    await click(container.querySelector('[aria-label="More GitHub options"]'));
    await click([...container.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === 'Disconnect GitHub…'));
    const dialog = container.querySelector('[role="alertdialog"]')!;
    expect(dialog.textContent).toContain('Sites can no longer publish or get new repositories');
    await click([...dialog.querySelectorAll('button')].find(node => node.textContent === 'Cancel'));
    expect(container.querySelector('[role="alertdialog"]')).toBeNull();
    expect(disconnected).toBe(0);
    await click(container.querySelector('[aria-label="More GitHub options"]'));
    await click([...container.querySelectorAll('[role="menuitem"]')].find(node => node.textContent === 'Disconnect GitHub…'));
    await click([...container.querySelector('[role="alertdialog"]')!.querySelectorAll('button')].find(node => node.textContent === 'Disconnect'));
    expect(disconnected).toBe(1);
    // Change is one of the two starts that may switch accounts without a question. It first asks how to give access.
    await click(container.querySelector('.github-connection__link'));
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('How should Typeroll reach your repositories?');
    await click(container.querySelector('input[value="all"]'));
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Continue'));
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('On GitHub, choose All repositories.');
    await click(container.querySelector('[data-github-install]'));
    expect(posts).toContainEqual({ url: '/api/orgs/publishing/github', body: { action: 'install', intent: 'change' } });
  });

  it('asks how to give repository access before GitHub, then guides the placeholder in two steps', async () => {
    const empty = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' }, blockers: [], installations: [] });
    const { container, posts } = await render(data(empty, { github_attempt: undefined }), empty);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { posts.push({ url, body: JSON.parse(String(init?.body ?? '{}')) }); return Response.json({ authorization_url: '#github' }); }));
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Connect GitHub'));
    // One question; nothing is opened yet.
    expect(posts).toEqual([]);
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('How should Typeroll reach your repositories?');
    const options = [...container.querySelectorAll<HTMLInputElement>('[data-github-access] input')];
    expect(options.map(option => [option.value, option.checked])).toEqual([['placeholder', true], ['existing', false], ['all', false]]);
    expect(container.querySelector('[data-github-access]')?.textContent).toContain('Create a placeholder repository (recommended)');
    expect(container.querySelector('[data-github-access]')?.textContent).toContain('Typeroll can reach every repository in the account.');
    // A quiet way out for an account that already has the App.
    expect(visibleButtons(container)).toEqual(['Continue', 'Cancel', 'Continue with GitHub']);
    expect(container.querySelector('[data-github-installed]')?.textContent).toBe('Typeroll is already installed on the account? Continue with GitHub');
    expect(container.querySelector('[data-github-details]')).toBeNull();
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Continue'));
    // Step one: GitHub's new-repository page, with what it fills in and what the person chooses there.
    const placeholder = container.querySelector<HTMLAnchorElement>('[data-github-placeholder]')!;
    expect(new URL(placeholder.href).pathname).toBe('/new');
    expect(new URL(placeholder.href).searchParams.get('name')).toBe('typeroll');
    expect(placeholder.target).toBe('_blank');
    expect(container.querySelector('[data-github-summary]')?.textContent).toContain('Choose the account that will store your sites as owner');
    await act(async () => { placeholder.addEventListener('click', event => event.preventDefault(), { once: true }); placeholder.click(); });
    // Step two: install, selecting only the placeholder.
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('On GitHub, choose Only select repositories and select only typeroll.');
    expect(visibleButtons(container)).toEqual(['Install Typeroll', 'Back']);
    await click(container.querySelector('[data-github-install]'));
    expect(posts).toEqual([{ url: '/api/orgs/publishing/github', body: { action: 'install', intent: 'connect' } }]);
  });

  it('existing repositories: one instruction, then GitHub', async () => {
    const empty = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' }, blockers: [], installations: [] });
    const { container } = await render(data(empty, { github_attempt: undefined }), empty);
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Connect GitHub'));
    await click(container.querySelector('input[value="existing"]'));
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Continue'));
    expect(container.querySelector('[data-github-summary]')?.textContent).toMatch(/^On GitHub, choose Only select repositories and select the repositories Typeroll may use/);
    expect(visibleButtons(container)).toEqual(['Continue to GitHub', 'Back']);
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Back'));
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('How should Typeroll reach your repositories?');
  });

  it('checks again after a setup return that carried no state, instead of showing the stale result', async () => {
    const { container, posts } = await render(data(notInstalled, { github_attempt: { recheck_available: true, installation_started_at: null } }), ready, 'installation_returned');
    expect(posts).toHaveLength(1);
    expect(visibleButtons(container)).toEqual(['Connect @bootingbots']);
  });

  it('does not check again right after a callback that already produced a result', async () => {
    const { posts } = await render(data(notInstalled), ready, 'action_required');
    expect(posts).toEqual([]);
  });

  it('back from an installation that never returned: Continue with GitHub signs in instead of opening the same page', async () => {
    const empty = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' }, blockers: [], installations: [] });
    const pending = { recheck_available: false, installation_started_at: '2026-12-13T10:00:00.000Z' };
    const { container, posts } = await render(data(empty, { github_attempt: pending }), empty);
    // Without a recent sign-in nothing is checked by itself.
    expect(posts).toEqual([]);
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('Already installed on GitHub? Continue with GitHub to connect it.');
    expect(visibleButtons(container)).toEqual(['Continue with GitHub', 'Install on another account']);
    expect(container.textContent).not.toMatch(clutter);
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { posts.push({ url, body: JSON.parse(String(init?.body ?? '{}')) }); return Response.json({ authorization_url: '#github' }); }));
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Continue with GitHub'));
    // The PKCE sign-in, not GitHub's installation page.
    expect(posts).toEqual([{ url: '/api/orgs/publishing/github', body: {} }]);
  });

  it('back from an installation that never returned: Install on another account asks the access question again', async () => {
    const empty = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' }, blockers: [], installations: [] });
    const { container, posts } = await render(data(empty, { github_attempt: { recheck_available: false, installation_started_at: '2026-12-13T10:00:00.000Z' } }), empty);
    await click(container.querySelector('[data-github-install-other]'));
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe('How should Typeroll reach your repositories?');
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => { posts.push({ url, body: JSON.parse(String(init?.body ?? '{}')) }); return Response.json({ authorization_url: '#github' }); }));
    await click(container.querySelector('[data-github-installed] button'));
    expect(posts).toEqual([{ url: '/api/orgs/publishing/github', body: {} }]);
  });

  it('keeps a reason’s own fix and adds the quiet sign-in beside it', async () => {
    const cancelled: GithubBlocker = { code: 'oauth_cancelled', who: 'you', message: 'GitHub sign-in was cancelled, so nothing changed.', action: { kind: 'install', label: 'Try again' } };
    const failed = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: cancelled.action!, blockers: [cancelled], installations: [] });
    const { container } = await render(data(failed, { github_attempt: { recheck_available: false, installation_started_at: '2026-12-13T10:00:00.000Z' } }), failed);
    expect(container.querySelector('[data-github-summary]')?.textContent).toBe(cancelled.message);
    expect(visibleButtons(container)).toEqual(['Try again', 'Continue with GitHub']);
  });

  it('without a started installation the card is unchanged', async () => {
    const empty = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' }, blockers: [], installations: [] });
    const { container } = await render(data(empty, { github_attempt: { recheck_available: false, installation_started_at: null } }), empty);
    expect(visibleButtons(container)).toEqual(['Connect GitHub']);
    expect(container.querySelector('[data-github-installed]')).toBeNull();
  });

  it('restored from the back-forward cache: leaves “Opening GitHub…” and reads the current state', async () => {
    const empty = diagnosis({ outcome: 'sign_in_required', github_user: null, primary_action: { kind: 'install', label: 'Connect GitHub' }, blockers: [], installations: [] });
    const { container } = await render(data(empty, { github_attempt: undefined }), empty);
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ authorization_url: '#github' })));
    const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => undefined);
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Connect GitHub'));
    await click(container.querySelector('input[value="all"]'));
    await click([...container.querySelectorAll('button')].find(node => node.textContent === 'Continue'));
    await click(container.querySelector('[data-github-install]'));
    expect(assign).toHaveBeenCalledWith('#github');
    expect(container.querySelector('[data-github-install]')?.textContent).toBe('Opening GitHub…');
    // happy-dom has no PageTransitionEvent.persisted; a browser sets it on a restore from the back-forward cache.
    const restored = Object.defineProperty(new Event('pageshow'), 'persisted', { value: true });
    await act(async () => { window.dispatchEvent(restored); });
    await settle();
    expect(visibleButtons(container)).toEqual(['Connect GitHub']);
    assign.mockRestore();
  });
});
