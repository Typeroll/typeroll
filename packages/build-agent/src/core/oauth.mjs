import { readFileSync } from 'node:fs';
import http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { createPkce, createState } from './pkce.mjs';

export const DEFAULT_PORTAL = 'https://app.typeroll.com';
export const BUILD_AGENT_SCOPE = 'build_agent';
export const CLIENT_NAME = 'Typeroll Build Agent';

export class OAuthError extends Error {
  constructor(code, message = code) { super(message); this.code = code; }
}

const loopbackHost = hostname => hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]';

/**
 * The portal origin a person typed. HTTPS only, except a portal on this
 * computer (development), and never with credentials, a path or a query.
 */
export function portalOrigin(input = DEFAULT_PORTAL) {
  let url;
  try { url = new URL(String(input).trim() || DEFAULT_PORTAL); } catch { throw new OAuthError('invalid_portal_url', 'Enter the address of your Typeroll portal, such as https://app.typeroll.com.'); }
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHost(url.hostname))) || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''))
    throw new OAuthError('invalid_portal_url', 'The portal address must be an https:// origin without a path.');
  return url.origin;
}

/**
 * An endpoint the metadata names: on the portal's own origin, so a changed or
 * spoofed metadata document cannot send the code, the verifier or the token
 * anywhere else.
 */
function endpoint(value, name, origin) {
  let url;
  try { url = new URL(value); } catch { throw new OAuthError('invalid_authorization_server', `The portal did not name a valid ${name}.`); }
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && loopbackHost(url.hostname))) || url.username || url.password || url.hash)
    throw new OAuthError('invalid_authorization_server', `The portal's ${name} must use HTTPS.`);
  if (url.origin !== origin) throw new OAuthError('invalid_authorization_server', `The portal's ${name} is on another site (${url.origin}).`);
  return url.href;
}

/** RFC 8414 metadata of the portal's authorization server: its issuer is the portal origin and every endpoint is on it. */
export async function discoverAuthorizationServer(portal, fetchImpl = fetch) {
  const origin = portalOrigin(portal);
  const response = await fetchImpl(`${origin}/.well-known/oauth-authorization-server`, { headers: { Accept: 'application/json' }, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!response.ok) throw new OAuthError('authorization_server_unavailable', `The portal did not describe its sign-in (HTTP ${response.status}).`);
  const metadata = await response.json();
  // RFC 8414 section 3.3: the issuer must be the URL the metadata was requested for.
  let issuer = null;
  try { issuer = new URL(metadata?.issuer); } catch { /* Checked below. */ }
  if (!issuer || issuer.origin !== origin || (issuer.pathname !== '/' && issuer.pathname !== '') || issuer.search || issuer.hash)
    throw new OAuthError('invalid_authorization_server', `The portal's sign-in does not belong to ${origin}.`);
  if (!metadata?.registration_endpoint) throw new OAuthError('registration_unsupported', 'The portal does not allow apps to register for sign-in.');
  if (Array.isArray(metadata.code_challenge_methods_supported) && !metadata.code_challenge_methods_supported.includes('S256'))
    throw new OAuthError('pkce_unsupported', 'The portal does not support PKCE (S256).');
  return {
    issuer: origin,
    authorization_endpoint: endpoint(metadata.authorization_endpoint, 'authorization endpoint', origin),
    token_endpoint: endpoint(metadata.token_endpoint, 'token endpoint', origin),
    registration_endpoint: endpoint(metadata.registration_endpoint, 'registration endpoint', origin),
  };
}

/** RFC 7591 registration of this app as a public client with its exact loopback callback. */
export async function registerClient(metadata, redirectUri, fetchImpl = fetch) {
  const response = await fetchImpl(metadata.registration_endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_name: CLIENT_NAME, redirect_uris: [redirectUri], grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'none', scope: BUILD_AGENT_SCOPE }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.client_id !== 'string' || !body.client_id) throw new OAuthError('client_registration_failed', body.error_description ?? `The portal refused to register this app (HTTP ${response.status}).`);
  return body.client_id;
}

export function authorizationUrl(metadata, { clientId, redirectUri, challenge, state, scope = BUILD_AGENT_SCOPE }) {
  const url = new URL(metadata.authorization_endpoint);
  for (const [key, value] of Object.entries({ response_type: 'code', client_id: clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', state, scope }))
    url.searchParams.set(key, value);
  return url.href;
}

export async function exchangeCode(metadata, { code, clientId, redirectUri, verifier }, fetchImpl = fetch) {
  const response = await fetchImpl(metadata.token_endpoint, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, client_id: clientId, code_verifier: verifier }).toString(),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.access_token !== 'string') throw new OAuthError('token_exchange_failed', body.error_description ?? `Sign-in could not be completed (HTTP ${response.status}).`);
  // A build_agent token also names the approved target, which decides what this computer registers as.
  return { access_token: body.access_token, token_type: body.token_type ?? 'Bearer', scope: body.scope, expires_in: body.expires_in,
    ...(typeof body.org_id === 'string' ? { org_id: body.org_id } : {}), ...(typeof body.site_id === 'string' && body.site_id ? { site_id: body.site_id } : {}) };
}

const sameSecret = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const logo = () => { try { return readFileSync(new URL('./typeroll-main.svg', import.meta.url), 'utf8').replace('<svg ', '<svg class="logo" '); } catch { return ''; } };
/** What the browser shows when it returns from the portal, in the portal's look. Fixed texts only. */
const page = (title, text) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title><style>
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #fafaf9; color: #1c1917; font: 15px/1.5 Geist, system-ui, sans-serif }
main { box-sizing: border-box; width: min(26rem, 90vw); padding: 2rem; background: #fff; border: 1px solid #e7e5e4; border-radius: .75rem; box-shadow: 0 1px 2px rgba(0, 0, 0, .04) }
.logo { height: 26px; width: auto; color: #16161a } h1 { font: italic 500 1.75rem/1.2 Fraunces, ui-serif, Georgia, serif; margin: 1.5rem 0 .5rem } p { margin: 0; color: #78716c }
</style><main>${logo()}<h1>${title}</h1><p>${text}</p></main></html>`;

/**
 * A one-shot loopback listener on 127.0.0.1 and a random port (RFC 8252).
 * Only GET /callback with the expected state completes it; anything else is
 * ignored, so a page in the browser cannot finish sign-in with its own code.
 */
export async function startLoopback({ host = '127.0.0.1', port = 0 } = {}) {
  let settle;
  const result = new Promise((resolve, reject) => { settle = { resolve, reject }; });
  result.catch(() => {});
  let expected, timer;
  const server = http.createServer((request, response) => {
    let url;
    try { url = new URL(request.url ?? '/', `http://${host}`); } catch { response.writeHead(400).end(); return; }
    if (request.method !== 'GET' || url.pathname !== '/callback') { response.writeHead(404).end(); return; }
    const state = url.searchParams.get('state');
    if (!expected || !sameSecret(state, expected)) { response.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Sign-in not recognized', 'Return to the Typeroll Build Agent and start sign-in again.')); return; }
    const error = url.searchParams.get('error'), code = url.searchParams.get('code');
    if (error || !code) {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Sign-in cancelled', 'You can close this window and return to the Typeroll Build Agent.'));
      settle.reject(new OAuthError(error === 'access_denied' ? 'access_denied' : 'authorization_failed', url.searchParams.get('error_description') ?? 'Sign-in was not approved.'));
    } else {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page('Signed in', 'The Typeroll Build Agent is registering this computer. You can close this window.'));
      settle.resolve(code);
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, resolve); });
  const address = server.address();
  return {
    redirectUri: `http://${host}:${address.port}/callback`,
    /** Resolve with the authorization code for `state`, or reject on error, cancel or timeout. */
    waitForCode(state, { timeoutMs = 5 * 60_000, signal } = {}) {
      expected = state;
      timer = setTimeout(() => settle.reject(new OAuthError('sign_in_timeout', 'Sign-in took too long. Start again.')), timeoutMs);
      signal?.addEventListener('abort', () => settle.reject(new OAuthError('sign_in_cancelled', 'Sign-in was cancelled.')), { once: true });
      const code = result.finally(() => clearTimeout(timer));
      code.catch(() => {}); // Observed by the caller; never an unhandled rejection while the browser is open.
      return code;
    },
    // A pasted address leaves the callback unanswered; its timer must not keep the process running.
    close: () => new Promise(resolve => { clearTimeout(timer); server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}

/**
 * The authorization code in the callback address a person copied from a
 * browser on another computer (a server without one). Only this sign-in's own
 * callback with its own state is accepted; the code is useless without the
 * PKCE verifier, which never leaves this process.
 */
export function codeFromCallback(text, { redirectUri, state }) {
  let url;
  try { url = new URL(String(text ?? '').trim()); } catch { throw new OAuthError('invalid_callback', 'That is not an address. Copy the whole address from the browser, starting with http://127.0.0.1.'); }
  const expected = new URL(redirectUri);
  if (url.origin !== expected.origin || url.pathname !== expected.pathname) throw new OAuthError('invalid_callback', `The address must start with ${redirectUri}.`);
  const given = Buffer.from(url.searchParams.get('state') ?? ''), wanted = Buffer.from(state);
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw new OAuthError('invalid_callback', 'That address belongs to another sign-in. Open the address shown above.');
  const error = url.searchParams.get('error'), code = url.searchParams.get('code');
  if (error || !code) throw new OAuthError(error === 'access_denied' ? 'access_denied' : 'authorization_failed', url.searchParams.get('error_description') ?? 'Sign-in was not approved.');
  return code;
}

/** Ask until the pasted address is this sign-in's callback; a refusal ends it. */
async function pastedCode(readCallback, check) {
  for (let message = null; ;) {
    const text = await readCallback(message);
    if (text === null || text === undefined) return new Promise(() => {}); // No input: the loopback callback or the timeout decides.
    try { return codeFromCallback(text, check); }
    catch (error) { if (error.code !== 'invalid_callback') throw error; message = error.message; }
  }
}

/**
 * OAuth 2.0 Authorization Code with PKCE against the portal, in the system
 * browser. With `readCallback` the browser may be on another computer: the
 * person pastes the address it ended on, or the loopback callback arrives
 * (through SSH port forwarding), whichever comes first. Returns the access token used once to register this agent.
 * @param {{ portal?: string, openBrowser: (url: string) => unknown, fetchImpl?: typeof fetch, timeoutMs?: number, signal?: AbortSignal, onUrl?: (url: string, redirectUri: string) => void, readCallback?: (problem: string | null) => Promise<string | null> }} options
 */
export async function signIn({ portal = DEFAULT_PORTAL, openBrowser, fetchImpl = fetch, timeoutMs, signal, onUrl, readCallback }) {
  timeoutMs ??= readCallback ? 15 * 60_000 : undefined;
  const origin = portalOrigin(portal);
  const metadata = await discoverAuthorizationServer(origin, fetchImpl);
  const loopback = await startLoopback();
  try {
    const clientId = await registerClient(metadata, loopback.redirectUri, fetchImpl);
    const pkce = createPkce(), state = createState();
    const url = authorizationUrl(metadata, { clientId, redirectUri: loopback.redirectUri, challenge: pkce.challenge, state });
    const code = loopback.waitForCode(state, { timeoutMs, signal });
    onUrl?.(url, loopback.redirectUri);
    if (!readCallback) await openBrowser(url);
    const approved = readCallback ? await Promise.race([code, pastedCode(readCallback, { redirectUri: loopback.redirectUri, state })]) : await code;
    const token = await exchangeCode(metadata, { code: approved, clientId, redirectUri: loopback.redirectUri, verifier: pkce.verifier }, fetchImpl);
    return { portal: origin, ...token };
  } finally { await loopback.close(); }
}
