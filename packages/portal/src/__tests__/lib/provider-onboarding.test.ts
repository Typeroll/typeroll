// A person signed in through an external access provider without an
// Organization here: /onboarding renders a page with ways on instead of the
// 409 "Managed elsewhere" answer, and its "Create a Typeroll account" starts
// account creation at the provider although they are signed in. No redirect
// leads back to where it came from. Unchanged without a provider.
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
vi.mock('astro:middleware', () => ({ defineMiddleware: (handler: unknown) => handler }));
vi.mock('../../lib/data-schema', () => ({ requireCurrentDataSchema: vi.fn() }));
const auth = vi.hoisted(() => ({ identity: null as unknown }));
vi.mock('../../lib/auth', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/auth')>(),
  getSessionIdentity: vi.fn(async () => auth.identity),
}));
import { OIDC_CLIENT, OIDC_ISSUER, fakeOidcProvider } from '../helpers/oidc-provider';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { onRequest } from '../../middleware';
import { GET as signUp } from '../../pages/signup/provider';
import { setAccessProviderRuntime } from '../../lib/access-provider';
import { _resetExternalAccessForTests } from '../../lib/access-provider/external';
import { ACCESS_PROVIDER_API, ACCESS_PROVIDER_VERSION, type AccessOrganization, type AccessProviderMethods } from '../../lib/access-provider/contract';
import { getStore } from '../../lib/datastore';
import { onboardingPath, portalDestination } from '../../lib/onboarding';

const ORIGIN = 'https://portal.example.test';
const page = fs.readFileSync(fileURLToPath(new URL('../../pages/onboarding.astro', import.meta.url)), 'utf8');
let organizations: AccessOrganization[];
let bound: boolean;

const service = {
  describe: async () => ({ ok: true, value: { api: ACCESS_PROVIDER_API, version: ACCESS_PROVIDER_VERSION, name: 'Example Accounts', manage_url: 'https://accounts.example.test/people' } }),
  access: async () => ({ ok: true, value: { organizations } }),
} as unknown as AccessProviderMethods;

const signedIn = (orgId?: string, emailVerified = true) => { auth.identity = { userId: 'u1', email: 'ada@example.test', orgId, emailVerified }; };

async function middleware(pathname: string) {
  const url = new URL(pathname, ORIGIN);
  const next = vi.fn(async () => new Response('page', { headers: { 'Content-Type': 'text/html' } }));
  const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
  const response = await onRequest({ url, request: new Request(url), cookies: { get: () => undefined }, locals: {}, redirect } as never, next as never) as Response;
  return { response, next };
}

async function signup(query = '') {
  const url = new URL(`/signup/provider${query}`, ORIGIN);
  const response = await signUp({ cookies: { get: () => undefined }, request: new Request(url), url } as never) as Response;
  return { status: response.status, location: new URL(response.headers.get('location')!, ORIGIN) };
}

function env(signUpOn = true) {
  vi.stubEnv('SERVICE_ROLE', 'portal');
  vi.stubEnv('DEPLOY_QUEUE', 'cloud_tasks');
  vi.stubEnv('AUTH_SECRET', 'test-auth-secret-0123456789abcdef-0123456789');
  vi.stubEnv('PORTAL_PUBLIC_URL', ORIGIN);
  vi.stubEnv('OIDC_SIGNIN_ISSUER', OIDC_ISSUER);
  vi.stubEnv('OIDC_SIGNIN_CLIENT_ID', OIDC_CLIENT.clientId);
  vi.stubEnv('OIDC_SIGNIN_CLIENT_SECRET', OIDC_CLIENT.clientSecret);
  vi.stubEnv('OIDC_SIGNIN_SIGNUP', signUpOn ? 'on' : 'off');
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  env();
  organizations = [];
  bound = true;
  auth.identity = null;
  _resetExternalAccessForTests();
  setAccessProviderRuntime(() => bound ? service : null);
  vi.stubGlobal('fetch', fakeOidcProvider().fetch);
  await getStore().setDoc(paths.org('acme'), { id: 'acme', name: 'Acme', slug: 'acme', plan: 'free' });
  await getStore().setDoc(paths.site('acme', 'shop'), { name: 'Shop', slug: 'shop' });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setAccessProviderRuntime(null);
});

const siteMemberAccess = (): AccessOrganization[] => [{ id: 'acme', name: 'Acme', role: null,
  groups: [{ id: 'default', name: 'Default', default: true, internal: false, capabilities: ['typeroll.site.read'] }] }];

describe('/onboarding with an access provider', () => {
  it('is rendered by the page, not answered 409, and /app leads there once', async () => {
    signedIn();
    expect((await middleware('/app')).response.headers.get('location')).toBe('/onboarding');
    const { response, next } = await middleware('/onboarding');
    expect(next).toHaveBeenCalled();
    expect(response.status).toBe(200);
    // The page itself sends on only someone who has something to open.
    expect(portalDestination(undefined, false, '/app/sites/x', false)).toBeNull();
  });

  it('offers access from an administrator, an own account and signing out', () => {
    const managed = page.slice(page.indexOf('{managed ? ('), page.indexOf(') : ('));
    expect(page).toContain("t('core.onboarding.heading_none')");
    expect(managed).toContain('{session.email}');
    expect(managed).toContain("t('core.onboarding.ask_admin', { provider: providerName })");
    expect(managed).toContain('{provider?.manage_url && ');
    expect(managed).toMatch(/href=\{signUpPath\}[^>]*>\{t\('core\.onboarding\.create_account'\)\}</);
    // The portal's own sign-out: a same-origin POST (pages/api/auth/logout.ts).
    expect(managed).toContain('<form method="POST" action="/api/auth/logout">');
    expect(managed).not.toContain('OnboardingForm');
    expect(page.slice(page.indexOf(') : ('))).toContain('<OnboardingForm client:load next={next} labels={formLabels} />');
  });

  it('sends on only a person with an Organization or a Site to open', () => {
    expect(portalDestination('acme', false, null, false)).toBe('/app');
    expect(portalDestination('acme', false, '/app/sites/x', false)).toBe('/app/sites/x');
    expect(portalDestination('acme', false, null, true)).toBeNull();
    expect(portalDestination(undefined, true, null, false)).toBe('/app');
    expect(portalDestination(undefined, true, '/app/sites/x', false)).toBe('/app/sites/x');
    expect(portalDestination(undefined, true, '/app/settings/members', false)).toBeNull();
    expect(portalDestination(undefined, true, '/app/settings/members', false, true)).toBe('/app');
    expect(portalDestination(undefined, false, '/app/settings/members', false, true)).toBeNull();
    expect(portalDestination(undefined, true, null, true)).toBeNull();
  });
});

describe('/signup/provider for a signed-in person', () => {
  const authorize = `${OIDC_ISSUER}/oauth2/authorize`;

  it('starts account creation without an Organization or Site', async () => {
    signedIn();
    const { status, location } = await signup('?next=%2Fapp%2Fsites');
    expect(status).toBe(303);
    expect(location.origin + location.pathname).toBe(authorize);
    expect(location.searchParams.get('prompt')).toBe('create');
  });

  it('goes to the portal with an Organization, or as a site member who does not ask for one', async () => {
    signedIn('acme');
    expect((await signup()).location.pathname).toBe('/app');
    expect((await signup('?add=1&next=%2Fapp%2Fsites%2Fshop')).location.pathname).toBe('/app/sites/shop');
    signedIn();
    organizations = siteMemberAccess();
    expect((await signup()).location.pathname).toBe('/app');
    expect((await signup('?add=1')).location.href).toContain(authorize);
  });

  it('treats an unconfirmed account as signed out', async () => {
    signedIn(undefined, false);
    expect((await signup()).location.href).toContain(authorize);
  });

  it('returns to /onboarding, not /login, when it cannot start', async () => {
    signedIn();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    // Another provider address: the discovery document of the first is already known.
    vi.stubEnv('OIDC_SIGNIN_ISSUER', 'https://down.example.test');
    vi.stubGlobal('fetch', async () => new Response('down', { status: 503 }));
    const failed = (await signup('?next=%2Fapp%2Fsites')).location;
    expect(failed.pathname).toBe('/onboarding');
    expect(Object.fromEntries(failed.searchParams)).toMatchObject({ error: 'provider_sign_up_unavailable', next: '/app/sites' });
    env(false);
    expect((await signup()).location.pathname).toBe('/onboarding');
    expect(onboardingPath(null)).toBe('/onboarding');
  });

  it('is unchanged without a deciding provider', async () => {
    signedIn();
    bound = false;
    expect((await signup()).location.pathname).toBe('/app');
    expect((await signup('?next=%2Fapp%2Fsites')).location.pathname).toBe('/app/sites');
    bound = true;
    vi.stubEnv('ACCESS_PROVIDER_MODE', 'link');
    expect((await signup()).location.pathname).toBe('/app');
    auth.identity = null;
    expect((await signup()).location.href).toContain(authorize);
  });
});
