import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_PROVIDER_FORM, configuredSignInFlow, detectSignInFlow, providerCredentials, providerForm, signInFinished, signInFlow, signInThroughProvider,
} from './lib/e2e-sign-in.mjs';

const PORTAL = 'https://cms.e2e.example.test';
const PROVIDER = 'https://id.e2e.example.test';
const ENV = {
  TYPEROLL_E2E_OWNER_EMAIL: 'owner@e2e.example.test',
  TYPEROLL_E2E_OWNER_PROVIDER_PASSWORD: 'synthetic-provider-password',
};

test('chooses the flow from TYPEROLL_E2E_SIGN_IN or the target\'s public version answer', () => {
  assert.equal(configuredSignInFlow({}), 'auto');
  assert.throws(() => configuredSignInFlow({ TYPEROLL_E2E_SIGN_IN: 'sso' }), /auto, password or provider/);
  assert.equal(signInFlow({}, { sign_in: { mode: 'provider_only', provider_id: 'oidc', provider_name: 'Example ID' } }), 'provider');
  assert.equal(signInFlow({}, { sign_in: { mode: 'standard' } }), 'password');
  // A target that predates `sign_in`.
  assert.equal(signInFlow({}, { core_version: '0.3.128' }), 'password');
  assert.equal(signInFlow({ TYPEROLL_E2E_SIGN_IN: 'provider' }, { sign_in: { mode: 'standard' } }), 'provider');
  assert.equal(signInFlow({ TYPEROLL_E2E_SIGN_IN: 'password' }, { sign_in: { mode: 'provider_only' } }), 'password');
  assert.throws(() => signInFlow({}, { sign_in: { mode: 'unavailable' } }), /unavailable/);
});

test('reads the version answer once and fails when it cannot', async () => {
  const requests = [];
  const request = (status, body) => ({
    get: async (url) => { requests.push(url); return { status: () => status, json: async () => body }; },
  });
  assert.equal(await detectSignInFlow(request(200, { sign_in: { mode: 'provider_only' } }), PORTAL, {}), 'provider');
  assert.deepEqual(requests, [`${PORTAL}/api/version`]);
  await assert.rejects(detectSignInFlow(request(503, null), PORTAL, {}), /TYPEROLL_E2E_SIGN_IN/);
  assert.equal(await detectSignInFlow({ get: async () => { throw new Error('not asked'); } }, PORTAL, { TYPEROLL_E2E_SIGN_IN: 'password' }), 'password');
});

test('takes provider credentials and form selectors from the environment, naming only variables', () => {
  assert.deepEqual(providerCredentials('owner', ENV), { email: 'owner@e2e.example.test', password: 'synthetic-provider-password' });
  assert.deepEqual(providerCredentials('owner', { ...ENV, TYPEROLL_E2E_OWNER_PROVIDER_EMAIL: 'owner@id.example.test' }).email, 'owner@id.example.test');
  assert.throws(() => providerCredentials('owner', { TYPEROLL_E2E_OWNER_EMAIL: 'owner@e2e.example.test' }), /^Error: TYPEROLL_E2E_OWNER_PROVIDER_PASSWORD is required/);
  assert.throws(() => providerCredentials('site_editor', {}), /TYPEROLL_E2E_SITE_EDITOR_EMAIL is required/);
  assert.throws(() => providerCredentials('../owner', ENV), /Unknown E2E persona/);
  assert.deepEqual(providerForm({}), DEFAULT_PROVIDER_FORM);
  assert.deepEqual(providerForm({ TYPEROLL_E2E_PROVIDER_EMAIL_SELECTOR: '#login', TYPEROLL_E2E_PROVIDER_CONSENT_SELECTOR: 'button.allow' }), {
    ...DEFAULT_PROVIDER_FORM, email: '#login', consent: 'button.allow',
  });
});

test('knows when the flow is back on the portal', () => {
  const at = (path) => signInFinished(new URL(path, PORTAL), PORTAL);
  assert.equal(at('/app/sites'), true);
  assert.equal(at('/login?error=access_denied'), true);
  assert.equal(at('/login?next=%2Fapp'), false);
  assert.equal(at('/api/auth/callback/oidc?code=x'), false);
  assert.equal(signInFinished(new URL('/app', PROVIDER), PORTAL), false);
});

/**
 * A browser page against a portal in provider-only sign-in and a provider whose sign-in form takes one page, or
 * two (address, then password). Only what the helper uses.
 */
function fakeBrowser({ twoStep = false, providerSession = false, refuse = null, sessionEmail = 'owner@e2e.example.test', consent = false, wrongPassword = false } = {}) {
  let url = 'about:blank';
  const filled = {};
  // The browser context: signed in as another persona until the helper clears its cookies.
  const state = { cookies: ['portal-session-of-another-persona'], passwordsSent: 0 };
  let step = 'address';
  const providerSelectors = () => {
    if (consent && step === 'consent') return ['button.allow'];
    if (!twoStep) return ['input[type="email"]', 'input[type="password"]', 'button[type="submit"]'];
    return step === 'address' ? ['input[type="email"]', 'button[type="submit"]'] : ['input[type="password"]', 'button[type="submit"]'];
  };
  const shown = (selector) => new URL(url).origin === PROVIDER && selector.split(',').some((part) => providerSelectors().includes(part.trim()));
  const back = () => { url = refuse ? `${PORTAL}/login?provider=oidc&error=${refuse}` : `${PORTAL}/app/sites`; };
  const locator = (selector) => ({
    first: () => locator(selector),
    waitFor: async () => { if (!shown(selector)) throw new Error('not visible'); },
    isVisible: async () => shown(selector),
    isEditable: async () => shown(selector),
    fill: async (value) => { assert.ok(shown(selector)); filled[selector] = value; },
    click: async () => {
      assert.ok(shown(selector));
      if (selector === 'button.allow') return back();
      if (twoStep && step === 'address') { step = 'password'; return; }
      state.passwordsSent++;
      // A refused password shows the same form again.
      if (wrongPassword) return;
      if (consent) { step = 'consent'; return; }
      back();
    },
  });
  return {
    filled,
    state,
    page: {
      url: () => url,
      context: () => ({ clearCookies: async () => { state.cookies = []; } }),
      goto: async (target) => {
        assert.equal(target, `${PORTAL}/login?next=%2Fapp`);
        assert.deepEqual(state.cookies, [], 'an earlier persona\'s cookies are cleared before sign-in');
        // /login continues to the provider; one that remembers the person returns at once.
        url = `${PROVIDER}/sign-in?client_id=typeroll`;
        if (providerSession) back();
      },
      waitForURL: async (predicate) => { if (!predicate(new URL(url))) throw new Error('timeout'); },
      locator,
      request: { get: async () => ({ status: () => 200, json: async () => ({ user: { id: 'typeroll-e2e-owner', email: sessionEmail } }) }) },
    },
  };
}

test('signs in through the provider\'s own form and checks the session is the persona\'s', async () => {
  const browser = fakeBrowser();
  assert.deepEqual(await signInThroughProvider(browser.page, { persona: 'owner', portalOrigin: PORTAL, env: ENV }), { user_id: 'typeroll-e2e-owner' });
  assert.equal(browser.filled[DEFAULT_PROVIDER_FORM.email], 'owner@e2e.example.test');
  assert.equal(browser.filled[DEFAULT_PROVIDER_FORM.password], 'synthetic-provider-password');
});

test('handles a two-page provider form, a remembered provider session and a configured consent screen', async () => {
  const twoStep = fakeBrowser({ twoStep: true });
  await signInThroughProvider(twoStep.page, { persona: 'owner', portalOrigin: PORTAL, env: ENV });
  assert.equal(twoStep.filled[DEFAULT_PROVIDER_FORM.password], 'synthetic-provider-password');
  const remembered = fakeBrowser({ providerSession: true });
  await signInThroughProvider(remembered.page, { persona: 'owner', portalOrigin: PORTAL, env: ENV });
  assert.deepEqual(remembered.filled, {});
  const consent = fakeBrowser({ consent: true });
  await signInThroughProvider(consent.page, { persona: 'owner', portalOrigin: PORTAL, env: { ...ENV, TYPEROLL_E2E_PROVIDER_CONSENT_SELECTOR: 'button.allow' } });
});

test('reports a refusal, a stuck form or another account without credentials or URLs', async () => {
  const check = (error) => {
    assert.doesNotMatch(error.message, /synthetic-provider-password|https?:/);
    return true;
  };
  await assert.rejects(signInThroughProvider(fakeBrowser({ refuse: 'email_not_verified' }).page, { persona: 'owner', portalOrigin: PORTAL, env: ENV }),
    (error) => /refused for the owner persona \(email_not_verified\)/.test(error.message) && check(error));
  await assert.rejects(signInThroughProvider(fakeBrowser({ consent: true }).page, { persona: 'owner', portalOrigin: PORTAL, env: ENV }),
    (error) => /did not complete for the owner persona/.test(error.message) && check(error));
  await assert.rejects(signInThroughProvider(fakeBrowser({ sessionEmail: 'someone@else.example.test' }).page, { persona: 'owner', portalOrigin: PORTAL, env: ENV }),
    (error) => /its own account/.test(error.message) && check(error));
});

test('clears an earlier persona\'s cookies and submits a refused password only once', async () => {
  const browser = fakeBrowser();
  await signInThroughProvider(browser.page, { persona: 'owner', portalOrigin: PORTAL, env: ENV });
  assert.deepEqual(browser.state.cookies, []);
  for (const twoStep of [false, true]) {
    const refused = fakeBrowser({ wrongPassword: true, twoStep });
    await assert.rejects(signInThroughProvider(refused.page, { persona: 'owner', portalOrigin: PORTAL, env: ENV }), (error) => {
      assert.match(error.message, /did not accept the owner persona's sign-in; check TYPEROLL_E2E_OWNER_PROVIDER_PASSWORD/);
      assert.doesNotMatch(error.message, /synthetic-provider-password|https?:/);
      return true;
    });
    assert.equal(refused.state.passwordsSent, 1);
  }
});
