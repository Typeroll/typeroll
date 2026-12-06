# Extension threat model

## Protected assets

- portal sessions and organization boundaries;
- site content, submissions, media and deployment authority;
- installation credentials and secret configuration;
- recipient URL tokens and provider customer data;
- static site availability and build integrity.

## Trust boundaries

The portal control plane, generated static site, token issuer, provider
frontend code, provider admin frame and provider backend are separate trust
zones. An Extension developer is not implicitly trusted with a portal session
or undeclared Typeroll data. A self-hosted issuer is not implicitly trusted by
an external provider.

## Controls

- Manifest URLs require public HTTPS destinations. The browser runtime allows
  only declared relative API routes, omits credentials and rejects redirects.
  This is defense in depth; the provider remains the security authority.
- Bundles are size-limited, SHA-256 verified at release and again when
  vendored. Published manifests and assets are immutable by version.
- Public build snapshots contain public configuration only. Secret properties
  cannot be public or have defaults and are encrypted at rest.
- Scopes are granted explicitly and intersected with the current human
  permission. Installation credentials are site-bound, hash-stored, rate
  limited and independently rotatable. Automatic release selection never
  expands the installation's approved scope set.
- Launch codes are random, expire after 60 seconds and are consumed with an
  atomic compare-and-update. Delegated JWTs bind issuer, audience, developer
  organization, user, organization, site, installation, scopes, `jti`, issue
  time and expiry.
- Public Extension tokens are short-lived ES256 JWTs bound to issuer,
  audience, developer organization, organization, site, installation and
  requesting site origin. They prove installation identity but are not user
  authorization.
- Extension ids are reserved host-wide at `extension_ids/{extension_id}`. The
  reservation is created atomically (create-if-missing) when an Extension is
  registered, and a registration of an id held by another developer
  organization, or published in the catalog by one, is refused with 409. An
  existing registration without a reservation claims it on its next create,
  update or publish. When another organization already holds it, the
  existing registration and its installations keep working; only new
  registrations of that id are refused.
- Every token issued for an installation (delegated admin and portal admin
  tokens, public Extension and preview tokens, documentation, build
  derivation and installation assertions, and issuer pairing assertions)
  carries `developer_org_id`, the developer organization of the installed
  Extension. Signing refuses a token without it.
- Customer URL context is declaration-only, length/pattern checked and held in
  per-mount closures. `consume` removes it from browser history after all
  components capture their values. It is not an authentication guarantee;
  providers must make tokens random, expiring, revocable and action-scoped.
- Editor customer content runs with an opaque origin. Third-party live-preview
  code runs in a nested opaque frame and cannot be the source Window accepted
  by the editor bridge.
- Admin frames use an exact launch origin, no referrer, CSP and sandbox.
- Lifecycle events contain operational identifiers only and use timestamped
  HMAC signatures plus stable idempotency keys.

## Provider responsibilities

Providers configure CORS for installed customer origins, validate every JWT
claim (including `developer_org_id` against their own developer organization
id, not only `iss` and `aud`), maintain a strict trusted issuer set, isolate tenants/installations,
protect customer tokens from replay and enumeration, authorize each business
action, retain/delete personal data as declared, and operate their own
availability, mail and incident response. Typeroll never proxies the request.

## Residual risks

- A provider can mishandle data it is explicitly granted. Review, disclosure
  and contractual controls complement technical isolation.
- Revoking a version cannot erase already downloaded static assets. Typeroll
  excludes it from new tokens, admin launch, and builds, then uses another
  compatible release if one exists. A new deploy removes the revoked bytes.
  Providers must also honor lifecycle revocation promptly.
- Extension id audience collision. `aud` is the bare Extension id, and
  Extensions are stored per developer organization. Before reservations, a
  second developer organization could register an id another organization
  already used (for example `com.victim.app`), install it, and obtain tokens
  from the same issuer with the victim's audience. A provider that checks
  only `iss` and `aud` accepts them. Reservations stop new collisions, but
  ids registered by several organizations before reservations remain valid,
  and a new registration can still take an id whose only prior registrations
  have neither a reservation nor a public catalog entry. Operators close that
  window by running `scripts/audit-extension-ids.mjs --project <id>` (dry run by
  default; `--apply --confirm-project <id>` reserves ids with a single owner) and resolve
  contested ids it reports manually. Providers close it independently by
  requiring `developer_org_id`. Changing `aud` would break every deployed
  provider, so the audience stays the bare id for now; a later protocol
  version is planned to use `typeroll:ext:{developer_org_id}:{extension_id}`
  after an announced deprecation window in which both forms are accepted.
- Rate limits are fixed-window counters in the document store, shared by all
  portal isolates. They are abuse controls, not a provider's own capacity
  protection.
- A recipient URL may leak through the recipient's browser, extensions or
  screenshots before Typeroll consumes it. Tokens must not be permanent bearer
  credentials for high-risk actions.
