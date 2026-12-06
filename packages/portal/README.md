# @typeroll/portal

The Astro SSR + React app. Where users edit content, run workflows, chat with the AI.

## One Page model

Core 0.2.0 and MCP 0.45.0 use one content entity: **Page**. Every article,
checklist, product, directory entry and ordinary page uses the same API, editor,
blocks, history, preview and status. `content_type` selects a schema, URL pattern
and default Page template. Custom values belong in `fields`; title, slug, path,
body, SEO and status are built-in Page properties. Use `page_ref`/`page_ref_list`
for references and a blank type route pattern for records without detail URLs.

Use `create_page`, `list_pages content_type=...` and the Content type/Page template
tools. Use the Page ID and the same site `version` throughout editing, references,
previews and builds. Existing installations must migrate before running this
release. See the [model guide](https://typeroll.com/docs/tools/content-types/) and
[upgrade procedure](https://typeroll.com/docs/guides/unified-pages-upgrade/).

## Conventions

### Every API route uses the access helper

```ts
import { requireSiteAccess, json } from '../../../../lib/access';

export const PUT: APIRoute = async ({ request, cookies, params }) => {
  const guard = await requireSiteAccess(cookies, params.siteId);
  if (!guard.ok) return guard.response;
  const { session, site } = guard.value;
  // session.orgId and site.id are now trustworthy.
};
```

If your route doesn't take a `siteId`, use `requireSession`. Don't roll your own auth checks.

### Whitelist updatable fields

When accepting JSON for a write, build an explicit allow-list of which fields to forward to the store. Never spread `body` into a doc directly. This is how the Page editor, content type schemas, settings, and AI tools all guard against rogue field writes.

### React components mount with `client:load`

UI lives in `src/components/*.tsx`. Astro page wrappers in `src/pages/app/...` import the component and pass server-loaded props down. The component owns its data fetching to its own API routes via `fetch`.

### File layout

```
src/
├── pages/
│   ├── index.astro                Redirects to /app or /login
│   ├── login.astro
│   ├── app/                       Authenticated routes
│   │   ├── index.astro            Dashboard
│   │   ├── settings/              Organization settings, API keys, AI connections
│   │   └── sites/
│   │       ├── new.astro
│   │       └── [siteId]/          Per-site routes
│   │           ├── index.astro    Site dashboard
│   │           ├── pages/
│   │           ├── content-types/
│   │           ├── partials/      Header/footer editor
│   │           ├── media.astro
│   │           ├── redirects.astro
│   │           ├── migration.astro WP migration URL coverage analyzer
│   │           ├── workflows/
│   │           ├── ai.astro       Chat UI
│   │           └── settings.astro
│   └── api/                       JSON + form-POST endpoints
│       ├── auth/
│       ├── sites/
│       │   ├── create.ts
│       │   ├── create-and-migrate.ts
│       │   ├── create-and-plan.ts
│       │   └── [siteId]/          Per-site mutations (incl. migration-urls)
│       └── forms/submit.ts        CORS endpoint static sites POST to
├── components/                    React, mounted with client:load
├── layouts/                       Astro
└── lib/
    ├── access.ts                  ★ Auth + tenancy guards
    ├── auth.ts                    Better Auth sessions (opaque cookie → store row)
    ├── datastore.ts               Document store (Durable Objects | SQLite | fixtures)
    ├── anthropic.ts               ★ Chat tool loop + system prompt
    ├── sanitize.ts                Customer HTML policy (mirrors site-template)
    ├── render-preview.ts          In-portal HTML renderer for editor iframe
    ├── workflows/                 Workflow engine + 10 workflow types
    ├── wp/                        WordPress migration internals: REST client,
    │                              helper-plugin client, HTML cleaner,
    │                              custom-types schema
    │                              inference, JIT media transfer, sitemap +
    │                              internal-links + URL inventory analyzer
    ├── deploy/                    Deploy queue, build reports, live state
    ├── publishing/                GitHub, Cloudflare, hosting groups, domains
    ├── ai/                        Organization AI key + Claude wrapper for workflows (NOT the chat)
    ├── forms-signing.ts           HMAC tokens for public form submissions
    └── rate-limit.ts              Fixed-window rate limiter in the document store
```

## Astro config

`output: 'server'` (SSR) with the Cloudflare adapter: the portal runs as a Cloudflare Worker (`src/worker.ts`, `wrangler.jsonc`). A page can opt into static rendering with `export const prerender = true`.

CSRF: Astro's built-in `security.checkOrigin` is off. `src/lib/csrf.ts`, called from `src/middleware.ts`, checks the Origin of cookie-authenticated state-changing requests and exempts bearer-token API calls and the HMAC-protected public endpoints.

## Environment

See `.env.example` for the full list. The portal runs without any of them — fixtures backend + dev session + chat returning a no-key explanation. Set them when you need real accounts (Better Auth), R2 media, signed forms and previews, or Cloudflare. There is no server-wide Anthropic key: each organization adds its own in the portal.

See the root [`AGENTS.md`](../../AGENTS.md) and [`docs/`](../../docs/) for the
repository rules, architecture, security model, and operational guides.
