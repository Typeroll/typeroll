# Typeroll app sign-in: what an identity provider implements

For the team that runs the OpenID Connect provider of an installation with
provider-only sign-in (`ACCESS_PROVIDER_MODE=enforce`). The app's own contract
is public: `packages/docs-site/src/content/docs/technical/app-sign-in.mdx`.
Nothing here names a particular provider; Core has no provider-specific code.
Every name a provider chooses is a setting of the installation.

## What already works

The Typeroll app signs in through Typeroll's authorization endpoint in the
system browser. Typeroll's sign-in page sends the person to the provider as
for any other portal sign-in, account creation included (`prompt=create` with
`OIDC_SIGNIN_SIGNUP=on`).

## Telling an app sign-in from a browser sign-in

Set `OIDC_SIGNIN_APP_PARAM` on the portal to one `name=value` pair, for
example `surface=app`. Typeroll then adds that parameter to the authorization
request it sends to the provider when the sign-in returns to the app's
approval page, and to no other sign-in. Unset, nothing is added.

- The name is lower-case letters, digits and underscores and is not a standard
  authorization parameter (`prompt`, `resource`, `state`, `scope` and so on);
  the value is letters, digits, dots, hyphens and underscores. Anything else
  stops the portal at startup.
- Typeroll alone sets it. A browser cannot send it, change it or ask for
  another value: every authorization parameter from a request is refused,
  except `prompt=create` with `OIDC_SIGNIN_SIGNUP=on`.
- It is a plain query parameter, not signed. It says that the browser sign-in
  was started to approve a device of the app, which anyone can start. Use it
  as a label in a session list, never as proof of anything.

## Back-channel logout and app devices

`POST /api/auth/backchannel-logout` (unchanged address and token rules, see
the self-hosting guide). Three cases:

| Logout token                                                       | Browser sessions                      | App devices                                           |
| ------------------------------------------------------------------ | ------------------------------------- | ----------------------------------------------------- |
| `sub`, no `sid`                                                    | every session of the person           | every device of the person                            |
| `sub`, `sid` and the app parameter as a claim (`"surface": "app"`) | the sessions of that provider session | the person's devices that were approved in that `sid` |
| `sid` without that claim                                           | the sessions of that provider session | none                                                  |

- The claim is the installation's `OIDC_SIGNIN_APP_PARAM`: a top-level claim
  of the logout token with that name and exactly that string value. It is read
  from the verified token only. Without the setting, a `sid` never ends a
  device.
- Typeroll records, on each device, the `sid` of the ID token of the browser
  sign-in that approved it. The device is found by that even when the browser
  session is already gone at Typeroll.
- `sub` is required for the second case: a token with `sid` and the claim but
  no `sub` ends that session's browser sessions and no device.
- A device approved in a browser session whose ID token had no `sid` is ended
  only by the first case.

So: an ordinary sign-out of one browser sends `sid`; ending the session the
provider labelled as the app's sends `sid` with the claim; sign out
everywhere, a password reset, a disabled account, an administrator ending all
sessions and a deleted account send `sub` alone.

## Access events

One address receives the provider's events:

```http
POST https://<portal host>/api/access-provider/access-events
Content-Type: application/x-www-form-urlencoded

event_token=<JWT>
```

Server to server: no cookie, no `Origin`. The JWT is signed with a key from
the provider's `jwks_uri`, with an algorithm from
`id_token_signing_alg_values_supported`.

| Part         | Value                                                         |
| ------------ | ------------------------------------------------------------- |
| header `typ` | `access-event+jwt`                                            |
| `iss`        | the issuer (`OIDC_SIGNIN_ISSUER`)                             |
| `aud`        | Typeroll's client id (`OIDC_SIGNIN_CLIENT_ID`)                |
| `iat`        | now; at most five minutes old (60 seconds of skew)            |
| `exp`        | required; not passed (two minutes after `iat` is expected)    |
| `jti`        | unique; a token acts once                                     |
| `events`     | exactly one member, named by one of the two event names below |

The event names are settings of the portal, each a URI. An event whose
setting is unset is refused; with both unset the address answers 404.

| Setting                                 | Event content                                   | What Typeroll does                                                                                                                                     |
| --------------------------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `ACCESS_PROVIDER_EVENT_ACCESS_CHANGED`  | `{ "organization_id", "account_id"?, "kind"? }` | Drops the access answers it kept. With `account_id` (the `sub`): that person's. Without: everyone's in that Organization. The next request asks again. |
| `ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED` | `{ "account_id" }` (the `sub` of the ID tokens) | Removes the account here: every device, personal token and AI connection stops, sessions and logins are deleted, then the user record.                 |

`kind` (`grant`, `membership`, `activation`, `subscription`) is accepted and
not used: every kind drops the same answers. `organization_id` is the
provider's own id; Typeroll finds its Organization through the access
provider, and drops every kept answer when it cannot.

A logout token is not accepted here, and an event token is not accepted as a
logout token or as the request token of `POST /api/access-provider/sites`
(which keeps `request_token` and `provider-request+jwt`).

Answers (`Cache-Control: no-store`, JSON):

| Status | Body                                        | Meaning                                                      |
| ------ | ------------------------------------------- | ------------------------------------------------------------ |
| 200    | `{ "accepted": true, "dropped": <number> }` | Access changed: handled.                                     |
| 200    | `{ "accepted": true, "deleted": true }`     | Account deleted: the account here is gone.                   |
| 200    | `{ "accepted": true, "deleted": false }`    | No account here has that subject (also a repeated report).   |
| 400    | `{ "error", "code": "invalid_request" }`    | Not a valid, unused event token with one configured event.   |
| 503    | `{ "code": "access_event_unavailable" }`    | Not completed. `Retry-After: 2`; the same token is accepted. |
| 404    |                                             | No provider-only sign-in, or no event name configured.       |

### Removing a deleted account

Before the user record goes, Typeroll calls the access provider's `forget`
for the person. For a deletion the provider itself reported, a failing
`forget` (the provider answers that the account is already gone) does not
stop the removal: it is logged and the account is removed here anyway.

### When an event is lost

Events are a shortcut, never the only protection.

- **Access changed.** Typeroll keeps an access answer for at most 30 seconds.
  Without the event, a change takes effect within that time. With it, the
  server that received it asks again at once; another server of the same
  installation may still use its own copy for up to 30 seconds.
- **Account deleted.** The provider's back-channel logout for the deleted
  account (`sub` without `sid`) ends every session and signs out every app
  device, and the access provider refuses the person from then on, so nobody
  acts for the account. What stays without the event is the unused account
  record in Typeroll (email address, name, login).

### What the access provider's `access` answers for a person it no longer knows

Typeroll acts on the answer when that person's access is next asked for;
nothing runs on a schedule.

| `access` error code | Meaning                                                                             | What Typeroll does                                                           |
| ------------------- | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `sign_in_required`  | The person's link has ended: never signed in, removed the link, or refused for good | Signs out the person's app devices. Deletes nothing; they may sign in again. |
| `account_deleted`   | The account no longer exists at the provider and its subject never returns          | Removes the account here, as for the account-deleted event.                  |
| anything else       | The provider could not answer                                                       | Refuses the request and changes nothing.                                     |

Answer `sign_in_required` from `access` only when the person's link has
ended, because Typeroll signs out their app devices on it. A condition the
provider can refresh or that will pass (an expired session it can renew, an
upstream that did not answer, a 403 that does not say the link is gone) is
not that: answer `provider_unavailable`, or keep answering from the
provider's own state. Typeroll then refuses the request and signs nobody out.

`account_deleted` is what makes up for a lost account-deleted event. A
provider (or the Worker that implements the access-provider contract for it)
that cannot tell a deleted account from an unlinked one must answer
`sign_in_required`; the account record then stays until the event is sent
again or an operator removes it.

## The page where a person deletes their account

Set `OIDC_SIGNIN_ACCOUNT_DELETION_URL` on the portal to the provider's HTTPS
page. Typeroll answers it as `mobile_app.account_deletion_url` in
`GET /api/version` and `GET /api/v1/account`, and links to it from
`/account/delete`. The app opens it in the browser.

## Settings on the portal, together

| Setting                                 | Example                             |
| --------------------------------------- | ----------------------------------- |
| `OIDC_SIGNIN_APP_PARAM`                 | `surface=app`                       |
| `OIDC_SIGNIN_ACCOUNT_DELETION_URL`      | `https://id.example.com/account`    |
| `ACCESS_PROVIDER_EVENT_ACCESS_CHANGED`  | `urn:example:event:access-changed`  |
| `ACCESS_PROVIDER_EVENT_ACCOUNT_DELETED` | `urn:example:event:account-deleted` |
