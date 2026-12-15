// An offline OpenID Connect provider for sign-in tests: discovery, JWKS and
// token endpoints answered from memory, ID tokens signed with an Ed25519 key
// (EdDSA). Install `provider.fetch` with vi.stubGlobal('fetch', …).
import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import { vi } from 'vitest';

export const OIDC_ISSUER = 'https://id.example.test/api/auth';
export const OIDC_CLIENT = { clientId: 'synthetic-oidc-client', clientSecret: 'synthetic-oidc-secret' };

export interface OidcPerson {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
}

const base64url = (value: string | Buffer) => Buffer.from(value).toString('base64url');

export function fakeOidcProvider(options: { issuer?: string; clientId?: string } = {}) {
  const issuer = options.issuer ?? OIDC_ISSUER;
  const clientId = options.clientId ?? OIDC_CLIENT.clientId;
  const keys = generateKeyPairSync('ed25519');
  const jwk = { ...keys.publicKey.export({ format: 'jwk' }), kid: 'test-ed25519', alg: 'EdDSA', use: 'sig' };
  const state = {
    person: null as OidcPerson | null,
    /** The nonce of the latest authorization request; the token echoes it. */
    nonce: undefined as string | undefined,
    /** Overrides the key that signs ID tokens (a forged token). */
    signingKey: keys.privateKey as KeyObject,
    /** Discovery answers this status; 0 never answers. */
    discoveryStatus: 200,
    /** Fields that replace the discovery document's own (a wrong issuer, an http endpoint). */
    discoveryOverrides: {} as Record<string, unknown>,
    tokenRequests: [] as Array<{ authorization: string | null; body: URLSearchParams }>,
    /** Fields added to the token response (a refresh token, another scope). */
    tokenOverrides: {} as Record<string, unknown>,
    discoveryRequests: 0,
    /** Claims added to ID tokens (a provider session id, `sid`). */
    idTokenClaims: {} as Record<string, unknown>,
    /** Every ID token the token endpoint has issued, oldest first. */
    issuedIdTokens: [] as string[],
  };

  function signed(claims: Record<string, unknown>, { key = state.signingKey, typ = 'JWT' }: { key?: KeyObject; typ?: string } = {}): string {
    const header = base64url(JSON.stringify({ alg: 'EdDSA', typ, kid: jwk.kid }));
    const payload = base64url(JSON.stringify(claims));
    const signature = sign(null, Buffer.from(`${header}.${payload}`), key);
    return `${header}.${payload}.${base64url(signature)}`;
  }

  function idToken(person: OidcPerson): string {
    const now = Math.floor(Date.now() / 1000);
    const token = signed({ iss: issuer, aud: clientId, iat: now, exp: now + 300, nonce: state.nonce, ...state.idTokenClaims, ...person });
    state.issuedIdTokens.push(token);
    return token;
  }

  /**
   * A Back-Channel Logout token: iss, aud, iat, jti and the logout event, with `claims` added or replaced
   * (a claim set to undefined is left out).
   */
  function logoutToken(claims: Record<string, unknown> = {}, options: { key?: KeyObject; typ?: string } = {}): string {
    const all: Record<string, unknown> = {
      iss: issuer, aud: clientId, iat: Math.floor(Date.now() / 1000), jti: randomUUID(),
      events: { 'http://schemas.openid.net/event/backchannel-logout': {} }, ...claims,
    };
    for (const [name, value] of Object.entries(all)) if (value === undefined) delete all[name];
    return signed(all, { typ: 'logout+jwt', ...options });
  }

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = request.url;
    if (url === `${issuer}/.well-known/openid-configuration`) {
      state.discoveryRequests++;
      if (state.discoveryStatus === 0) return new Promise<Response>(() => {});
      if (state.discoveryStatus !== 200) return json({ error: 'unavailable' }, state.discoveryStatus);
      return json({
        issuer,
        authorization_endpoint: `${issuer}/oauth2/authorize`,
        token_endpoint: `${issuer}/oauth2/token`,
        userinfo_endpoint: `${issuer}/oauth2/userinfo`,
        jwks_uri: `${issuer}/jwks`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['EdDSA'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_basic'],
        scopes_supported: ['openid', 'profile', 'email'],
        ...state.discoveryOverrides,
      });
    }
    if (url === `${issuer}/jwks`) return json({ keys: [jwk] });
    if (url === `${issuer}/oauth2/token`) {
      state.tokenRequests.push({ authorization: request.headers.get('authorization'), body: new URLSearchParams(await request.text()) });
      if (!state.person) return json({ error: 'invalid_grant' }, 400);
      return json({ access_token: 'synthetic-access-token', token_type: 'Bearer', expires_in: 300, id_token: idToken(state.person), scope: 'openid profile email', ...state.tokenOverrides });
    }
    throw new Error(`unexpected fetch ${url}`);
  });

  return {
    fetch,
    state,
    issuer,
    logoutToken,
    /** A key the provider does not publish. */
    otherKey: () => generateKeyPairSync('ed25519').privateKey,
    /** Remember the nonce of an authorization URL the portal sent the browser to. */
    authorize(authorizationUrl: string): URL {
      const url = new URL(authorizationUrl);
      state.nonce = url.searchParams.get('nonce') ?? undefined;
      return url;
    },
  };
}

export type FakeOidcProvider = ReturnType<typeof fakeOidcProvider>;
