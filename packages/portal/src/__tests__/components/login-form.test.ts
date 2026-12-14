// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import LoginForm from '../../components/LoginForm';
import { oauthErrorMessage } from '../../lib/auth-errors';

let root: Root;
let container: HTMLDivElement;
let request: ReturnType<typeof vi.fn>;
const location = { href: '' };

async function mount(props: Record<string, unknown> = {}) {
  if (root) await act(async () => root.unmount());
  document.body.innerHTML = '';
  container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(LoginForm, props)));
}
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const sent = (index = 0) => ({ url: request.mock.calls[index]![0] as string, body: JSON.parse((request.mock.calls[index]![1] as RequestInit).body as string) });

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  request = vi.fn(async () => reply(200, { user: { emailVerified: true } }));
  vi.stubGlobal('fetch', request);
  location.href = '';
  vi.spyOn(window, 'location', 'get').mockReturnValue(location as unknown as Location);
  await mount();
});
afterEach(async () => { await act(async () => root.unmount()); root = undefined as unknown as Root; document.body.innerHTML = ''; vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const click = async (text: string) => act(async () => { [...container.querySelectorAll('button')].find(b => b.textContent?.includes(text))!.click(); });
async function input(id: string, value: string) { await act(async () => {
  const field = container.querySelector<HTMLInputElement>(`#${id}`)!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
  field.dispatchEvent(new Event('input', { bubbles: true }));
}); }
const submit = async () => act(async () => { container.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });

it('collects a personal name separately from organization onboarding', async () => {
  expect(container.textContent).not.toContain('Continue with Google');
  await click('Sign up');
  expect(container.querySelector('#login-name')).not.toBeNull();
  expect(container.textContent).toContain('name your organization or join one');
  expect(container.querySelector<HTMLInputElement>('#login-password')!.minLength).toBe(12);
});

it('requests a password reset without a password and without revealing the account', async () => {
  await click('Forgot password'); await input('login-email', ' test@example.test '); await submit();
  expect(container.querySelector('#login-password')).toBeNull();
  expect(sent()).toEqual({ url: '/api/auth/request-password-reset', body: { email: 'test@example.test', redirectTo: '/reset-password' } });
  expect(container.querySelector('[role="status"]')?.textContent).toContain('If this address has an account');
});

it('signs in and continues to the requested page', async () => {
  await mount({ next: '/app/sites' });
  await input('login-email', 'test@example.test'); await input('login-password', 'correct horse battery'); await submit();
  expect(sent()).toEqual({ url: '/api/auth/sign-in/email', body: { email: 'test@example.test', password: 'correct horse battery', rememberMe: true } });
  expect(location.href).toBe('/app/sites');
});

it('sends an unconfirmed account to "Check your email"', async () => {
  request.mockResolvedValueOnce(reply(200, { user: { emailVerified: false } }));
  await mount({ next: '/app/sites' });
  await input('login-email', 'test@example.test'); await input('login-password', 'correct horse battery'); await submit();
  expect(location.href).toBe('/verify-email?next=%2Fapp%2Fsites');
});

it('creates an account and asks to check email without revealing whether the address was taken', async () => {
  request.mockResolvedValueOnce(reply(200, { token: null, user: { emailVerified: false } }));
  await mount({ next: '/app/sites', initialMode: 'signup' });
  await input('login-name', ' Test Person '); await input('login-email', 'test@example.test'); await input('login-password', 'long-password-123'); await submit();
  expect(sent()).toEqual({ url: '/api/auth/sign-up/email', body: { name: 'Test Person', email: 'test@example.test', password: 'long-password-123', callbackURL: '/verify-email?next=%2Fapp%2Fsites' } });
  // No session was started: the page stays on sign-in with a notice.
  expect(location.href).toBe('');
  expect(container.querySelector('[role="status"]')?.textContent).toContain('Check your email. We sent a message to test@example.test');
  expect(container.querySelector('[role="status"]')?.textContent).toContain('If you already have an account, sign in or reset your password.');
  expect(container.querySelector('h2')?.textContent).toBe('Sign in');
});

it('maps account errors to safe copy', async () => {
  request.mockResolvedValueOnce(reply(401, { code: 'INVALID_EMAIL_OR_PASSWORD', message: 'INTERNAL details' }));
  await input('login-email', 'test@example.test'); await input('login-password', 'password'); await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Could not sign in');
  expect(container.textContent).not.toContain('INTERNAL');
  request.mockResolvedValueOnce(reply(429, {}));
  await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Too many attempts');
  expect(location.href).toBe('');
});

it('shows GitHub sign-in only when the deployment enables it and starts it on the server', async () => {
  expect(container.textContent).not.toContain('Continue with GitHub');
  await mount({ githubSignIn: true, next: '/app/sites' });
  request.mockResolvedValueOnce(reply(200, { url: 'https://github.com/login/oauth/authorize?state=x', redirect: true }));
  await click('Continue with GitHub');
  expect(sent()).toEqual({ url: '/api/auth/sign-in/social', body: { provider: 'github', callbackURL: '/app/sites', errorCallbackURL: '/login?next=%2Fapp%2Fsites' } });
  expect(location.href).toBe('https://github.com/login/oauth/authorize?state=x');
});

it('explains a GitHub sign-in that could not be linked', async () => {
  await mount({ initialError: oauthErrorMessage('unable_to_link_account') });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('An account already uses this email address');
  expect(oauthErrorMessage(null)).toBeNull();
});

it('shows the OIDC provider only when configured and starts it on the server with the provider named for errors', async () => {
  expect(container.textContent).not.toContain('Continue with Example ID');
  await mount({ externalSignIn: { providerId: 'example-id', name: 'Example ID' }, next: '/app/sites' });
  request.mockResolvedValueOnce(reply(200, { url: 'https://id.example.test/oauth2/authorize?state=x', redirect: true }));
  await click('Continue with Example ID');
  expect(sent()).toEqual({ url: '/api/auth/sign-in/social', body: { provider: 'example-id', callbackURL: '/app/sites', errorCallbackURL: '/login?provider=example-id&next=%2Fapp%2Fsites' } });
  expect(location.href).toBe('https://id.example.test/oauth2/authorize?state=x');
  // Password sign-in stays beside it.
  expect(container.querySelector('#login-password')).not.toBeNull();
  expect(container.querySelector('[aria-hidden="true"]')?.textContent).toBe('or');
});

it('hides the password form when password sign-in is off', async () => {
  await mount({ externalSignIn: { providerId: 'example-id', name: 'Example ID' }, passwordSignIn: false, initialMode: 'signup',
    initialError: oauthErrorMessage('account_not_linked', { provider: 'Example ID', passwordSignIn: false }) });
  expect(container.querySelector('form')).toBeNull();
  expect(container.querySelector('#login-password')).toBeNull();
  expect(container.textContent).not.toContain('Sign up');
  expect(container.textContent).not.toContain('Forgot password');
  expect(container.querySelector('h2')?.textContent).toBe('Sign in');
  expect(container.querySelector('[role="alert"]')?.textContent).toBe('An account already uses this email address, and Example ID has not confirmed that the address is verified. Verify it with Example ID and try again.');
  expect(container.textContent).toContain('Continue with Example ID');
});

it('says so when no sign-in method is left', async () => {
  await mount({ passwordSignIn: false });
  expect(container.textContent).toContain('Sign-in is not available on this server');
});

it('offers no sign-up when password sign-up is off', async () => {
  await mount({ passwordSignUp: false, initialMode: 'signup' });
  expect(container.querySelector('h2')?.textContent).toBe('Sign in');
  expect(container.querySelector('#login-name')).toBeNull();
  expect(container.textContent).not.toContain('Need an account? Sign up');
  await click('Forgot password');
  expect(container.textContent).toContain('Already have an account? Sign in');
});

it('names the failed provider in error copy', () => {
  expect(oauthErrorMessage('access_denied', { provider: 'Example ID' })).toBe('Example ID sign-in was cancelled.');
  expect(oauthErrorMessage('access_denied')).toBe('GitHub sign-in was cancelled.');
  expect(oauthErrorMessage('server_error', { provider: 'Example ID', passwordSignIn: false })).toBe('Could not sign in with Example ID. Please try again.');
  expect(oauthErrorMessage('email_not_verified', { provider: 'Example ID' })).toBe('Example ID has not verified your email address, so no account was created. Verify the address with Example ID and try again.');
  expect(oauthErrorMessage('server_error')).toBe('Could not sign in with GitHub. Please try again or use your email and password.');
});

it('offers account creation at the provider when provider sign-up is on, with prompt=create', async () => {
  await mount({ externalSignIn: { providerId: 'example-id', name: 'Example ID', signUp: true }, passwordSignIn: false, next: '/app/sites' });
  expect(container.textContent).toContain('Continue with Example ID');
  expect(container.textContent).not.toContain('Create an account with Example ID');
  await click('Need an account? Sign up');
  expect(container.querySelector('h2')?.textContent).toBe('Create your account');
  expect(container.querySelector('form')).toBeNull();
  expect(container.textContent).not.toContain('Continue with Example ID');
  request.mockResolvedValueOnce(reply(200, { url: 'https://id.example.test/oauth2/authorize?prompt=create', redirect: true }));
  await click('Create an account with Example ID');
  expect(sent()).toEqual({ url: '/api/auth/sign-in/social', body: {
    provider: 'example-id', callbackURL: '/app/sites', errorCallbackURL: '/login?mode=signup&provider=example-id&next=%2Fapp%2Fsites',
    additionalParams: { prompt: 'create' },
  } });
  expect(location.href).toBe('https://id.example.test/oauth2/authorize?prompt=create');
});

it('keeps password sign-up beside provider sign-up and hides its form when password sign-up is off', async () => {
  await mount({ externalSignIn: { providerId: 'example-id', name: 'Example ID', signUp: true }, initialMode: 'signup' });
  expect(container.textContent).toContain('Create an account with Example ID');
  expect(container.querySelector('#login-name')).not.toBeNull();
  await mount({ externalSignIn: { providerId: 'example-id', name: 'Example ID', signUp: true }, passwordSignUp: false, initialMode: 'signup' });
  expect(container.querySelector('h2')?.textContent).toBe('Create your account');
  expect(container.querySelector('form')).toBeNull();
  expect(container.textContent).toContain('Create an account with Example ID');
  await click('Already have an account? Sign in');
  expect(container.querySelector('#login-password')).not.toBeNull();
  expect(container.textContent).toContain('Forgot password');
});

it('offers no provider sign-up when it is off', async () => {
  await mount({ externalSignIn: { providerId: 'example-id', name: 'Example ID' }, passwordSignIn: false, initialMode: 'signup' });
  expect(container.textContent).not.toContain('Create an account with');
  expect(container.textContent).not.toContain('Sign up');
  expect(oauthErrorMessage('provider_sign_up_unavailable', { provider: 'Example ID' })).toBe('Account creation with Example ID could not be started. Please try again in a moment.');
});
