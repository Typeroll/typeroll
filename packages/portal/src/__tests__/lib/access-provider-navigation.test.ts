// The optional shared top navigation of an external access provider
// (lib/access-provider/navigation.ts): what Core accepts from the provider,
// the markup it renders (escaped JSON, fallback links), the script origin in
// the page's script-src, the context it asks for, the one-minute cache, and
// that every failure shows the portal's own navigation instead.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessNavigation, type AccessNavigationQuery, type AccessProviderDescription, type AccessProviderMethods, type AccessResult,
} from '../../lib/access-provider/contract';
import {
  NAVIGATION_CACHE_MS, NAVIGATION_FAILURE_MS, _resetNavigationForTests, allowNavigationScript, checkNavigationAnswer, checkNavigationScript,
  escapeJsonForHtml, navigationContext, navigationScript, pageNavigation, renderNavigation, sharedNavigation, withScriptSource,
} from '../../lib/access-provider/navigation';
import { _newNavigationIsolateForTests, _sharedNavigationPathForTests } from '../../lib/access-provider/navigation-store';
import { forgetCachedAccess } from '../../lib/access-provider/external';

const INTEGRITY = 'sha384-U8w+1KN8RhkwStF79LLjAnLsdfOksPRqlH65do5uXBnya/jOnJOjJic7Hz7pQgOw';
const SCRIPT = { script_url: 'https://accounts.example.test/tools/nav/1.js', integrity: INTEGRITY, element: 'acme-nav' };

const ANSWER: AccessNavigation = {
  data: { version: 1, person: { name: 'Ada </script><!-- Lovelace' }, organization_id: 'acme' },
  attributes: { 'workspace-url': '/app/switch?organization_id={organization_id}&group_id={workspace_id}', 'organization-url': '/app/switch?organization_id={organization_id}', lang: 'en' },
  fallback: [{ label: 'Typeroll', url: '/app' }, { label: 'Account', url: 'https://accounts.example.test/account' }],
};

let description: AccessProviderDescription;
let answer: (query: AccessNavigationQuery) => AccessResult<AccessNavigation> | Promise<AccessResult<AccessNavigation>>;

function provider(): AccessProviderMethods {
  return {
    describe: async () => ({ ok: true, value: description }),
    signedIn: async () => ({ ok: true, value: { stored: true } }),
    access: async () => ({ ok: true, value: { organizations: [{ id: 'acme', name: 'Acme', role: 'editor', groups: [
      { id: 'everyone', name: 'Everyone', default: true, internal: true, capabilities: ['typeroll.site.read'] },
    ] }] } }),
    members: async () => ({ ok: true, value: { members: [] } }),
    forget: async () => ({ ok: true, value: { forgotten: true } }),
    navigation: vi.fn(async (query: AccessNavigationQuery) => answer(query)),
  };
}

async function bind(service: AccessProviderMethods | null) {
  const { setAccessProviderRuntime } = await import('../../lib/access-provider');
  const { _resetExternalAccessForTests } = await import('../../lib/access-provider/external');
  _resetExternalAccessForTests();
  _resetNavigationForTests();
  setAccessProviderRuntime(service ? () => service : null);
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.org('acme'), { name: 'Acme', slug: 'acme', plan: 'free' });
  description = { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null, navigation: SCRIPT };
  answer = () => ({ ok: true, value: ANSWER });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(async () => {
  await bind(null);
  vi.restoreAllMocks();
});

describe('the navigation script a provider describes', () => {
  it('accepts an https script with an SRI value and a custom element name', () => {
    expect(checkNavigationScript(SCRIPT, { loopbackPortal: false })).toEqual(SCRIPT);
    expect(checkNavigationScript({ ...SCRIPT, integrity: `sha256-${'A'.repeat(43)}=` }, { loopbackPortal: false })).not.toBeNull();
    expect(checkNavigationScript({ ...SCRIPT, integrity: `sha512-${'a'.repeat(86)}==` }, { loopbackPortal: false })).not.toBeNull();
    expect(checkNavigationScript({ ...SCRIPT, element: 'x-nav.v1' }, { loopbackPortal: false })).not.toBeNull();
  });

  it('refuses http (except loopback while the portal runs there), a wrong integrity and an invalid element', () => {
    const check = (patch: Record<string, unknown>, loopbackPortal = false) => checkNavigationScript({ ...SCRIPT, ...patch }, { loopbackPortal });
    expect(check({ script_url: 'http://accounts.example.test/nav.js' })).toBeNull();
    expect(check({ script_url: 'http://localhost:8787/nav.js' })).toBeNull();
    expect(check({ script_url: 'http://localhost:8787/nav.js' }, true)).toMatchObject({ script_url: 'http://localhost:8787/nav.js' });
    expect(check({ script_url: 'http://accounts.example.test/nav.js' }, true)).toBeNull();
    expect(check({ script_url: 'https://user:pass@accounts.example.test/nav.js' })).toBeNull();
    expect(check({ script_url: 'javascript:alert(1)' })).toBeNull();
    expect(check({ integrity: 'sha384-short' })).toBeNull();
    expect(check({ integrity: `md5-${'A'.repeat(22)}==` })).toBeNull();
    expect(check({ integrity: `${INTEGRITY} sha256-${'A'.repeat(43)}=` })).toBeNull();
    for (const element of ['nav', 'Acme-Nav', '1-nav', 'acme nav', 'font-face', 'acme-nav"><script>', '']) expect(check({ element })).toBeNull();
    expect(checkNavigationScript(null)).toBeNull();
    expect(checkNavigationScript({ script_url: SCRIPT.script_url })).toBeNull();
  });
});

describe('the navigation answer', () => {
  it('accepts data, attributes and https or own-origin fallback links', () => {
    expect(checkNavigationAnswer(ANSWER)).toMatchObject({ attributes: ANSWER.attributes, fallback: ANSWER.fallback, json: JSON.stringify(ANSWER.data) });
    expect(checkNavigationAnswer({ data: null, fallback: [] })).toMatchObject({ json: 'null', attributes: {}, fallback: [] });
  });

  it('refuses attributes that change behaviour, script addresses, and links that are not https or own-origin', () => {
    const check = (patch: Partial<Record<keyof AccessNavigation, unknown>>) => checkNavigationAnswer({ ...ANSWER, ...patch });
    for (const name of ['onclick', 'onload', 'style', 'id', 'class', 'slot', 'is', 'nonce', 'tabindex', 'Workspace-Url', 'a_b', 'x"y'])
      expect(check({ attributes: { [name]: 'x' } }), name).toBeNull();
    for (const value of ['javascript:alert(1)', ' JavaScript:alert(1)', 'data:text/html,x', 'line\nbreak'])
      expect(check({ attributes: { 'organization-url': value } }), value).toBeNull();
    expect(check({ attributes: { label: 'Accounts' } })).not.toBeNull();
    for (const url of ['http://accounts.example.test/', 'javascript:alert(1)', '//evil.example/', '/\\evil.example', 'relative/path', 'https://u:p@accounts.example.test/'])
      expect(check({ fallback: [{ label: 'X', url }] }), url).toBeNull();
    expect(check({ fallback: [{ label: ' ', url: '/app' }] })).toBeNull();
    expect(check({ fallback: 'none' })).toBeNull();
    expect(check({ data: { big: 'x'.repeat(70_000) } })).toBeNull();
    expect(check({ data: 1n })).toBeNull();
    expect(check({ data: undefined })).toBeNull();
    expect(checkNavigationAnswer('nothing')).toBeNull();
  });
});

describe('rendering', () => {
  it('escapes the JSON so nothing in it can end the element or start markup', () => {
    const json = JSON.stringify({ text: '</script><!-- & \u2028\u2029 >' });
    const escaped = escapeJsonForHtml(json);
    expect(escaped).not.toMatch(/[<>&\u2028\u2029]/);
    expect(JSON.parse(escaped)).toEqual(JSON.parse(json));
  });

  it('renders the pinned script, the element with its attributes, the JSON child and the fallback links', () => {
    const checked = checkNavigationAnswer({ ...ANSWER, attributes: { 'organization-url': '/app/switch?organization_id={organization_id}&x="1"' } })!;
    expect(renderNavigation(SCRIPT, checked, 'Example "Accounts"')).toBe(
      '<script src="https://accounts.example.test/tools/nav/1.js" integrity="' + INTEGRITY + '" crossorigin="anonymous" defer></script>'
      + '<acme-nav organization-url="/app/switch?organization_id={organization_id}&amp;x=&quot;1&quot;">'
      + '<script type="application/json">{"version":1,"person":{"name":"Ada \\u003c/script\\u003e\\u003c!-- Lovelace"},"organization_id":"acme"}</script>'
      + '<nav aria-label="Example &quot;Accounts&quot;"><a href="/app">Typeroll</a> · <a href="https://accounts.example.test/account">Account</a></nav>'
      + '</acme-nav>');
  });
});

describe('the page\'s script policy', () => {
  it('adds the origin to script-src and script-src-elem only', () => {
    expect(withScriptSource("default-src 'self'; script-src 'self' blob: 'sha256-abc'; style-src 'self'", 'https://accounts.example.test'))
      .toBe("default-src 'self'; script-src 'self' blob: 'sha256-abc' https://accounts.example.test; style-src 'self'");
    expect(withScriptSource("script-src-elem 'self';script-src 'self'", 'https://a.test')).toBe("script-src-elem 'self' https://a.test;script-src 'self' https://a.test");
    expect(withScriptSource("script-src 'self' https://a.test", 'https://a.test')).toBe("script-src 'self' https://a.test");
    expect(withScriptSource("default-src 'self'", 'https://a.test')).toBe("default-src 'self'");
  });

  const page = (path = '/app') => ({ path, response: new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'self' blob:" } }) });

  it('lets signed-in pages load the described script, and nothing else changes', async () => {
    await bind(provider());
    const app = page();
    expect((await allowNavigationScript(app.path, app.response)).headers.get('content-security-policy')).toBe("script-src 'self' blob: https://accounts.example.test");
    const login = page('/login');
    expect((await allowNavigationScript(login.path, login.response)).headers.get('content-security-policy')).toBe("script-src 'self' blob:");
    const api = new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Security-Policy': "script-src 'self'" } });
    expect((await allowNavigationScript('/app/x', api)).headers.get('content-security-policy')).toBe("script-src 'self'");
  });

  it('adds nothing without a provider, without navigation or with an invalid script', async () => {
    await bind(null);
    expect((await allowNavigationScript('/app', page().response)).headers.get('content-security-policy')).toBe("script-src 'self' blob:");
    description = { ...description, navigation: null };
    await bind(provider());
    expect((await allowNavigationScript('/app', page().response)).headers.get('content-security-policy')).toBe("script-src 'self' blob:");
    description = { ...description, navigation: { ...SCRIPT, script_url: 'http://accounts.example.test/nav.js' } };
    await bind(provider());
    expect((await allowNavigationScript('/app', page().response)).headers.get('content-security-policy')).toBe("script-src 'self' blob:");
  });
});

describe('asking the provider', () => {
  it('asks for the page\'s Organization and group: the Site\'s own, its default, or none', async () => {
    await bind(provider());
    expect(await navigationContext('u1', { orgId: 'acme', site: { access_group: 'clients' } })).toEqual({ organization_id: 'acme', group_id: 'clients' });
    expect(await navigationContext('u1', { orgId: 'acme', site: {} })).toEqual({ organization_id: 'acme', group_id: 'everyone' });
    expect(await navigationContext('u1', { orgId: 'acme', site: null })).toEqual({ organization_id: 'acme' });
    expect(await navigationContext('u1', { orgId: null })).toEqual({});
  });

  it('renders the answer and keeps it a minute per person, Organization and group', async () => {
    const service = provider();
    await bind(service);
    let clock = 1_000_000;
    const now = () => clock;
    const html = await sharedNavigation({ user_id: 'u1', organization_id: 'acme', group_id: 'everyone' }, { now });
    expect(html).toContain('<acme-nav workspace-url="/app/switch?organization_id={organization_id}&amp;group_id={workspace_id}"');
    expect(html).toContain('aria-label="Example Accounts"');
    expect(service.navigation).toHaveBeenCalledWith({ user_id: 'u1', organization_id: 'acme', group_id: 'everyone' });
    expect(await sharedNavigation({ user_id: 'u1', organization_id: 'acme', group_id: 'everyone' }, { now })).toBe(html);
    expect(service.navigation).toHaveBeenCalledTimes(1);
    await sharedNavigation({ user_id: 'u1', organization_id: 'acme' }, { now });
    await sharedNavigation({ user_id: 'u2', organization_id: 'acme', group_id: 'everyone' }, { now });
    expect(service.navigation).toHaveBeenCalledTimes(3);
    clock += NAVIGATION_CACHE_MS + 1;
    await sharedNavigation({ user_id: 'u1', organization_id: 'acme', group_id: 'everyone' }, { now });
    expect(service.navigation).toHaveBeenCalledTimes(4);
  });

  it('shows the portal\'s own navigation on a refusal, a failure, an invalid or a slow answer, and asks again later', async () => {
    const service = provider();
    await bind(service);
    let clock = 1_000_000;
    const now = () => clock;
    const query = { user_id: 'u1', organization_id: 'acme' };
    answer = () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    expect(await sharedNavigation(query, { now })).toBeNull();
    expect(await sharedNavigation(query, { now })).toBeNull();
    expect(service.navigation).toHaveBeenCalledTimes(1);
    clock += NAVIGATION_FAILURE_MS + 1;
    answer = () => { throw new Error('unreachable'); };
    expect(await sharedNavigation(query, { now })).toBeNull();
    clock += NAVIGATION_FAILURE_MS + 1;
    answer = () => ({ ok: true, value: { ...ANSWER, attributes: { onclick: 'alert(1)' } } });
    expect(await sharedNavigation(query, { now })).toBeNull();
    clock += NAVIGATION_FAILURE_MS + 1;
    answer = () => new Promise(() => {});
    expect(await sharedNavigation({ ...query, group_id: 'slow' }, { now, timeoutMs: 20 })).toBeNull();
    expect(service.navigation).toHaveBeenCalledTimes(4);
    answer = () => ({ ok: true, value: ANSWER });
    expect(await sharedNavigation(query, { now })).toContain('<acme-nav');
  });

  it('asks nothing without a provider, a navigation method or a valid script', async () => {
    await bind(null);
    expect(await sharedNavigation({ user_id: 'u1' })).toBeNull();
    const without = provider();
    delete without.navigation;
    await bind(without);
    expect(await sharedNavigation({ user_id: 'u1' })).toBeNull();
    const service = provider();
    description = { ...description, navigation: { ...SCRIPT, integrity: 'sha384-nope' } };
    await bind(service);
    expect(await sharedNavigation({ user_id: 'u1' })).toBeNull();
    service.describe = async () => { throw new Error('down'); };
    await bind(service);
    expect(await sharedNavigation({ user_id: 'u1' })).toBeNull();
    expect(service.navigation).not.toHaveBeenCalled();
  });
});

describe('the navigation kept for every isolate', () => {
  const query = { user_id: 'u1', organization_id: 'acme', group_id: 'everyone' };
  const sharedDoc = async (userId = 'u1') => (await import('../../lib/datastore')).getStore().getDoc<Record<string, unknown>>(_sharedNavigationPathForTests(userId));

  it('answers a new isolate\'s first page without asking the provider, at most a minute from when it was asked for', async () => {
    const service = provider();
    await bind(service);
    let clock = Date.now();
    const now = () => clock;
    const html = await sharedNavigation(query, { now });
    expect(html).toContain('<acme-nav');
    expect(await sharedDoc()).toMatchObject({ user_id: 'u1', entries: [{ organization_id: 'acme', group_id: 'everyone', script_url: SCRIPT.script_url, expires_at: clock + NAVIGATION_CACHE_MS }] });
    clock += 40_000;
    _newNavigationIsolateForTests();
    expect(await sharedNavigation(query, { now })).toBe(html);
    expect(service.navigation).toHaveBeenCalledTimes(1);
    // That isolate read it at 40 s; it may not keep it until 100 s.
    clock += 20_001;
    expect(await sharedNavigation(query, { now })).toBe(html);
    expect(service.navigation).toHaveBeenCalledTimes(2);
  });

  it('never answers another person, another Organization or group, or another script', async () => {
    const service = provider();
    await bind(service);
    await sharedNavigation(query);
    _newNavigationIsolateForTests();
    await sharedNavigation({ ...query, user_id: 'u2' });
    await sharedNavigation({ ...query, group_id: 'clients' });
    await sharedNavigation({ user_id: 'u1' });
    expect(service.navigation).toHaveBeenCalledTimes(4);
    // A document that names someone else is not theirs, wherever it is stored.
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(_sharedNavigationPathForTests('u3'), { ...(await sharedDoc('u2')) });
    _newNavigationIsolateForTests();
    await sharedNavigation({ ...query, user_id: 'u3' });
    expect(service.navigation).toHaveBeenCalledTimes(5);
    // Every context of a person is kept in their one document.
    expect((await sharedDoc())?.entries).toHaveLength(3);
    // Another script version is another navigation.
    description = { ...description, navigation: { ...SCRIPT, script_url: 'https://accounts.example.test/tools/nav/2.js' } };
    await bind(service);
    _newNavigationIsolateForTests();
    await sharedNavigation(query);
    expect(service.navigation).toHaveBeenCalledTimes(6);
  });

  it('keeps no failure for other isolates, and checks a kept answer again before it renders it', async () => {
    const service = provider();
    await bind(service);
    answer = () => ({ ok: false, error: { code: 'provider_unavailable', status: 503, message: 'down' } });
    expect(await sharedNavigation(query)).toBeNull();
    expect(await sharedDoc()).toBeNull();
    answer = () => ({ ok: true, value: ANSWER });
    _newNavigationIsolateForTests();
    expect(await sharedNavigation(query)).toContain('<acme-nav');
    const { getStore } = await import('../../lib/datastore');
    const doc = (await sharedDoc())!;
    const entries = doc.entries as Array<Record<string, unknown>>;
    await getStore().setDoc(_sharedNavigationPathForTests('u1'), { ...doc, entries: [{ ...entries[0], answer: { ...ANSWER, attributes: { onclick: 'alert(1)' } } }] });
    _newNavigationIsolateForTests();
    expect(await sharedNavigation(query)).not.toContain('onclick');
    expect(service.navigation).toHaveBeenCalledTimes(3);
  });

  it('is dropped with the person\'s access answer, for every isolate', async () => {
    const service = provider();
    await bind(service);
    await sharedNavigation(query);
    await forgetCachedAccess('u1', 'session_ended');
    expect(await sharedDoc()).toMatchObject({ epoch: expect.any(String), dropped_at: expect.any(Number) });
    await sharedNavigation(query);
    _newNavigationIsolateForTests();
    expect(await sharedNavigation(query)).toContain('<acme-nav');
    expect(service.navigation).toHaveBeenCalledTimes(2);
  });

  it('never keeps an answer asked for before a drop, in this isolate or for others', async () => {
    const service = provider();
    await bind(service);
    let release!: () => void;
    answer = () => new Promise(resolve => { release = () => resolve({ ok: true, value: ANSWER }); });
    const asking = sharedNavigation(query, { timeoutMs: 5_000 });
    await vi.waitFor(() => expect(service.navigation).toHaveBeenCalledTimes(1));
    await forgetCachedAccess('u1', 'session_ended');
    release();
    expect(await asking).toContain('<acme-nav');
    expect(await sharedDoc()).not.toHaveProperty('entries');
    answer = () => ({ ok: true, value: ANSWER });
    await sharedNavigation(query);
    expect(service.navigation).toHaveBeenCalledTimes(2);

    // Dropped in another isolate (only the store records it): not kept for anyone, nor here.
    _newNavigationIsolateForTests();
    await forgetCachedAccess('u1', 'forget');
    _newNavigationIsolateForTests();
    answer = () => new Promise(resolve => { release = () => resolve({ ok: true, value: ANSWER }); });
    const again = sharedNavigation(query, { timeoutMs: 5_000 });
    await vi.waitFor(() => expect(service.navigation).toHaveBeenCalledTimes(3));
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(_sharedNavigationPathForTests('u1'), { epoch: 'elsewhere', dropped_at: Date.now(), delete_at: Date.now() + 600_000 });
    release();
    expect(await again).toContain('<acme-nav');
    expect(await sharedDoc()).toMatchObject({ epoch: 'elsewhere' });
    expect(await sharedDoc()).not.toHaveProperty('entries');
    answer = () => ({ ok: true, value: ANSWER });
    await sharedNavigation(query);
    expect(service.navigation).toHaveBeenCalledTimes(4);
  });

  it('does not let a page right after a drop join a question asked before it', async () => {
    const service = provider();
    await bind(service);
    let release!: () => void;
    const before = { ...ANSWER, data: { ...ANSWER.data as object, person: { name: 'Before the drop' } } };
    answer = () => new Promise(resolve => { release = () => resolve({ ok: true, value: before }); });
    const asking = sharedNavigation(query, { timeoutMs: 5_000 });
    await vi.waitFor(() => expect(service.navigation).toHaveBeenCalledTimes(1));
    const releaseFirst = release;
    await forgetCachedAccess('u1', 'session_ended');
    answer = () => ({ ok: true, value: ANSWER });
    const after = await sharedNavigation(query, { timeoutMs: 5_000 });
    expect(service.navigation).toHaveBeenCalledTimes(2);
    expect(after).not.toContain('Before the drop');
    releaseFirst();
    expect(await asking).toContain('Before the drop');
    // The answer asked for before the drop is kept nowhere; the one after it is.
    expect(await sharedNavigation(query)).toBe(after);
    _newNavigationIsolateForTests();
    expect(await sharedNavigation(query)).toBe(after);
    expect(service.navigation).toHaveBeenCalledTimes(2);
  });

  it('keeps answers for two contexts asked at once, and still answers when the store cannot be read', async () => {
    const service = provider();
    await bind(service);
    await Promise.all([sharedNavigation(query), sharedNavigation({ user_id: 'u1', organization_id: 'acme' })]);
    expect((await sharedDoc())?.entries).toHaveLength(2);
    const { getStore } = await import('../../lib/datastore');
    const store = getStore();
    const getDoc = store.getDoc.bind(store);
    vi.spyOn(store, 'getDoc').mockImplementation(async (path: string) => {
      if (path === _sharedNavigationPathForTests('u2')) throw new Error('store down');
      return getDoc(path) as never;
    });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await sharedNavigation({ ...query, user_id: 'u2' })).toContain('<acme-nav');
    expect(await sharedNavigation({ ...query, user_id: 'u2' })).toContain('<acme-nav');
    expect(service.navigation).toHaveBeenCalledTimes(3);
  });
});

describe('a provider bound only to link people (ACCESS_PROVIDER_MODE=link)', () => {
  it('draws no shared navigation and leaves the script policy alone', async () => {
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'link');
    try {
      const service = provider();
      await bind(service);
      expect(await navigationScript()).toBeNull();
      expect(await sharedNavigation({ user_id: 'u1' })).toBeNull();
      expect(await pageNavigation('u1', { orgId: 'acme' })).toBeNull();
      const html = new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html', 'Content-Security-Policy': "script-src 'self' blob:" } });
      expect((await allowNavigationScript('/app', html)).headers.get('content-security-policy')).toBe("script-src 'self' blob:");
      expect(service.navigation).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe('switching Organization from a link', () => {
  async function get(url: string, cookies: Map<string, string>, site?: string) {
    const { GET } = await import('../../pages/app/switch');
    const jar = {
      get: (name: string) => cookies.has(name) ? { value: cookies.get(name)! } : undefined,
      set: (name: string, value: string) => { cookies.set(name, value); },
      delete: (name: string) => { cookies.delete(name); },
    };
    const request = new Request(url, { headers: site ? { 'Sec-Fetch-Site': site } : {} });
    return GET({ cookies: jar, url: new URL(url), request } as never) as Promise<Response>;
  }

  it('selects an Organization the person works in and opens the dashboard', async () => {
    await bind(provider());
    const auth = await import('../../lib/auth');
    vi.spyOn(auth, 'getSession').mockResolvedValue({ userId: 'u1', email: 'u1@example.test', orgId: undefined });
    const cookies = new Map<string, string>();
    const response = await get('https://portal.test/app/switch?organization_id=acme&group_id=everyone', cookies);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/app');
    expect(JSON.parse(cookies.get('typeroll_organization')!)).toEqual({ userId: 'u1', orgId: 'acme' });
    const other = new Map<string, string>();
    await get('https://portal.test/app/switch?organization_id=globex', other);
    expect(other.has('typeroll_organization')).toBe(false);
  });

  it('asks before switching for a link from another site, and switches from this one or the same site', async () => {
    await bind(provider());
    const auth = await import('../../lib/auth');
    vi.spyOn(auth, 'getSession').mockResolvedValue({ userId: 'u1', email: 'u1@example.test', orgId: undefined });
    const cookies = new Map<string, string>();
    const asked = await get('https://portal.test/app/switch?organization_id=acme', cookies, 'cross-site');
    expect(asked.status).toBe(200);
    expect(asked.headers.get('cache-control')).toBe('no-store');
    const page = await asked.text();
    expect(page).toContain('<a href="/app/switch?organization_id=acme">Open Acme</a>');
    expect(cookies.has('typeroll_organization')).toBe(false);
    // An Organization the person does not work in: nothing to ask, nothing changes.
    const unknown = await get('https://portal.test/app/switch?organization_id=globex', cookies, 'cross-site');
    expect(unknown.headers.get('location')).toBe('/app');
    for (const site of ['same-origin', 'same-site', 'none']) {
      const jar = new Map<string, string>();
      expect((await get('https://portal.test/app/switch?organization_id=acme', jar, site)).headers.get('location')).toBe('/app');
      expect(JSON.parse(jar.get('typeroll_organization')!)).toEqual({ userId: 'u1', orgId: 'acme' });
    }
  });

  it('sends a signed-out person to sign in first', async () => {
    const auth = await import('../../lib/auth');
    vi.spyOn(auth, 'getSession').mockResolvedValue(null);
    const response = await get('https://portal.test/app/switch?organization_id=acme', new Map());
    expect(response.headers.get('location')).toBe('/login?next=%2Fapp%2Fswitch%3Forganization_id%3Dacme');
  });
});
