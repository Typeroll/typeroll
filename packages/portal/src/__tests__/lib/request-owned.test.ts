// Work in progress is joined only by the request that started it (lib/runtime/request-owned.ts): on Workers,
// what a request waits for ends with that request, so another request must not wait for it. A settled value is
// shared between requests as before.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { withErrorLog } from '../../lib/runtime/error-log';
import { asInvocation, joinOwn, RequestOwned } from '../../lib/runtime/request-owned';
import {
  ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION,
  type AccessNavigation, type AccessProviderDescription, type AccessProviderMethods, type AccessResult, type PersonAccess,
} from '../../lib/access-provider/contract';
import { accessDecisions, setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests, externalAccessDescription } from '../../lib/access-provider/external';
import { _resetNavigationForTests, sharedNavigation } from '../../lib/access-provider/navigation';
import { currentPublicationRendererDigest, setPublicationTemplateLoader } from '../../lib/publishing/source-tree';

/** Run `work` as one request, as the middleware does. */
function inRequest<T>(work: () => T | Promise<T>): Promise<T> {
  let result!: T;
  return withErrorLog({ request: new Request('https://portal.example.test/app') }, async () => {
    result = await work();
    return new Response(null);
  }, () => undefined).then(() => result);
}

/** Never answers, as what a request waited for when that request has ended. */
const never = <T>() => new Promise<T>(() => undefined);

describe('work in progress, by request', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is started once within a request', async () => {
    const inProgress = new RequestOwned<string, Promise<number>>();
    const start = vi.fn(async () => 1);
    await inRequest(async () => {
      const first = joinOwn(inProgress, 'k', start);
      expect(joinOwn(inProgress, 'k', start)).toBe(first);
      expect(await first).toBe(1);
      // Settled: no longer in progress.
      expect(inProgress.get('k')).toBeUndefined();
    });
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('is not handed to another request', async () => {
    const inProgress = new RequestOwned<string, Promise<number>>();
    let starts = 0;
    const start = () => (starts++ === 0 ? never<number>() : Promise.resolve(2));
    let first: Promise<number> | undefined;
    await inRequest(() => { first = joinOwn(inProgress, 'k', start); });
    expect(await inRequest(async () => {
      const own = joinOwn(inProgress, 'k', start);
      expect(own).not.toBe(first);
      return own;
    })).toBe(2);
    expect(starts).toBe(2);
  });

  it('stays shared outside a request on Node.js', async () => {
    const inProgress = new RequestOwned<string, Promise<number>>();
    const start = vi.fn(async () => 1);
    const first = joinOwn(inProgress, 'k', start);
    expect(joinOwn(inProgress, 'k', start)).toBe(first);
    await first;
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('is not kept outside a request on Workers, except within a named invocation', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' });
    const inProgress = new RequestOwned<string, Promise<number>>();
    const start = vi.fn(() => never<number>());
    expect(joinOwn(inProgress, 'k', start)).not.toBe(joinOwn(inProgress, 'k', start));
    expect(start).toHaveBeenCalledTimes(2);
    const first = asInvocation(() => {
      const own = joinOwn(inProgress, 'k', start);
      expect(joinOwn(inProgress, 'k', start)).toBe(own);
      return own;
    });
    expect(start).toHaveBeenCalledTimes(3);
    expect(asInvocation(() => joinOwn(inProgress, 'k', start))).not.toBe(first);
    expect(start).toHaveBeenCalledTimes(4);
  });
});

describe('questions to the access provider, by request', () => {
  const SCRIPT = {
    script_url: 'https://accounts.example.test/tools/nav/1.js',
    integrity: 'sha384-U8w+1KN8RhkwStF79LLjAnLsdfOksPRqlH65do5uXBnya/jOnJOjJic7Hz7pQgOw', element: 'acme-nav',
  };
  const DESCRIPTION: AccessProviderDescription = { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: null, navigation: SCRIPT };
  const ACCESS: AccessResult<PersonAccess> = { ok: true, value: { organizations: [{ id: 'acme', name: 'Acme', role: 'owner', groups: [
    { id: 'everyone', name: 'Everyone', default: true, internal: true, capabilities: ['typeroll.site.read'] },
  ] }] } };
  const NAVIGATION: AccessResult<AccessNavigation> = { ok: true, value: { data: { version: 1 }, fallback: [{ label: 'Typeroll', url: '/app' }] } };

  // The first call of the method under test never answers; later ones do.
  let unanswered: 'describe' | 'access' | 'navigation';
  let calls: Record<'describe' | 'access' | 'navigation', number>;
  const answered = <T>(method: 'describe' | 'access' | 'navigation', value: T): Promise<T> =>
    calls[method]++ === 0 && unanswered === method ? never<T>() : Promise.resolve(value);
  const service: AccessProviderMethods = {
    describe: () => answered('describe', { ok: true, value: DESCRIPTION }),
    signedIn: async () => ({ ok: true, value: { stored: true } }),
    access: () => answered('access', ACCESS),
    members: async () => ({ ok: true, value: { members: [] } }),
    forget: async () => ({ ok: true, value: { forgotten: true } }),
    navigation: () => answered('navigation', NAVIGATION),
  };

  beforeEach(async () => {
    makeTmpFixtures();
    await resetDatastore();
    await getStore().setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
    calls = { describe: 0, access: 0, navigation: 0 };
    _resetExternalAccessForTests();
    _resetNavigationForTests();
    setAccessProviderRuntime(() => service);
  });
  afterEach(() => {
    _resetExternalAccessForTests();
    _resetNavigationForTests();
    setAccessProviderRuntime(null);
  });

  it('asks for a person\'s access once per request, and another request does not wait for an unanswered question', async () => {
    unanswered = 'access';
    const role = () => accessDecisions().organizationRole('u1', 'acme');
    // The first request asks twice and ends before the provider answers.
    await inRequest(() => { void role(); void role(); });
    await vi.waitFor(() => expect(calls.access).toBe(1));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(calls.access).toBe(1);
    // The second request asks itself and is answered.
    expect(await inRequest(role)).toBe('owner');
    expect(calls.access).toBe(2);
    // The answer, once kept, is reused by later requests.
    expect(await inRequest(role)).toBe('owner');
    expect(await role()).toBe('owner');
    expect(calls.access).toBe(2);
  });

  it('asks for the description once per request, and keeps it for every request once it has arrived', async () => {
    unanswered = 'describe';
    let first: Promise<unknown> | undefined;
    await inRequest(() => {
      first = externalAccessDescription(service);
      expect(externalAccessDescription(service)).toBe(first);
    });
    await vi.waitFor(() => expect(calls.describe).toBe(1));
    expect(await inRequest(() => externalAccessDescription(service))).toMatchObject({ name: 'Example Accounts' });
    expect(calls.describe).toBe(2);
    expect(await inRequest(() => externalAccessDescription(service))).toMatchObject({ name: 'Example Accounts' });
    expect(await externalAccessDescription(service)).toMatchObject({ name: 'Example Accounts' });
    expect(calls.describe).toBe(2);
  });

  it('asks for the navigation once per request, and another request does not wait for an unanswered question', async () => {
    unanswered = 'navigation';
    const query = { user_id: 'u1', organization_id: 'acme', group_id: 'everyone' };
    // The first request's pages give up after the timeout; its question stays unanswered.
    expect(await inRequest(() => Promise.all([sharedNavigation(query, { timeoutMs: 30 }), sharedNavigation(query, { timeoutMs: 30 })]))).toEqual([null, null]);
    expect(calls.navigation).toBe(1);
    const html = await inRequest(() => sharedNavigation(query, { timeoutMs: 2_000 }));
    expect(html).toContain('<acme-nav');
    expect(calls.navigation).toBe(2);
    expect(await inRequest(() => sharedNavigation(query, { timeoutMs: 2_000 }))).toBe(html);
    expect(calls.navigation).toBe(2);
  });
});

describe('this release\'s renderer digest, by request', () => {
  const bundled = JSON.stringify({ format: 'typeroll-publication-template', version: '1', files: { 'scripts/build.mjs': 'build', 'package-lock.json': '{}' } });

  afterEach(() => setPublicationTemplateLoader(async () => bundled));

  it('is read once per request, not awaited across requests while unread, and reused once read', async () => {
    let reads = 0;
    setPublicationTemplateLoader(() => (reads++ === 0 ? never<string>() : Promise.resolve(bundled)));
    await inRequest(() => {
      const first = currentPublicationRendererDigest();
      expect(currentPublicationRendererDigest()).toBe(first);
    });
    expect(reads).toBe(1);
    const digest = await inRequest(() => currentPublicationRendererDigest());
    expect(digest).toMatch(/^[a-f0-9]{64}$/);
    expect(reads).toBe(2);
    expect(await inRequest(() => currentPublicationRendererDigest())).toBe(digest);
    expect(await currentPublicationRendererDigest()).toBe(digest);
    expect(reads).toBe(2);
  });
});
