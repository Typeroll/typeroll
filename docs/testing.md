# Testing

This document covers the local and automated test setup. Repository-wide
contributor rules are in [`AGENTS.md`](../AGENTS.md).

## Stack

| Tool       | Where             | What it does                                       |
| ---------- | ----------------- | -------------------------------------------------- |
| Vitest 4   | `portal`, `shared`| Unit + integration. Native ESM, jest-compatible API. |
| Playwright | `portal`          | E2E in Chromium, Firefox and WebKit against the built Worker in `wrangler dev --local`. |
| GitHub Actions | `.github/workflows/test.yml` | Runs on every pull request and push to `main`: unit, source and browser checks, or the documentation-only lane (`docs/releasing.md`). |

## Running tests

```bash
# From repo root — all packages
npm test                         # unit + integration
npm run test:e2e                 # Playwright (builds the Worker and runs it on :4322)

# Watch mode while iterating in one package
npm run test:watch -w @typeroll/portal
npm run test:coverage -w @typeroll/portal     # v8 coverage report
```

Tests are isolated per file. The portal's `vitest.setup.ts` resets env vars and removes any tmp dirs the test created in `afterEach`. You don't need to clean up manually.

### Assistant evaluation (manual, costs money)

`npm run test:assistant-eval -w @typeroll/portal` holds real conversations with the built-in assistant in the local Worker and measures them. It is the only suite that calls a model provider, so it never runs in CI and needs a key: `ANTHROPIC_API_KEY=… npm run test:assistant-eval -w @typeroll/portal`. Without the key every case is skipped.

- `tests/assistant-eval/assistant-eval.spec.ts`: one message per case against the page-building rules. It counts built-in blocks against raw HTML blocks, inline styling, refused tool calls and rebuilding where an edit was asked for, and fails when a rule is broken. Results: `test-results/assistant-eval.json`. A run costs a few cents.
- `tests/assistant-eval/site-build.spec.ts`: a small website built through the chat in the browser, with attached pictures, once per model family in `ASSISTANT_EVAL_FAMILIES` (default `claude-sonnet`; `ASSISTANT_EVAL_REVIEW_FAMILY` sets the second check). It writes `test-results/site-build/<family>/report.json` with the cost and time of every message and what the pages are built from, and photographs the chat and every page's preview. Run one file with `-- site-build`.
- `tests/assistant-eval/media.spec.ts`: pictures in the chat. Two pictures from `ASSISTANT_EVAL_PICTURES` (a folder with `arena-small.jpg` and `arena-large.png`) are attached, the assistant is asked what pictures there are and shows them as thumbnails that open at full size, and it makes a picture with the image model of the OpenAI key (`OPENAI_API_KEY` is required), which must be shown as a proposal, placed only after the **Choose** button and removed after a no. The large picture must get alt text (it is shown reduced), and the assistant must look at a library picture itself when asked what it shows. Report and pictures of the chat: `test-results/media/<family>/`.
- `tests/assistant-eval/reviewer.spec.ts`: the second check by itself. Changes with a planted breach and changes without one are shown to the reviewing model of each family in `ASSISTANT_EVAL_REVIEW_FAMILIES` (default `claude-haiku`); the report counts what it caught and what it remarked on without cause (`test-results/reviewer/<family>.json`).

Run it after a change to the assistant's prompt, tools, limits or models, and compare with the previous numbers. The offline proof of the same path, with Anthropic served by a stub, is `tests/e2e/assistant-conversation.spec.ts`.

## Test personas

The complete persona contract lives in
[`config/e2e-personas.json`](../config/e2e-personas.json). Core owns and seeds
the identities needed to verify CMS authorization:

| Persona | Expected site permission |
| --- | --- |
| `owner` | admin |
| `editor` | write |
| `viewer` | read through a cross-organization share |
| `outsider` | none |
| `pending` | authenticated without organization access |
| `site_editor` | write on `e2e-core-site` as a site member (Editor + `dns`), no organization |
| `site_guest` | read on `e2e-core-site` as a site member (Viewer + `forms`); owner of its own organization `e2e-guest` |

The two site-member personas are local only for now (`"environments":
["local"]`): remote accounts need their credentials first. They are being added
together with site members (see
[Site members](../packages/docs-site/src/content/docs/guides/teams-and-roles.mdx)).
`site_editor` belongs to no organization, so it covers the organization-less
portal (dashboard, invited sites, AI connections). `site_guest` has an
organization of its own, so it covers a site member whose session selects
another organization than the site's owner. The seed adds a second fixture
site, `e2e-core-other-site`, in `e2e-core`; neither site member may reach it
in the portal, the session API, `/api/v1` or MCP. Their memberships are seeded
records under `e2e-core-site`, not accepted invites.

The manifest also reserves `operator`, `app_entitled`, and `app_unentitled` for
Typeroll Cloud. Core never seeds or interprets those private control-plane and
Apps entitlements.

Local Playwright runs need no credentials. Global setup seeds the Core
personas with the fixture content, and the local Worker exposes a signed,
local-only session exchange. That exchange requires a per-run HMAC secret and
local E2E mode (`src/lib/local-e2e.ts`): the explicit switch
`TYPEROLL_LOCAL_E2E=allow`, `STORE_JURISDICTION=none` (only local workerd has
no jurisdiction), a loopback `PORTAL_PUBLIC_URL` and no `AUTH_SECRET`. It does
not depend on `NODE_ENV`, which the Worker build fixes to `production`, and it
fails closed whenever any condition is missing. The ordinary `dev-user`
fallback is available in the same mode for older local tests.

Remote `self_host` and `cloud` targets use stable portal accounts, real
password login, and one site-scoped E2E API key. Every credential is injected
through the environment; passwords must contain at least 32 characters and
must be unique per persona. `TYPEROLL_E2E_API_KEY` must use the ordinary
`typeroll_live_<prefix>_<secret>` shape.

Remote seeding goes through the target's persona endpoint, never through
direct database access. `TYPEROLL_E2E_SEED_URL` names it (HTTPS, no
credentials or query) and `TYPEROLL_E2E_SEED_TOKEN` (at least 32 characters)
authenticates the request. On Typeroll Cloud staging the endpoint is the
operator's token-gated `/api/e2e-personas` route, which calls the portal's
internal operator API (`seedE2EPersonas` / `inspectE2EPersonas`); the portal
accepts seeding only with `TYPEROLL_E2E_PERSONA_SEEDING=allow` and only inside
the E2E namespace. The seeder writes the personas' accounts, memberships, the
fixture site and its two namespaced key documents, and never prints the token.
Never commit a credential file. If `--env-file` is used, the CLI refuses any
mode other than `0600`.

The seeded site is deliberately domain-neutral, uses the stable
`e2e-core-site` slug and has no publishing: the browser contracts never publish
it. Journeys that publish (`e2e:agent`, `e2e:fallback-indexing`) run against a
separate site with working customer publishing, named by
`TYPEROLL_E2E_JOURNEY_SITE`.

```bash
# Idempotent local seed and verification
npm run e2e:personas -- seed --fixtures-dir /tmp/typeroll-e2e
npm run e2e:personas -- verify --fixtures-dir /tmp/typeroll-e2e

# Remote mutation requires the exact seeding endpoint host as confirmation
npm run e2e:personas -- seed --environment cloud \
  --env-file /private/path/cloud-staging-e2e.env \
  --confirm-target operator-staging.example.com

# Verification is read-only and does not require mutation confirmation
npm run e2e:personas -- verify --environment cloud \
  --env-file /private/path/cloud-staging-e2e.env
```

Remote persona administration needs `TYPEROLL_E2E_SEED_URL`,
`TYPEROLL_E2E_SEED_TOKEN` and the email/password variables named by the
manifest. Remote E2E also requires `TYPEROLL_E2E_API_KEY`. The seed token, API
keys and passwords belong in the shared credential store; only URLs may be
stored as ordinary test configuration.
These identities are permanent sentinels, marked with `is_test_account` and a
stable `e2e_persona` claim. Automated cleanup must not delete them. Retire only
the exact manifest UIDs when the whole target environment is decommissioned,
with the same explicit target confirmation used for seeding.

## E2E targets

`TYPEROLL_E2E_TARGET` selects `local` (default), `self_host`, or `cloud`.
Remote targets additionally require:

| Variable | Contract |
| --- | --- |
| `TYPEROLL_E2E_PORTAL_URL` | HTTPS portal origin |
| `TYPEROLL_E2E_FORMS_URL` | Separate HTTPS Forms origin |
| `TYPEROLL_E2E_EXPECTED_DIGEST` | Exact `sha256:…` Worker bundle digest |
| `TYPEROLL_E2E_API_KEY` | Secret site-scoped key for the permanent E2E fixture |
| `TYPEROLL_E2E_FALLBACK_ORIGIN` | Exact platform fallback origin expected by the Cloud-only indexing journey |

Run `npm run e2e:target:check` before browser tests. It checks portal liveness,
portal and Forms readiness, and rejects a bundle digest different from the
expected immutable release. `npm run test:e2e -w @typeroll/portal` then runs
the remote target contract on desktop, 390 px, and 320 px Chromium profiles.
Set `TYPEROLL_E2E_FULL_BROWSERS=true` for the release/nightly expansion to
desktop Firefox and WebKit. The contract verifies real login/logout (with a
password, or through the provider on a provider-only target);
non-mutating read, write, and admin guards for every Core persona; public REST
reads for pages, Apps, and Extensions; authenticated hosted-MCP initialize,
tool discovery, and a real `get_site_capabilities` call; Extension issuer/JWKS;
and horizontal-overflow screenshots of the authenticated Core shell.

The Core `apps` check covers the self-hosted module registry and its secret
masking boundary. Commercial Typeroll Apps purchase, entitlement, lease, and
Cloud-backend behavior are private Cloud product journeys and must be tested in
the Cloud repository; a successful Core module listing is not evidence that
those journeys work.

After a candidate with recursive branch cleanup is deployed, run the bounded
mutable agent contract once per target. It needs a site with working customer
publishing: name it in `TYPEROLL_E2E_JOURNEY_SITE`, pass a site API key for it in
`TYPEROLL_E2E_JOURNEY_API_KEY`, and confirm the same site:

```bash
npm run e2e:agent -- --confirm-site <site-id>
```

It uses hosted MCP to create a run-namespaced branch, save and read back one
branch-only page change, open the signed preview, complete a dry-run deploy,
and recursively delete the branch in a `finally` cleanup. It never merges or
deploys to production. Keep this separate from the viewport matrix so a single
qualification creates only one build job per target.

### Provider-only sign-in targets

A target where an external access provider decides access signs people in
only through its OpenID Connect provider (self-hosting guide, *Sign-in with an
access provider*). The harness then signs each persona in the way a person
does: `/login` continues to the provider, the persona fills in the provider's
own sign-in form, and the provider returns to the portal. The helper is
`scripts/lib/e2e-sign-in.mjs` (`signInThroughProvider`), used by
`authenticatePersona` and the target contract's login and logout check. It
clears the browser context's cookies first (portal and provider), so a test
can switch personas; submits the persona's password once and fails at once
when the provider shows its password field again; checks that the session
belongs to the persona's own account; and reports failures by persona,
variable or error code, never with a credential or URL. The contract's logout
check follows sign-out through the provider's `end_session_endpoint`, when it
has one, back to `/login?signed_out=1`; the provider must return there without
asking the persona to confirm.

| Variable | Contract |
| --- | --- |
| `TYPEROLL_E2E_SIGN_IN` | `auto` (default): read `sign_in.mode` from the target's public `/api/version` (`provider_only` → provider; a target without the field → password). `password` or `provider` forces the flow. |
| `TYPEROLL_E2E_<PERSONA>_PROVIDER_PASSWORD` | Required for the provider flow: the persona's password at the provider (for example `TYPEROLL_E2E_OWNER_PROVIDER_PASSWORD`). |
| `TYPEROLL_E2E_<PERSONA>_PROVIDER_EMAIL` | Optional: the persona's sign-in address at the provider; defaults to `TYPEROLL_E2E_<PERSONA>_EMAIL`. The provider must assert that address as verified, or Core will not link it. |
| `TYPEROLL_E2E_PROVIDER_EMAIL_SELECTOR`, `TYPEROLL_E2E_PROVIDER_PASSWORD_SELECTOR`, `TYPEROLL_E2E_PROVIDER_SUBMIT_SELECTOR` | Optional CSS selectors of the provider's form. The defaults match common forms (`input[type="email"]`, `input[name="email"]`, `input[name="username"]`; `input[type="password"]`; `button[type="submit"]`). One page or two (address first, then password) both work, and a provider that still has a session returns at once. |
| `TYPEROLL_E2E_PROVIDER_CONSENT_SELECTOR` | Optional: the button that approves a consent screen after sign-in. |

The persona's Typeroll password variables stay in use for seeding and for
password targets. Local runs are unaffected: they use the signed local
session exchange and never reach a provider; the helper's own tests
(`scripts/e2e-sign-in.test.mjs`) drive it against an in-memory provider.

## Authoring a unit test

```ts
// packages/portal/src/__tests__/lib/my-thing.test.ts
import { describe, it, expect } from 'vitest';
import { myThing } from '../../lib/my-thing';

describe('myThing', () => {
  it('does the thing', () => {
    expect(myThing('input')).toBe('expected');
  });
});
```

## Authoring an integration test that needs the datastore

```ts
import { describe, it, expect, beforeEach } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { paths } from '@typeroll/shared';

describe('something with the store', () => {
  beforeEach(async () => {
    await resetDatastore();
  });

  it('reads what it wrote', async () => {
    makeTmpFixtures();           // creates a tmp dir, sets TYPEROLL_FIXTURES_DIR
    await resetDatastore();      // drops the singleton so the env var takes effect

    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.site('o', 's'), { name: 'X' });
    const back = await getStore().getDoc(paths.site('o', 's'));
    expect(back?.name).toBe('X');
  });
});
```

Important: dynamic-import the modules under test *after* `resetDatastore()`. Top-of-file static imports load the datastore before the env var is set, defeating the helper.

## Authoring an e2e test

```ts
// packages/portal/tests/e2e/foo.spec.ts
import { test, expect } from '@playwright/test';

test('user can do the foo', async ({ page }) => {
  await page.goto('/app/sites/default');
  await page.getByRole('link', { name: /foo/i }).click();
  await expect(page).toHaveURL(/\/foo/);
});
```

Local E2E specs run against `http://127.0.0.1:4322` (`TYPEROLL_E2E_PORTAL_URL`
moves it to another loopback port). The `webServer` in `playwright.config.ts`
runs `tests/e2e/start-worker.mjs`, which builds the portal and runs the built
bundle (`dist/server/wrangler.json`) in `wrangler dev --local`: the same Worker,
Durable Object store and scheduler that deploy, in local E2E mode without
`AUTH_SECRET`. The default development session and the isolated E2E persona
exchange are both available.

### Each run gets its own store

The suite drives the real editor, so it provokes real writes — page saves,
revision snapshots, created forms. The Worker keeps them in Durable Objects
under a fresh temporary directory per run, so nothing reaches the committed
`packages/site-template/fixtures/` tree:

- `start-worker.mjs` creates the directory (not the config: Playwright
  evaluates the config again in every worker process), writes the Worker's
  `.dev.vars` there with mode `0600` (`--env-file`, so a developer's own
  `.dev.vars` is never read), persists the store there and removes it when the
  server stops. It refuses variables that do not describe local E2E mode.
- `tests/e2e/global-setup.ts` runs after the server is up and seeds the
  committed fixtures (minus runtime-only collections such as `working_copies/`,
  `api_keys/` and `deploys/`), the `default` organization and the Core personas
  through `POST /api/internal/e2e-store`.
- Specs arrange and inspect documents through `tests/e2e/helpers/store.ts`
  (`e2eStore.get/set/delete/deleteTree/list`) on the same route. Specs that
  also build a static site write a temporary JSON fixtures tree for that build
  with `writeFixtureTree` from `tests/e2e/seed-store.mjs`.

The route answers 404 unless local E2E mode is on, the request reached a
loopback host and it carries the per-run E2E secret.
`src/__tests__/lib/e2e-local-worker.test.ts` and `e2e-store.test.ts` pin this.

To iterate on specs, start the server once by hand and reuse it:

```bash
cd packages/portal
TYPEROLL_E2E_WORKER_VARS='…' node tests/e2e/start-worker.mjs 4322   # vars as in playwright.config.ts
TYPEROLL_E2E_REUSE_SERVER=true npx playwright test some.spec.ts --project=chromium
```

`TYPEROLL_E2E_SKIP_BUILD=true` skips the build when `dist/` is current.

## Coverage philosophy

We do not enforce a coverage threshold. The threshold-driven coverage chase tends to produce tests that exist to hit a number, not tests that catch bugs.

Instead, when you change behavior, add the narrowest test that proves the
contract (`CONTRIBUTING.md` requires tests for every public-contract change). If a meaningful automated test is not
available, document what remains unverified in the pull request.

## Adding tests when fixing a bug

The rule of thumb: write a test that reproduces the bug, watch it fail, then fix the bug. The bug is your evidence the test is meaningful — without it you might write a test that passes even on the broken code.

## What's not currently tested (known gaps)

- **The built-in assistant (`lib/chat/`).** `chat-*.test.ts` cover the engine (with Pi's faux provider), the conversations API, the turn token, the prompt, the second reader, action lines, film and the assistant's own tools (`chat-assistant-tools.test.ts`: showing media and making a picture, with the provider and the upload stubbed); the MCP package's `chat-tools.test.ts` covers the tool catalog. `host.ts` (tools, pictures and the reviewer wired to a running turn) and the Durable Object in `conversation-object.ts` have no unit tests: they need the Workers runtime.
- **`lib/workflows/*` (workflow engine and one-shot workflows).** Durable runs, interruption, routes and several workflows (SEO audit, URL parity, site planning) have tests; not every step of every workflow does.
- **`pages/api/*` routes.** Many v1 routes have route-level tests (`api-v1-*.test.ts`); others are covered only indirectly through `requireSiteAccess`.
- **URL inventory network verification.** Unit coverage is strong, but provider-specific edge behavior still benefits from integration tests.
- **`site-template/components/SEOHead.astro` against `render-preview.ts`.** `render-preview-*.test.ts` cover the preview renderer; parity of the static head with the preview is easier to cover via e2e.

Pick something off this list when you next touch the area — adding the test is the right time, not "later".

## Permanent-target qualification cost

`target-contract.spec.ts` marks ten HTTP/session/datastore contracts with
`@server`. They run once per permanent target in `chromium-desktop`, keeping
all five permission personas, API/MCP/Extension contracts and deep revision
save/restore. Those checks do not exercise browser rendering.
The actual browser password login/logout and shell viewport checks still run
in Chromium desktop, 390px, 320px, Firefox and WebKit. The full remote plan
therefore has 20 executions instead of 60, with all 12 distinct contracts intact.
`remote-contract-plan.test.mjs` checks the real Playwright discovery output.
Do not add `@server` to tests that depend on DOM, browser APIs or viewport behavior.
Mutable journeys on the shared permanent site remain sequential.
