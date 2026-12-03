import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { createPkce, createState, pkceChallenge } from '../src/core/pkce.mjs';
import { authorizationUrl, portalOrigin, signIn, startLoopback, OAuthError } from '../src/core/oauth.mjs';

const get = url => new Promise((resolve, reject) => http.get(url, response => { let body = ''; response.on('data', c => { body += c; }); response.on('end', () => resolve({ status: response.statusCode, body })); }).on('error', reject));

test('PKCE uses S256 and matches the RFC 7636 example', () => {
  assert.equal(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  const pkce = createPkce();
  assert.equal(pkce.method, 'S256');
  assert.match(pkce.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(pkce.challenge, pkceChallenge(pkce.verifier));
  assert.notEqual(createPkce().verifier, pkce.verifier);
  assert.match(createState(), /^[A-Za-z0-9_-]{22}$/);
});

test('portal addresses are https origins, or http only on this computer', () => {
  assert.equal(portalOrigin(), 'https://app.typeroll.com');
  assert.equal(portalOrigin(' https://portal.example.com/ '), 'https://portal.example.com');
  assert.equal(portalOrigin('http://localhost:4321'), 'http://localhost:4321');
  for (const bad of ['http://portal.example.com', 'https://user:pw@portal.example.com', 'https://portal.example.com/app', 'https://portal.example.com/?x=1', 'not a url'])
    assert.throws(() => portalOrigin(bad), OAuthError, bad);
});

test('the authorization request carries PKCE, state, the exact loopback callback and scope build_agent', () => {
  const url = new URL(authorizationUrl({ authorization_endpoint: 'https://portal.example.com/api/mcp/oauth/authorize' },
    { clientId: 'client', redirectUri: 'http://127.0.0.1:5555/callback', challenge: 'challenge', state: 'state' }));
  assert.deepEqual(Object.fromEntries(url.searchParams), { response_type: 'code', client_id: 'client', redirect_uri: 'http://127.0.0.1:5555/callback',
    code_challenge: 'challenge', code_challenge_method: 'S256', state: 'state', scope: 'build_agent' });
});

test('the loopback listener binds 127.0.0.1 on a random port and accepts only its own state', async () => {
  const loopback = await startLoopback();
  try {
    assert.match(loopback.redirectUri, /^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    const code = loopback.waitForCode('expected-state', { timeoutMs: 5000 });
    assert.equal((await get(loopback.redirectUri.replace('/callback', '/other'))).status, 404);
    assert.equal((await get(`${loopback.redirectUri}?code=evil&state=wrong`)).status, 400);
    const malformed = await new Promise((resolve, reject) => http.get({ host: '127.0.0.1', port: new URL(loopback.redirectUri).port, path: '//[' }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject));
    assert.equal(malformed, 400, 'a malformed target is refused; the listener keeps running');
    const ok = await get(`${loopback.redirectUri}?code=the-code&state=expected-state`);
    assert.equal(ok.status, 200);
    assert.equal(await code, 'the-code');
  } finally { await loopback.close(); }
});

test('a denied consent rejects sign-in', async () => {
  const loopback = await startLoopback();
  try {
    const code = loopback.waitForCode('s', { timeoutMs: 5000 });
    await get(`${loopback.redirectUri}?error=access_denied&state=s`);
    await assert.rejects(code, error => error.code === 'access_denied');
  } finally { await loopback.close(); }
});

test('sign-in times out instead of waiting forever', async () => {
  const loopback = await startLoopback();
  try { await assert.rejects(loopback.waitForCode('s', { timeoutMs: 20 }), error => error.code === 'sign_in_timeout'); }
  finally { await loopback.close(); }
});

test('signIn discovers, registers the exact callback, opens the browser and exchanges the code with the verifier', async () => {
  const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  let registeredRedirect, issuedChallenge;
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url) === 'https://portal.example.com/.well-known/oauth-authorization-server')
      return json({ issuer: 'https://portal.example.com', authorization_endpoint: 'https://portal.example.com/api/mcp/oauth/authorize', token_endpoint: 'https://portal.example.com/api/mcp/oauth/token', registration_endpoint: 'https://portal.example.com/api/mcp/oauth/register', code_challenge_methods_supported: ['S256'] });
    if (String(url).endsWith('/register')) {
      const body = JSON.parse(init.body);
      registeredRedirect = body.redirect_uris[0];
      assert.equal(body.token_endpoint_auth_method, 'none');
      assert.equal(body.scope, 'build_agent');
      return json({ client_id: 'signed-client' }, 201);
    }
    if (String(url).endsWith('/token')) {
      const body = new URLSearchParams(init.body);
      assert.equal(body.get('grant_type'), 'authorization_code');
      assert.equal(body.get('code'), 'granted');
      assert.equal(body.get('client_id'), 'signed-client');
      assert.equal(body.get('redirect_uri'), registeredRedirect);
      assert.equal(pkceChallenge(body.get('code_verifier')), issuedChallenge);
      return json({ access_token: 'access', token_type: 'Bearer', scope: 'build_agent', expires_in: 600 });
    }
    return json({}, 404);
  };
  const result = await signIn({ portal: 'https://portal.example.com', fetchImpl, timeoutMs: 5000, openBrowser: async url => {
    const authorize = new URL(url);
    assert.equal(authorize.searchParams.get('redirect_uri'), registeredRedirect);
    issuedChallenge = authorize.searchParams.get('code_challenge');
    // The portal redirects the browser to the loopback callback after consent.
    await get(`${registeredRedirect}?code=granted&state=${encodeURIComponent(authorize.searchParams.get('state'))}`);
  } });
  assert.deepEqual(result, { portal: 'https://portal.example.com', access_token: 'access', token_type: 'Bearer', scope: 'build_agent', expires_in: 600 });
  assert.equal(calls.length, 3);
  // The listener is closed afterwards.
  await assert.rejects(get(registeredRedirect));
});

test('a portal without PKCE S256 or registration is refused', async () => {
  const fetchImpl = async () => new Response(JSON.stringify({ issuer: 'https://p.example', authorization_endpoint: 'https://p.example/a', token_endpoint: 'https://p.example/t', registration_endpoint: 'https://p.example/r', code_challenge_methods_supported: ['plain'] }));
  await assert.rejects(signIn({ portal: 'https://p.example', fetchImpl, openBrowser: () => {} }), error => error.code === 'pkce_unsupported');
});

test('the authorization server must be the portal itself: its issuer and every endpoint on the portal origin', async () => {
  const { discoverAuthorizationServer } = await import('../src/core/oauth.mjs');
  const metadata = { issuer: 'https://portal.example.com', authorization_endpoint: 'https://portal.example.com/a', token_endpoint: 'https://portal.example.com/t', registration_endpoint: 'https://portal.example.com/r', code_challenge_methods_supported: ['S256'] };
  const serve = body => async () => new Response(JSON.stringify(body));
  assert.equal((await discoverAuthorizationServer('https://portal.example.com', serve(metadata))).token_endpoint, 'https://portal.example.com/t');
  for (const [field, value] of [['issuer', 'https://evil.example'], ['issuer', undefined], ['issuer', 'https://portal.example.com/tenant'], ['token_endpoint', 'https://evil.example/t'],
    ['authorization_endpoint', 'https://portal.example.com.evil.example/a'], ['registration_endpoint', 'https://portal.example.com:8443/r']])
    await assert.rejects(discoverAuthorizationServer('https://portal.example.com', serve({ ...metadata, [field]: value })), error => error.code === 'invalid_authorization_server', `${field}=${value}`);
});
