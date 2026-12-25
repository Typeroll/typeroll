// How the remote E2E harness signs a test persona in.
//
// A target either signs people in with a password (the portal's own sign-in)
// or, where an external access provider decides access, only through its
// OpenID Connect provider ("provider-only sign-in"). The harness asks the
// target which (`sign_in.mode` of /api/version, public and without secrets)
// unless TYPEROLL_E2E_SIGN_IN names the flow. Through the provider, the
// persona goes the way a person does: the portal's /login continues to the
// provider, the persona fills in the provider's own sign-in form, and the
// provider returns to the portal. The form's selectors are configurable, so
// any provider works; the persona's provider credentials come from
// TYPEROLL_E2E_<PERSONA>_PROVIDER_EMAIL (default: its Typeroll address) and
// TYPEROLL_E2E_<PERSONA>_PROVIDER_PASSWORD.
//
// Credentials stay in memory. Errors name the persona, a variable or an error
// code, never a credential, cookie, URL or response body.

export const SIGN_IN_FLOWS = ['auto', 'password', 'provider'];

/** Matches common provider sign-in forms; override with the TYPEROLL_E2E_PROVIDER_*_SELECTOR variables. */
export const DEFAULT_PROVIDER_FORM = Object.freeze({
  email: 'input[type="email"], input[name="email"], input[name="username"], input[autocomplete="username"]',
  password: 'input[type="password"]',
  // `#login-submit` is Pulsello's documented marker: its button has carried no `type` attribute.
  submit: '#login-submit, button[type="submit"], input[type="submit"]',
  consent: null,
});

const STEP_TIMEOUT_MS = 30_000;
const MAX_PROVIDER_STEPS = 4;

/** TYPEROLL_E2E_SIGN_IN: `auto` (default, ask the target), `password` or `provider`. */
export function configuredSignInFlow(env = process.env) {
  const value = env.TYPEROLL_E2E_SIGN_IN?.trim().toLowerCase() || 'auto';
  if (!SIGN_IN_FLOWS.includes(value)) throw new Error('TYPEROLL_E2E_SIGN_IN must be auto, password or provider');
  return value;
}

/**
 * The flow for a target: the configured one, or what its /api/version answer says. A target that predates
 * `sign_in` signs in with passwords; one that reports sign-in as unavailable cannot be signed in to.
 */
export function signInFlow(env, version) {
  const configured = configuredSignInFlow(env);
  if (configured !== 'auto') return configured;
  const mode = version?.sign_in?.mode;
  if (mode === 'provider_only') return 'provider';
  if (mode === 'unavailable') throw new Error('The target reports that sign-in is unavailable (an access provider without OpenID Connect sign-in)');
  return 'password';
}

/** Ask the target once (`request` is a Playwright APIRequestContext), unless the flow is configured. */
export async function detectSignInFlow(request, portalOrigin, env = process.env) {
  if (configuredSignInFlow(env) !== 'auto') return configuredSignInFlow(env);
  let version = null;
  try {
    const response = await request.get(`${portalOrigin}/api/version`, { maxRedirects: 0, timeout: STEP_TIMEOUT_MS });
    if (response.status() === 200) version = await response.json().catch(() => null);
  } catch {
    version = null;
  }
  if (!version) throw new Error('Could not read the target\'s /api/version to choose the sign-in flow; set TYPEROLL_E2E_SIGN_IN');
  return signInFlow(env, version);
}

function personaPrefix(persona) {
  if (typeof persona !== 'string' || !/^[a-z][a-z0-9_]{0,40}$/.test(persona)) throw new Error('Unknown E2E persona');
  return `TYPEROLL_E2E_${persona.toUpperCase()}`;
}

/** The persona's address and password at the provider. */
export function providerCredentials(persona, env = process.env) {
  const prefix = personaPrefix(persona);
  const emailName = env[`${prefix}_PROVIDER_EMAIL`] ? `${prefix}_PROVIDER_EMAIL` : `${prefix}_EMAIL`;
  for (const name of [emailName, `${prefix}_PROVIDER_PASSWORD`]) {
    if (!env[name]) throw new Error(`${name} is required for provider sign-in of the ${persona} persona`);
  }
  return { email: env[emailName], password: env[`${prefix}_PROVIDER_PASSWORD`] };
}

/** The provider's form: TYPEROLL_E2E_PROVIDER_{EMAIL,PASSWORD,SUBMIT,CONSENT}_SELECTOR, or the defaults. */
export function providerForm(env = process.env) {
  const pick = (name, fallback) => env[`TYPEROLL_E2E_PROVIDER_${name}_SELECTOR`]?.trim() || fallback;
  return {
    email: pick('EMAIL', DEFAULT_PROVIDER_FORM.email),
    password: pick('PASSWORD', DEFAULT_PROVIDER_FORM.password),
    submit: pick('SUBMIT', DEFAULT_PROVIDER_FORM.submit),
    consent: pick('CONSENT', DEFAULT_PROVIDER_FORM.consent),
  };
}

/** Back on the portal past the sign-in flow: an application page, or the sign-in page with an error. */
export function signInFinished(url, portalOrigin) {
  if (url.origin !== portalOrigin || url.pathname.startsWith('/api/auth/')) return false;
  return url.pathname !== '/login' || url.searchParams.has('error');
}

const sameAddress = (a, b) => typeof a === 'string' && typeof b === 'string' && a.toLowerCase() === b.toLowerCase();

async function visible(locator) {
  return locator.isVisible().catch(() => false);
}

/**
 * One page of the provider: fill what it shows, then submit (or approve a configured consent screen). Answers
 * what it sent: `password`, `address` (a page without a password field) or `consent`.
 */
async function providerStep(page, form, credentials) {
  const shown = [form.email, form.password, form.consent].filter(Boolean).join(', ');
  await page.locator(shown).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS });
  const email = page.locator(form.email).first();
  const password = page.locator(form.password).first();
  const emailShown = await visible(email);
  const passwordShown = await visible(password);
  if (!emailShown && !passwordShown && form.consent) {
    await page.locator(form.consent).first().click({ timeout: STEP_TIMEOUT_MS });
    return 'consent';
  }
  // A provider that remembers the address shows it read-only.
  if (emailShown && await email.isEditable().catch(() => false)) await email.fill(credentials.email);
  if (passwordShown) await password.fill(credentials.password);
  await page.locator(form.submit).first().click({ timeout: STEP_TIMEOUT_MS });
  return passwordShown ? 'password' : 'address';
}

/**
 * Wait for what follows a provider page: the way back to the portal, or (after an address alone) the password
 * page. Answers whether the browser moved on.
 */
async function providerStepDone(page, form, sent, backOnPortal) {
  const back = page.waitForURL(backOnPortal, { timeout: STEP_TIMEOUT_MS });
  if (sent !== 'address') return back.then(() => true, () => false);
  const passwordPage = page.locator(form.password).first().waitFor({ state: 'visible', timeout: STEP_TIMEOUT_MS });
  return Promise.any([back, passwordPage]).then(() => true, () => false);
}

/** Thrown when the provider keeps showing its password field after the persona's password: never retried. */
class ProviderRefusedSignIn extends Error {}

/**
 * Sign `persona` in to the portal at `portalOrigin` through its OpenID Connect provider, in `page`'s browser
 * context: /login continues to the provider, the persona signs in there (a provider that still has a session
 * returns at once) and comes back to `next`. Clears the context's cookies first, so the portal and the provider
 * forget an earlier persona. Submits the password once: a provider that shows its password field again has
 * refused it. Checks that the session is the persona's own account. Returns its user id.
 */
export async function signInThroughProvider(page, { persona, portalOrigin, env = process.env, next = '/app' }) {
  const credentials = providerCredentials(persona, env);
  const form = providerForm(env);
  const finished = (url) => signInFinished(new URL(String(url)), portalOrigin);
  try {
    await page.context().clearCookies();
    await page.goto(`${portalOrigin}/login?next=${encodeURIComponent(next)}`, { waitUntil: 'domcontentloaded', timeout: STEP_TIMEOUT_MS });
    for (let step = 0; !finished(page.url()); step++) {
      if (step >= MAX_PROVIDER_STEPS) throw new Error('too many steps');
      if (new URL(page.url()).origin === portalOrigin) {
        // Still on the way out to the provider, or back through the callback.
        await page.waitForURL((url) => finished(url) || url.origin !== portalOrigin, { timeout: STEP_TIMEOUT_MS });
        continue;
      }
      const sent = await providerStep(page, form, credentials);
      // The provider's next page, or the way back to the portal.
      const moved = await providerStepDone(page, form, sent, (url) => finished(url) || url.origin === portalOrigin);
      if (!moved && sent === 'password' && await visible(page.locator(form.password).first())) throw new ProviderRefusedSignIn();
    }
  } catch (error) {
    // The failure's page snapshot (error-context.md) lists field values: never leave the password in it.
    await page.locator(form.password).first().fill('', { timeout: 2_000 }).catch(() => {});
    if (error instanceof ProviderRefusedSignIn) {
      throw new Error(`The provider did not accept the ${persona} persona's sign-in; check ${personaPrefix(persona)}_PROVIDER_PASSWORD and its address`);
    }
    throw new Error(`Provider sign-in did not complete for the ${persona} persona; check its provider credentials and TYPEROLL_E2E_PROVIDER_*_SELECTOR`);
  }
  const landed = new URL(page.url());
  if (landed.pathname === '/login') {
    const error = landed.searchParams.get('error') ?? '';
    throw new Error(`Provider sign-in was refused for the ${persona} persona (${/^[a-z0-9_]{1,64}$/i.test(error) ? error : 'unknown'})`);
  }
  const response = await page.request.get(`${portalOrigin}/api/auth/get-session`, { maxRedirects: 0, timeout: STEP_TIMEOUT_MS }).catch(() => null);
  const session = response?.status() === 200 ? await response.json().catch(() => null) : null;
  // The persona's Typeroll address; the provider's when the harness knows no other.
  const expected = env[`${personaPrefix(persona)}_EMAIL`] || credentials.email;
  if (!sameAddress(session?.user?.email, expected) || typeof session?.user?.id !== 'string') {
    throw new Error(`Provider sign-in did not sign the ${persona} persona in to its own account`);
  }
  return { user_id: session.user.id };
}
