# Typeroll app sign-in: what an identity provider implements

For the team that runs the OpenID Connect provider of an installation with
provider-only sign-in (`ACCESS_PROVIDER_MODE=enforce`). The app's own contract
is public: `packages/docs-site/src/content/docs/technical/app-sign-in.mdx`.
Nothing here names a particular provider; Core has no provider-specific code.

## What already works

The Typeroll app signs in through Typeroll's authorization endpoint in the
system browser. Typeroll's sign-in page sends the person to the provider as
for any other portal sign-in, account creation included (`prompt=create` with
`OIDC_SIGNIN_SIGNUP=on`). The provider sees an ordinary portal sign-in.

## Back-channel logout also signs out devices

`POST /api/auth/backchannel-logout` (unchanged address and token rules, see
the self-hosting guide). From Core 0.3.179:

- `sub` alone: every session and every app device of the person ends.
- `sid` (with or without `sub`): the sessions of that provider session end,
  and the app devices that were signed in from a browser session of that
  provider session. Typeroll records the ID token's `sid` on the device when
  the person approves it. When no session recorded the `sid`, the devices
  that recorded no `sid` end too, as the sessions do.

So a provider that wants "sign out everywhere" to reach the app sends `sub`
without `sid`; a provider that sends `sid` on an ordinary browser sign-out
signs out only the devices approved in that browser session.

## Report a deleted account

```http
POST https://<portal host>/api/access-provider/account-events
Content-Type: application/x-www-form-urlencoded

request_token=<JWT>
```

Server to server: no cookie, no `Origin`. The JWT is signed with a key from
the provider's `jwks_uri`, with an algorithm from
`id_token_signing_alg_values_supported`, exactly as the request token of
`POST /api/access-provider/sites`:

| Part         | Value                                                              |
| ------------ | ------------------------------------------------------------------ |
| header `typ` | `provider-request+jwt`                                             |
| `iss`        | the issuer (`OIDC_SIGNIN_ISSUER`)                                  |
| `aud`        | Typeroll's client id (`OIDC_SIGNIN_CLIENT_ID`)                     |
| `iat`        | now; at most five minutes old (60 seconds of skew)                 |
| `exp`        | optional; not passed                                               |
| `jti`        | unique; a token acts once                                          |
| `events`     | `{ "urn:typeroll:event:account-deleted": { "sub": "<subject>" } }` |

`sub` inside the event is the `sub` of the person's ID tokens. A logout token
is not accepted here, and this token is not accepted as a logout token.

Answers (`Cache-Control: no-store`, JSON):

| Status | Body                                      | Meaning                                                    |
| ------ | ----------------------------------------- | ---------------------------------------------------------- |
| 200    | `{ "deleted": true }`                     | The account and everything that acts for it are gone.      |
| 200    | `{ "deleted": false }`                    | No account here has that subject (also a repeated report). |
| 400    | `{ "error", "code": "invalid_request" }`  | Not a valid, unused request token for this event.          |
| 503    | `{ "code": "account_event_unavailable" }` | Not completed. Send it again (the same token is accepted). |
| 404    |                                           | The installation has no provider-only sign-in.             |

What Typeroll does: stops every delegated credential of the person (devices,
personal tokens, AI connections), removes the membership records it still
stores, deletes sessions, logins and the user record. Before the user record
goes, Typeroll calls the access provider's `forget` for the person; it must
answer success for a person the provider has already deleted, otherwise the
event answers 503 and the account stays here without access.

Send the event after the account is deleted at the provider, and retry on 503
or a network error.

## The page where a person deletes their account

Set `OIDC_SIGNIN_ACCOUNT_DELETION_URL` on the portal to the provider's HTTPS
page. Typeroll answers it as `mobile_app.account_deletion_url` in
`GET /api/version` and `GET /api/v1/account`, and links to it from
`/account/delete`. The app opens it in the browser.

## Not built: naming the app in the provider's session list

Typeroll's authorization request to the provider is a plain URL (code, PKCE,
nonce, the static `resource`), not a signed request object, and per-request
parameters other than `prompt=create` are refused
(`refuseAuthorizationParams` in
`packages/portal/src/lib/identity/portal-auth.ts`). A label such as "signed in
from the app" would be added there, as a configured parameter name that the
sign-in page sets when it was opened by the app's authorization request
(`packages/portal/src/pages/login.astro`, `next=/mcp/consent…` with the
built-in client). It waits for the provider to confirm the parameter's name
and that an unsigned value is acceptable.
