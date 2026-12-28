# Typeroll v1 REST API

The public REST API is the canonical transport used by the Typeroll MCP
server. Routes are rooted at:

```text
https://app.typeroll.com/api/v1
```

## Authentication, versions, and errors

Send `Authorization: Bearer typeroll_live_…` on every request. A site-scoped
key can reach only its site. An organization-scoped key can reach owned sites
and explicitly shared sites, subject to the share permission.

Versioned resources accept `?version=<version-id>` and default to `main`.
Migration inventory records and media are site-wide. Reads are limited to 600
requests/minute and writes to 60 requests/minute per key. A `429` response has
both a `Retry-After` header and a structured retry delay in its JSON error.

Errors use:

```json
{ "error": "Human-readable explanation" }
```

Resource responses use native names: `page`, `pages`, `content_type`,
`content_types`, `template` and `templates`. Core 0.2.0 requires schema 2.
The old collection/item endpoints and response aliases are removed; migrate
existing data and update clients together.

## Writable payload conventions

### Research/import authority (Core 0.2.95)

`POST /sites/{siteId}/pages` accepts `write_mode: "import"` for fresh Pages;
the default remains `editor`. Import requires explicit `import` in the schema's
effective `writable_by`, including defaulted fields. Do not submit provenance.

- `GET /sites/{siteId}/pages/{pageId}/authority?paths=<URL-encoded JSON array>`
  accepts 1–100 paths and returns `{page_id, revision, has_unsaved_changes,
  fields:[{path, source, attribution, effective_path}]}`. Sources may be null
  for genuinely unattributed values. No values or writer identities are returned.
- `POST /sites/{siteId}/pages/{pageId}/import` accepts `{base_revision,
  changes:[{path,value}], import_run_id?, source_url?}`. Up to 100 leaf changes
  save atomically with server-assigned import provenance. Returns
  `{page_id,changed,revision}`. No working copy is created and an existing one
  prevents the operation. Normal automatic-publication settings still apply.

Both honor `?version=` and organization/site authorization and rate limits;
editor access is required and installation credentials are rejected. Authority
reads are `private, no-store`. Paths have no `fields/` prefix. Use
`programs/@stable-id/name` for existing keyed entries, escaping tilde/slash as
`~0`/`~1`. No compound replacement, keyed-item insertion/deletion, identity or
Page URL changes. Import mode does not apply to ordinary PATCH/PUT/batch writes.

The revision binds Site, version, saved Page/provenance, schema and working-copy
state. Conflicts return 409; authority conflicts include `rejected_fields`.
Rejected imports change neither saved content nor working copies. Owner nulls
remain protected. Unchanged values retain their sources. Existing API/editor
provenance is not reclassified. MCP exposes `read_page_authority` and
`import_page_fields` from 0.45.74. `POST /pages/{pageId}/relocate-answers` (MCP `relocate_page_answers`) moves accepted answers to other paths of the same Page with their original provenance; owner-organization site administrators only, with `base_revision`, `reason` and `dry_run`.

Only addressed schema leaves are validated. Unchanged stored fields without a
current definition are preserved with their provenance, but cannot be addressed
by this endpoint. Schema retirement does not perform physical data deletion.

### Ordinary editor writes

- Page and partial PATCH routes accept writable fields at the top level.
- Page and partial PATCH/PUT routes reject `content_mode`; use the dedicated
  `/mode` operation so the switch receives a revision snapshot. Stage the
  destination `blocks` or `html_content` first, then switch modes.
- A responsive block field is stored inside `block.data`, for example
  `"cols": { "mobile": 1, "tablet": 2, "desktop": 3 }`. Block create and
  update routes reject a top-level `responsive` object because the static
  renderer cannot consume that shape.
- Content type PATCH accepts its writable definition fields at the top level.
- Page custom values live in `fields`. Common metadata stays at the top level.
- `own_page: false` (create, update, batch; not ordinary pages) makes a record that only appears in lists: no address, page or sitemap entry. It is left out of reads while unset (true). On main, a save of a record in a list with `live_updates` is public within about a minute without a publication.
- `POST /pages/{pageId}/content-type` takes `content_type` and an optional complete
  `fields` replacement. Save/discard its working copy first. A revision preserves
  the old values; Page identity, body, status and the existing URL are retained.
- Content fields are staged in a working copy. Pass `save: true` to commit in
  the same call, or commit the working copy separately.
- Unknown writable fields are rejected or dropped according to the resource's
  schema contract. A `409` names Page fields rejected by field authority.

Page endpoints address the Page ID returned by creation. Use `list_pages`
with a content-type filter to find records; do not infer IDs from slugs.

## Route index

All site routes below start with `/sites/{siteId}`.

| Resource | Routes |
|---|---|
| Sites | `GET /sites`, `POST /sites`, `POST /sites/create-and-migrate`, `POST /sites/create-and-plan`, `GET/PATCH /sites/{siteId}`, `GET /sites/{siteId}/capabilities` |
| Settings | `GET/PATCH /settings` |
| Pages | `GET/POST /pages`, `GET/PATCH/PUT/DELETE /pages/{pageId}`, `POST /pages/batch-read`, `POST /pages/batch-write`, clone, mode conversion, preview and block-container routes; history under `/pages/{pageId}/revisions` (list, read, `GET …/{revId}/preview`, `POST …/{revId}/restore`) |
| Partials | `GET/POST /partials`, `GET/PATCH/PUT/DELETE /partials/{partialId}`, `POST /partials/{partialId}/mode`, usage and block-container routes; history under `/partials/{partialId}/revisions` (list, read, `POST …/{revId}/restore`) |
| Menus | `GET/POST /menus`, `GET/PUT/DELETE /menus/{menuId}` (PUT replaces the whole menu; send `expected_updated_at` to refuse a save over a newer one with `409`), `GET /menus/{menuId}/usage`; history under `/menus/{menuId}/revisions` (list, read, `POST …/{revId}/restore`). No working copy: a save takes effect at the next publication. A location another menu fills is refused with `409`. |
| Site fields | `GET /site-fields` (`groups`, `values`, `updated_at`, `editable_groups`), `PUT /site-fields` `{ groups, expected_updated_at }` replaces the definitions (site admin; a removed field drops its value), `PATCH /site-fields` `{ values, expected_updated_at }` merges values (`null` removes one; groups with `access: "admin"` need site admin, others write). Stale `expected_updated_at` is `409`; invalid input is `400` with `errors: [{ path, message }]`. History under `/site-fields/revisions` (list, `POST …/{revId}/restore`, site admin). No working copy: live at the next publication. |
| Snippets | `GET/POST /snippets` (list adds `live: { base_url, reason? }`), `GET/PUT/DELETE /snippets/{snippetId}`. A live snippet (`kind` `html`, `text` or `dated` with `entries` by `date` or `weekday`) belongs to the site, not a version. Every save is sanitized, stamped and written at once as the public file `{base_url}/{id}.json` (cached about a minute), so the live site shows it without a publication; the response's `live` is `{ published: true, url }` or `{ published: false, reason }` and the save stands either way. PUT replaces the whole snippet (creating a missing one); send `expected_updated_at` (`''` for a new one) to refuse a stale save with `409`. DELETE also removes the live file. At most 100 snippets of 64 KB. |
| Page templates | `GET/POST /page-templates`, `GET/PATCH/DELETE /page-templates/{templateId}`. Create accepts `starter` or `blocks`. |
| Content types | `GET/POST /content-types`, `GET/PATCH/DELETE /content-types/{name}`, `GET /content-types/{name}/completeness` |
| Taxonomies | `GET /taxonomies?content_type=`, `POST /taxonomies` (`{ label, id?, archive_path? }` creates one; `{ content_type, field, label?, archive_path?, dry_run? }` converts a choice field and links it), `GET/PATCH/DELETE /taxonomies/{taxonomyId}` (PATCH `{ label?, archive_path?, dry_run? }`), `PUT/DELETE /taxonomies/{taxonomyId}/fields/{contentType}/{field}` (link with `{ dry_run?, add_missing_terms? }`, unlink), `POST /taxonomies/{taxonomyId}/terms`, `PATCH/DELETE …/terms/{termId}`, `PUT /taxonomies/{taxonomyId}/order` `{ term_ids }`. Taxonomies are site records in the version's settings; choice fields of several content types can link one. Read access reads, write access changes. Saved at once; a new slug or `archive_path` writes automatic 301s, and deleting a term redirects its archive address. Deleting a used term is `409 term_in_use`; deleting a linked taxonomy `409 taxonomy_linked` (or `taxonomy_in_menu`); unlinking the field that hosts the archive pages `409 taxonomy_archive_host`; a content type write that adds or changes a link is `409 taxonomy_managed`. See `docs/plans/taxonomies.md`. |
| Composition starters | `GET /composition-starters?kind=profile` returns one native editable tree without saving. Supports Page starters, header/footer and archive (requires `content_type`, optional `title`). |
| Block types | list/create/read/update/delete, usage, import and export under `/block-types` |
| Working copies | `GET/PUT/DELETE /working-copy/{page|partial}/…` (read, shallow-merge, discard); `POST` to the same path commits |
| Media | list/create/read/update/delete, upload URL, finalize, bulk finalize, variant generation and alt-text context under `/media` |
| Redirects | `GET/POST /redirects`, `PUT /redirects` (bulk upsert, optionally a dry run), `PATCH/DELETE /redirects/{redirectId}` |
| Forms | list/create/read/update/delete and submission routes under `/forms` |
| Apps and Extensions | list/read/update app config; install (`POST /extensions`), read, update, enable/disable and uninstall (`DELETE /extensions/{installationId}`) Extension installations, plus `diagnostics`, `rotate-credential`, `pair`, `connect`, `launch` and `admin-request` under `/extensions/{installationId}` |
| Versions | list/create/read/delete under `/versions`; `GET /versions/{versionId}/diff`, `POST /versions/{versionId}/merge` and `POST /versions/{versionId}/reset` |
| Deploys | list/create/read under `/deploys`; deploy jobs include non-blocking `warnings[]` such as unresolved internal links |
| Preview | signed preview-link creation under `/preview-link` |
| Search and bulk | `GET /search`, `POST /bulk-replace`, `GET /internal-links` |
| Migration | preflight, URL inventory routes, imports and deployed parity verification described below |
| Insights | site insights and first-party Analytics event reporting |
| API keys | `GET /api-keys`, `DELETE /api-keys/{keyId}` (site keys; revoking needs site admin; keys are created in the portal) |
| Sharing | `GET/POST /shares`, `PATCH/DELETE /shares/{shareId}` (site admin) |
| Workflows | `GET/POST /workflows`, `GET /workflows/{workflowId}`, `POST /workflows/{workflowId}/approve`, `POST /workflows/{workflowId}/cancel` |

Organization routes need an organization-scoped key; a site-scoped key gets
`403`:

| Resource | Routes |
|---|---|
| Organization API keys | `GET /organization/api-keys`, `DELETE /organization/api-keys/{keyId}` (keys are created in the portal) |
| Invites | `GET/POST /organization/invites`, `DELETE /organization/invites/{inviteId}` |
| Analytics across Sites | `GET/POST /organization/analytics` (every active Site with Analytics on or off and its setup; `POST { sites: [{ site_id, enabled }] }` changes only those Sites, at most 50, with one result each) |
| Built-in AI assistant | `GET /organization/ai`, `PUT/DELETE /organization/ai/key`, `PUT /organization/ai/site-access`, `PUT /organization/ai/review`, `PUT /organization/ai/models` (the Organization's own Anthropic key, never returned, the Sites that show the portal AI chat, whether a second, small model checks the assistant's changes, and the model family of each: the newest model of the family that the installed Core release knows), `GET /organization/ai/usage?period=30d|YYYY-MM` (what the keys have cost in the last 30 days or a calendar month, UTC, by Site, key, purpose and model: an estimate in US dollars from list prices) |
| Publishing connections | `GET /publishing/connections`, `GET /publishing/github-diagnosis`, `GET /publishing/cloudflare-diagnosis`, `POST /publishing/connections/cloudflare`, `DELETE /publishing/connections/{provider}` |
| Publishing builds, domains, Hosting Groups, media migration | `/publishing/builds`, `/publishing/domains`, `/publishing/zones`, `/publishing/hosting-groups`, `/publishing/media-migration`, `/publishing/github-permissions` |

The API route source under `packages/portal/src/pages/api/v1` is exhaustive;
the index above groups specialized subroutes rather than hiding them behind a
second undocumented RPC surface.

## Extension installation configuration

Use an admin-capable API key to inspect or update an installed Extension:

```http
GET /sites/{siteId}/extensions/{installationId}
PATCH /sites/{siteId}/extensions/{installationId}
Content-Type: application/json

{
  "config": {
    "policy_link_text": "Privacy policy",
    "policy_url": "/privacy/"
  }
}
```

The PATCH route accepts manifest-declared `config` keys and can also update
`version`, `granted_scopes`, or `status` (`enabled` or `disabled`). Config is
merged: omitted fields preserve their current values, including secret fields.
Reads and responses expose only masked config and never return encrypted or
private secret material.

Extension public config and provisioned component definitions are compiled
into the static site. A successful update therefore returns
`affects_build: true` and `redeploy_required: true`. Queue the deploy with
`POST /sites/{siteId}/deploy`. The `typeroll extension configure` CLI command
and `update_extension_installation_config` MCP tool perform that production
deploy step by default; both provide an explicit opt-out for batching.

## Extension installation lifecycle

Every installation action in the portal's Extension settings has a route
relative to `/sites/{siteId}/extensions`. All require site administrator
permission (an owned site, a site-scoped key, or an admin share) and refuse
installation credentials. Actors are recorded as `api:{keyPrefix}`.

| Action | Route | Notes |
|---|---|---|
| Install | `POST /` | `{ extension_id, version, granted_scopes?, config?, developer_org_id? }`. Returns `201`. |
| Enable or disable | `PATCH /{installationId}` | `{ "status": "enabled" \| "disabled" }` |
| Uninstall | `DELETE /{installationId}` | Revokes the installation and its credentials; page instances remain as placeholders. Returns `redeploy_required: true`. |
| Diagnostics | `GET /{installationId}/diagnostics` | Status, health, release resolution, credential metadata (no secrets), latest audit events and event deliveries. |
| Rotate server credential | `POST /{installationId}/rotate-credential` | Refused with `403`: credentials are rotated in the portal, so a new secret never passes through an agent. |
| Pair issuer | `POST /{installationId}/pair` | Contacts the manifest's `auth.pairing_url`; `409` when none is declared. |
| Connect provider | `POST /{installationId}/connect` | Issues a server credential and delivers it to the manifest's `auth.provisioning_url`; the caller sees only `{ status, credential_prefix }`. `409` when none is declared, `502` when the provider refuses (the new credential is revoked). Owner organization only. Installing such an Extension does this too. |
| Launch admin page | `POST /{installationId}/launch` | `{ page_id }`. Returns a single-use launch `code`, `launch_url` and the `form` fields to POST there before `expires_at`. The page's `minimum_permission` applies; the provider sees `api-key:{prefix}`. |

Approved native admin pages are called server-side with
`POST /{installationId}/admin-request` instead of a launch. The portal's
browser-only `admin-session` token has no separate API route; `admin-request`
is its API equivalent.

The developer side (register Extensions, save and publish releases, set
release lifecycle, rotate the OAuth client secret, list installation metadata)
is the bearer-authenticated `/api/developer/extensions/**` API used by the
`typeroll extension` CLI. It requires an organization-scoped key. MCP exposes
the parts that return no secret (`list_developer_extensions`,
`read_developer_extension`, `update_developer_extension`,
`save_extension_version`, `publish_extension_version`,
`set_extension_version_lifecycle`, `list_developer_extension_installations`);
registering an Extension and rotating its client secret stay in the portal and
the CLI.

## Branch review and reset

```http
GET  /sites/{siteId}/versions/{versionId}/diff
POST /sites/{siteId}/versions/{versionId}/reset
```

`diff` returns `{ version_id, base_version_id: "main", diff }`, where `diff`
lists added, modified and deleted ids for `pages`, `partials`, `redirects`,
`contentTypes`, `pageTemplates`, `blockTypes` and `menus`, plus `settings`,
`siteFields` and `totalChanges`. It needs read access. `reset` discards every override and
tombstone on the branch and returns the cleared diff; the branch, its deploy
address and its revision history remain. Creating, merging, resetting and deleting
branches require admin permission on the site, matching the portal. Main can be neither diffed nor
reset.

## Revision history

Every save snapshots the previous saved state (up to 100 per document and
version). Pages and partials expose the same history:

```http
GET  /sites/{siteId}/pages/{pageId}/revisions?limit=50
GET  /sites/{siteId}/pages/{pageId}/revisions/{revId}
GET  /sites/{siteId}/pages/{pageId}/revisions/{revId}/preview?annotate=true
POST /sites/{siteId}/pages/{pageId}/revisions/{revId}/restore      { "save": true }
GET  /sites/{siteId}/partials/{partialId}/revisions?limit=50
GET  /sites/{siteId}/partials/{partialId}/revisions/{revId}
POST /sites/{siteId}/partials/{partialId}/revisions/{revId}/restore { "save": true }
```

The page preview returns `rendered_html` for the revision laid over the current
page with the current header, footer and settings, the same document the
editor's History panel shows. Restores write the draft (or save with
`save: true`), keep publication status, and refuse a revision saved in the other
content mode with `409`.

## Partial modes and site consent

Partial reads expose the active representation: `blocks` in block mode and
`html_content` in HTML mode. To preserve the inactive representation and its
revision history, do not change `content_mode` on the resource itself:

```http
PATCH /sites/{siteId}/partials/{partialId}
Content-Type: application/json

{ "blocks": [ ... ], "save": true }
```

```http
POST /sites/{siteId}/partials/{partialId}/mode
Content-Type: application/json

{ "to": "blocks", "convert": false }
```

The MCP equivalent is `update_partial` followed by `set_partial_mode`.
`convert: true` is refused. Automatic HTML-to-blocks conversion does not
write; preview it and accept the result in the page editor.

Native cookie consent is configured through `PATCH /settings` or
`update_site_settings` under `cookie_consent`. The nested object is
shallow-merged, so omitted keys remain unchanged. Supported keys are
`enabled`, `text`, `privacy_policy_url`, `scripts_necessary`,
`scripts_optional`, `reload_after_consent`, `manage_button` and `labels`.
Script fields execute in the visitor's browser and require an admin-capable API
key. `manage_button` is `footer` (a "Cookie settings" link at the end of the
footer, the default from render version 19), `floating` (the bottom-left
button, the default before) or `none`; `null` restores the default. The
banner's built-in wording follows the page language; `labels` (`title`,
`reject`, `necessary`, `accept_all`, `privacy_link`, `manage`,
`manage_button`, `footer_link`) replaces it with plain text of at most 120
characters.

## Versioned rendering dependencies

Pages, content types, partials, page templates, and custom or installed
block types are resolved through the selected version's base chain in preview
and during materialization. A branch therefore inherits dependencies that it
has not overridden. Deleting an inherited block type creates a branch-local
tombstone rather than deleting it from the base version.

Preview renders a visible missing-block diagnostic if a referenced type still
cannot be resolved. A static build treats the same condition as an error; it
must not publish a page with silently missing content. `core/form` also bundles
the styles for every built-in field type it may render transitively.

## Migration inventory

### Infrastructure and composition preflight

`GET /sites/{siteId}/migration-preflight` runs the infrastructure readiness
check. `POST` the same route with a non-empty `compositions` array to review
proposed block trees and field mappings before authoring. Generic custom
replacement blocks, raw HTML, corrective instance CSS, missing block types,
and missing declared fields return `waiting_for_native_support`; the check
does not write content. See [Native Page compositions](./page-compositions.md)
for the payload and response contract.

### Bulk decisions

```http
PATCH /sites/{siteId}/migration-urls
```

Select exactly one of up to 2,000 ids or a source-wide filter:

```json
{
  "where": { "source": "wordpress-redirect-guess" },
  "patch": {
    "excluded": true,
    "notes": "Reviewed as CMS-invented paths"
  }
}
```

The response reports `matched`, `updated`, `unchanged`, `not_found`, and the
current coverage `summary`.

### Sitemap import

```http
POST /sites/{siteId}/migration-urls/import-sitemap
```

```json
{
  "url": "https://old.example.com/sitemap_index.xml",
  "source_origin": "https://old.example.com"
}
```

Sitemap indexes are followed recursively, cycles and duplicates are collapsed,
foreign-origin page URLs are rejected, and parse/fetch exceptions are returned
in `sitemap_errors`. Slash-equivalent paths share one normalized inventory
entry, while its `observed_paths` retains every spelling found at the source.

### Search Console import

```http
POST /sites/{siteId}/migration-urls/import-gsc
```

Direct query:

```json
{ "property": "https://old.example.com/", "months": 6 }
```

CSV fallback:

```json
{
  "csv": "Page,Clicks,Impressions\nhttps://old.example.com/a,12,40",
  "source_origin": "https://old.example.com"
}
```

The direct path uses Google Application Default Credentials or the JSON value
in `GOOGLE_SEARCH_CONSOLE_CREDENTIALS`; grant that service identity read access
to the Search Console property. Imports query the `page` dimension, strip URL
fragments, aggregate clicks/impressions, merge existing inventory entries, and
insert previously unknown URLs. `unhandled_urls` makes new sitemap gaps
explicit.

### Compact deployed verification

```http
POST /sites/{siteId}/migration-urls/verify
```

The default response contains the complete summary and only `missing`,
`broken_redirect`, and `error` rows. Set `include_successes: true`, or pass an
exact `verdicts` array. The site's trailing-slash policy is applied before a
canonical slash redirect is classified. Verification requests every distinct
`observed_paths` value, so `summary.checked` counts source URL variants and can
be larger than the normalized inventory count.

Static deploys expand each redirect to cover both slash spellings of its source
path, except `/` and file/resource paths. Internal destinations are normalized
to the site's `always`, `never`, or `ignore` policy without dropping query
parameters. Explicit rules for both source spellings retain their individual
destinations. Existing sites receive this behavior on their next build; stored
redirect documents do not require migration.

### Repair legacy WordPress plain-text fields

```http
POST /sites/{siteId}/migration-urls/repair-plain-text
```

This repair is for content imported before WordPress plain-text normalization
was added. It decodes exactly one entity layer and removes markup from the
fixed allowlist `title`, `seo_title`, `seo_description`, and `excerpt`.
Rich-text bodies, HTML, slugs, paths, and URL fields cannot be selected.

The safe default is a dry run:

```json
{
  "scope": "all",
  "fields": ["title", "seo_title", "seo_description", "excerpt"],
  "diff_limit": 500
}
```

The response contains exact per-field `diffs`, aggregate counts, and
`conflicts`. An existing working copy skips that resource, preventing the
repair from overwriting or accidentally publishing another editor's draft.
Custom Page fields must also be schema-defined `text` or `textarea` fields and
permit agent writes; an authority conflict skips the whole item.

After reviewing every diff, either create working copies for portal review:

```json
{ "scope": "all", "dry_run": false }
```

or commit through the normal revision and validation path:

```json
{ "scope": "all", "dry_run": false, "save": true }
```

Use `page_ids` or `content_type`, to split a large
repair into reviewable batches. `diff_limit` defaults to 500 and is capped at
2,000; `truncated` and `additional_diffs` make omitted diffs explicit.

## Public verification diagnostics (Core 0.2.108)

`GET /sites/{siteId}/deploys/{jobId}` and MCP `get_deploy_status` expose the
saved job's `static_probe` when public distribution verification fails. Alongside
`checked_at`, `origin`, `route`, expected/actual status, reason and `cf_ray`, the
candidate adds `final_path`, `redirect_chain`, `response_headers`, and optional
`body_sample: {sha256, bytes, scope}`. No input schema changes are required.
From Core 0.2.126 `reason` is one of `status_mismatch`, `content_mismatch`,
`timeout`, `connection_failed`, `probe_byte_budget`, `redirect_offsite`,
`redirect_without_location`, `redirect_limit` or the unclassified
`request_failed`, with optional `attempts` and a non-secret `error_code`.
Timeouts and dropped connections are retried twice per check.

Redirect paths omit query/fragment/userinfo, and cross-origin destinations are
not recorded or fetched. Response headers are a parsed allowlist: media type,
recognized cache directives/status, numeric age/content length, a valid
publication digest, and the Cloudflare challenge flag. Cookies and arbitrary
provider headers are excluded. The sample hashes at most the first 4 KiB and
records `complete`, `prefix` or `partial`; no body text is stored. A transport
chunk can exceed the hash cap: its full received size still counts toward the
existing coordinator byte budget. Content mismatches use the original stream,
without an additional HTTP request. Successful 404 checks do not read the body.

The evidence does not weaken status/content verification. Continue observing the
same job; a local polling timeout must not create a replacement publication.
Available from Core 0.2.108; earlier installations do not expose these fields.

## Publication impact

```http
GET /sites/{siteId}/publishing/impact?version=main
```

The read-only `get_publication_impact` MCP tool exposes the same result. It
compares saved, public-eligible source against that version's last verified
customer Git publication. Working copies and new drafts are excluded. A page
that was previously published and is now deleted or unpublished is a removal.
Reverted content edits disappear from the net change list; changed publication
timestamps remain separately reported as `metadata_only` because the renderer
may use them in sitemap or page metadata.

`comparison` is `verified_snapshot` or `baseline_unavailable`; historical
and domain-only publications without the source fingerprint snapshot
cannot establish this baseline. A subsequent successful customer content
publication records it. Failed and dry-run jobs never become the baseline.
Explicitly requesting an unavailable version returns 404 instead of comparing
main. The UI retains its labeled date-based list when a baseline is unavailable.

`classification` describes source inputs (`none`, `page_content_only`,
`site_wide`, `unknown`), not proven output dependencies. The response includes
page addition/change/removal counts, `total`, up to 50 `changes`, and structured
`reasons`. Content type membership, shared definitions, media fingerprints,
runtime configuration, origins and Core changes conservatively widen scope.
Preview responses have `provisional: true`; the job recomputes `build_impact`
from its frozen input. From Core 0.2.15, `execution: automatic` means the frozen
renderer selects partial reuse or full rendering. `reuse_verified: false` remains
correct for this pre-build source comparison. The deploy job's `render_report`
contains actual `{format: 1, mode: "full" | "partial", rendered, reused, total,
removed, reason}` after rendering. Reasons are `forced_full`, `no_valid_cache`,
`unchanged_routes_reused` or `dependencies_changed`. Counts cover HTML routes,
including pagination/facets, not image work or provider startup. The same report
is exposed by `get_deploy_status` and the sanitized provider-build response.

Partial rendering reuses hash-verified raw HTML only when current route, page,
navigation/query dependencies, consumed media metadata, shared inputs and
toolchain match. Queries record filter/ID/order/limit membership (including empty results) and the records visited
by each rendered route. Replaying them detects additions/removals and reference
changes; unchanged routes are excluded from the HTML generation queue. From Core
0.2.17, declarative custom blocks use the same tracking as native blocks. Media
lookups record both found and missing URLs, so a new image or changed variant
invalidates only its consumers. Older cache receipts require one full build.
The renderer regenerates global output and publishes a complete artifact. Missing or corrupt caches fall
back to full builds. See the public customer-publishing guide for engine upgrade,
local cache, retention and conservative invalidation rules.

## Database internal-link check

```http
GET /sites/{siteId}/internal-links?version=main
```

This performs no public crawl. It finds hrefs in the content that is eligible
for the selected build, then resolves them against Page paths and content-type routes, facet routes, same-origin media paths, and exact/pattern redirect
chains. Broken rows include `from`, `href`, `resolved_path`, and `reason`.
Deploys run the same check as a non-blocking preflight and retain findings in
the deploy job's `warnings` array.

## Bulk text replacement

```http
POST /sites/{siteId}/bulk-replace
```

```json
{
  "pattern": "Old name",
  "replacement": "New name",
  "scope": "all",
  "dry_run": true
}
```

`scope` is `pages` (default), `partials`, or `all`.
Restrict with `page_ids`, `partial_ids`, or `content_type`.
Block resources modify editorial `data` only; stable ids and types never
change. Custom-field changes are schema-limited and field-authority conflicts
are returned in `conflicts`. Review `sample_diffs`, then repeat with
`dry_run: false` and optionally `save: true`.


Content types also own `sort_field`/`sort_dir` and optional `allowed_templates`.
Types define content; templates define presentation. Multiple compatible Page
templates can be allowed, with `template` selecting the default. Null/absent
`allowed_templates` is unrestricted, `[]` allows none, and a configured default
must be in an explicit allowed list. Page overrides must be allowed; null/empty
`Page.template` restores inheritance. Page template changes use Save/Discard.

Listings inherit type sorting unless explicitly overridden. `Page.sort_order`
is the manual numeric order; null clears it. Missing sort values come last and
IDs break ties. Explicit ID lists keep their order. Typed `list_pages` queries
inherit type sorting and accept `sort_by`/`sort_order`; unfiltered API lists
default to stable IDs. See the public Content types guide for editor steps.

## Organization administration and workflows

These routes apply the portal's permission checks, and a share never reaches
further than the caller. Nothing here returns a new secret.

- **API keys.** `GET` lists metadata, never hashes, and `DELETE …/{prefix}`
  revokes. `POST` is refused with `403`: keys are created only in the portal, so
  a new secret never passes through an agent conversation or log. A site key
  manages keys for its own site only and cannot reach `/organization/api-keys`.
- **Sharing.** `POST /shares` takes `org_id` or `org_slug`, `permission`
  (`read`, `write` default, `admin`) and `label`; one active share per
  Organization (`409` otherwise). All share routes need site admin.
- **Invites.** `POST /organization/invites` takes optional `ttl_days` (1–30,
  default 7), `max_uses` (1–50, default 1), `email` (only that address may
  join) and `role` (`admin`, `builder` or `editor`, the default; never owner)
  and returns `{ id, invite_url, expires_at, ttl_days, max_uses, email,
  role }`. `GET` lists invites without their links; `DELETE
  …/{inviteId}` revokes one. Redemption requires the invited person to sign in;
  links from before 0.2.111 no longer work. Self-hosted portals need
  `FORMS_HMAC_SECRET`; without it the route returns `503`.
- **Workflows.** `POST /workflows` takes `{ type, config? }` and returns `202
  { workflow_id }`; the run continues in the background. `rebuild_deploy` needs
  site admin, every other type needs write. `migration` returns
  `409 import_storage_required` until organization import storage is verified.
  Run responses omit internal step state and mask `helper_api_key`. Approving
  works only for a run with status `paused_for_review` (`409` otherwise).
  `POST /workflows/{workflowId}/cancel` records a pending, running or paused
  run as `cancelled` (same permission as starting the type; `409` once it has
  finished). Runs execute in short chunks on the deployment's durable queue
  and record `heartbeat_at`; a long step such as a URL parity check saves its
  progress after each chunk, so a service restart only delays it. A read that
  finds a `running` run without a heartbeat for 3 minutes resumes it from its
  saved progress, up to 3 times; only a run that still makes no progress is
  marked `failed` with `failure_code: "workflow_interrupted"`. Start a new run
  then. A cancelled run stops at the next chunk.
- **Sites with a first workflow.** `POST /sites/create-and-migrate`
  (`{ name, wp_url, helper_api_key? }`) and `POST /sites/create-and-plan`
  (`{ name, business_description }`) need an organization key and return
  `201 { site, workflow }`.
- **Publishing connections.** `GET /publishing/connections` returns connection
  summaries with `revision` and `connect_urls` for the browser-only OAuth steps,
  and `cloudflare_permissions`: per Hosting Group, `capabilities`
  (`analytics_provisioning`, `analytics_reports`, `redirect_rules`, each with
  `status` `available`, `approval_required`, `not_offered`, `unknown` or
  `connection_required`, `required_scopes`, `missing_scopes`, `next_step`) and
  `permission_update` (`required`, `missing_scopes`, `hosting_group_ids`,
  `action`, `next_step`, `connect_url`).
  `POST /publishing/connections/cloudflare` accepts `action` `connect`
  (`revision`, `account_id`, `bucket`, `api_token`, `access_key_id`,
  `secret_access_key`), `prepare_media` (`revision`) or `save_media`
  (`revision`, `access_key_id`, `secret_access_key`). `DELETE
  /publishing/connections/{provider}` takes `{ revision, hosting_group_id? }`;
  for Cloudflare it removes only this Organization's (or Hosting Group's) use
  of a shared account. An organization key cannot join a Cloudflare account
  another Organization uses: `409 claimed_by_other_organization` (no other
  Organization is named). In the portal, an owner or admin of an Organization
  that already uses it receives `409 shared_account_confirmation_required` with
  `details.shared_with` (the names of the Organizations they administer) and
  repeats the request with `confirm_shared_account: true`. An operation on a
  bucket, Pages project or Worker another Organization owns in a shared account
  returns `409 cloudflare_resource_owned_by_other_organization`; a hostname that
  serves another Organization's site returns `409
  hostname_used_by_other_organization`, and one whose record points at another
  site of the same Organization `409 hostname_used_by_other_site`. Saving site
  domains with a host another site of the Organization holds returns `409
  domain_host_in_use` with `details.host` and `details.field`. The check is
  atomic: when two sites save the same host at the same time, one save succeeds
  and the other is refused. A site holds a host while its saved, published,
  live, retained media or previous hosts name it; the host is free for another
  site once none of them does.
  `POST /publishing/connections/github` answers `409` with `error`,
  `connect_url` and `diagnosis`, because GitHub is connected by a person in a
  browser. `github_setup` reports `app_configured` and `encryption_available`
  separately.
- **GitHub connection diagnosis.** `GET /publishing/github-diagnosis` returns
  `{ diagnosis, connect_url }` for an organization key (site keys get `403`).
  It is the organization's state: a person's unfinished attempt (their GitHub
  login, the other accounts their sign-in showed, single sign-on links) stays
  in their portal session, so `attempted_by` and `github_user` are `null` and
  `installations` lists only the installation of a saved connection.
  `diagnosis` has `version`, `checked_at`, `revision`, `attempted_by`,
  `github_user` (`{ id, login }` or `null`), `outcome` (`unavailable`,
  `sign_in_required`, `action_required`, `waiting_on_owner`, `choose`,
  `connected`, `needs_attention`, `retryable_error`), `primary_action`,
  `blockers` and `installations` (`installation_id`, `account { login, type,
  id }`, `usable`, `blockers`). A blocker has `code`, `who` (`you`,
  `github_owner`, `publisher`, `typeroll_admin`), `message`, an optional
  `action` (`kind` `link`, `sign_in`, `retry`, `install`, `contact_publisher`
  or `confirm_account_change`; `switch_account` is no longer returned from Core
  0.3.110; `label`; `url` only for
  `https://github.com/` or documentation pages) and, where relevant,
  `retry_after` or `previous_account`. `?recheck=true` re-checks the connected
  installation with the publisher App's authority and stores the result; an API
  key cannot act as a person on GitHub, so for an unfinished connection the
  organization's state is returned. No tokens or provider bodies are returned.
- **Cloudflare connection diagnosis.** `GET /publishing/cloudflare-diagnosis`
  returns `{ diagnosis, permissions, connect_url }` for an organization key (site keys get
  `403`); `permissions` is that Hosting Group's entry of `cloudflare_permissions`. `?hosting_group={id}` selects a Hosting Group (default `default`, the
  organization connection; an unknown group is `404`, an invalid id `400`);
  `connect_url` points to that group's card. It is the organization's state: a
  person's unfinished sign-in and the Cloudflare accounts they authorized stay
  in their portal session, so `attempted_by` is `null`, `accounts` lists only
  the account of a saved connection, and a reason about another account keeps
  its code and fix without naming it. `diagnosis` has `version`, `checked_at`,
  `hosting_group_id`, `revision`, `attempted_by`, `outcome` (`unavailable`,
  `sign_in_required`, `sign_in_pending`, `action_required`, `choose`,
  `connected`, `needs_attention`, `retryable_error`), `primary_action`,
  `blockers`, `accounts` (`id`, `name`, `usable`, `blockers`),
  `selection_expires_at`, `sign_in_started_at` and `recheck_available`. A
  blocker has `code` (`oauth_cancelled`, `state_expired`, `wrong_browser`,
  `session_expired`, `permissions_missing`, `no_eligible_account`,
  `too_many_accounts`, `account_choice_expired`, `pages_access_denied`,
  `revision_conflict`, `locked_to_account`, `claimed_by_other_organization`,
  `authorization_revoked`, `provider_unavailable`, `rate_limited`,
  `publisher_oauth_misconfigured`), `who` (`you`, `cloudflare_account_admin`,
  `organization_admin`, `publisher`, `typeroll_admin`), `message`, an optional `action` (`kind`
  `link`, `sign_in`, `retry` or `contact_publisher`; `label`; `url` only for
  `https://dash.cloudflare.com/` or documentation pages) and, where relevant,
  `missing_permissions` (Cloudflare OAuth scopes), `retry_after`, `account` or
  `previous_account`. `?recheck=true` re-verifies a saved connection with its
  own authorization (renewal, account access, Cloudflare Pages access, granted
  permissions) and stores the result; for an unfinished connection the
  organization's state is returned. No tokens or provider bodies are returned.

### Independently hosted paths (Core 0.2.75)

`PATCH /api/v1/sites/{siteId}/settings` accepts `external_routes`, an array of
`{ path, owner }` objects (at most 1000). It requires site admin access, as do
other settings changes. `path` is an exact same-origin path, not a URL prefix or
wildcard. `owner` names the independent deployment. Empty arrays clear it.
Invalid paths, duplicates and unsupported fields return HTTP 400. Artifact
validation additionally rejects ownership collisions with generated files, Pages
and redirects. This does not provision hosting or prove external availability;
the owning deployment must verify its public URLs. Declared links produce
source-located warnings; sitemap and breadcrumb validation remain strict.
The setting is available through `update_site_settings` and the Site settings UI.


## Private questionnaire progress (Core 0.2.97 / MCP 0.45.75)

`POST /sites/{siteId}/forms/{formId}/intake` is installation-authorized
(`forms:execute`); the Form must target that installation. `describe` resumes
one trusted interview, `save` persists the complete visible answer snapshot,
and `complete` validates and closes it. Save/complete use `revision` plus a
stable `request_id`; retry uncertain requests unchanged. Conflicts return 409.
Hidden conditional answers are removed server-side. Saved partials are durable;
only never-answered descriptors expire after 30 days. Completed owner responses
never expose the stored answers or question history.

Optional private `notifications: {recipient, first_answer_field}` also requires
`email:send`. The first set answer, including false, and a changed completion
summary enqueue at most two durable notification events in the submission.
Only definite failures can be retried; uncertain delivery is never resent by a
timer. The site must have an email connector. No Form action hooks are executed.

`GET /sites/{siteId}/forms/{formId}/intake-responses?page_id=...` is private
administrative access to profile-linked answers and status (50 rows, `after_id`
and `next_after_id`). Humans need site admin; installations need the new narrow
`forms:intake:read` scope and exact Form/record installation ownership. POST to
that URL with `{submission_id,event}` explicitly retries a pending/failed event;
installation callers additionally need `email:send`. MCP exposes
`list_form_intake_responses` and `retry_form_intake_notification`.

Not present in Core 0.2.95/MCP 0.45.74. App-specific setup
and copy stay in the enabled app's private guide.


## Single-publication domain switch (Core 0.2.116)

Saving `/publishing/domains` only records intent. POST `/publishing/prepare`
with the current `revision` explicitly republishes the last public snapshot
on main using the saved domains. It replaces the artifact at the current address
before DNS changes, and excludes unpublished CMS edits. It does not create a
preview branch. New-host links can wait for DNS/certificate activation.

Domain reads distinguish `desired`, `published.hosts` and `active` (verified
traffic). Normal publication after the explicit action retains `published.hosts`
and refreshes the DNS approval receipt. POST `/publishing/cutover` with the latest
revision/candidate_id changes/verifies DNS for that same artifact; no second
push/build/upload. Existing certificate, redirect, revision and DNS-fingerprint
checks apply. DNS rollback does not restore old content. Old branch candidates
must be republished once; saving future settings never clears the deployed origins.


## Publication cache recovery (Core 0.2.117)

A completed customer publication can fail with `publication_cache_refresh_required`,
`publication_cache_refresh_external` or `publication_cache_refresh_failed` when
normal public URLs still serve stale files. The job exposes bounded `static_probe`
evidence and, for a connected Cloudflare zone, `cache_recovery` with the exact
publication, hostname, path, zone and connection scope. Existing host invalidation
is followed by at most three path-prefix refreshes; no implicit zone purge occurs.

`POST /api/v1/sites/{siteId}/deploy?version=main` with
`{ "retry_verification_job_id": "job" }` remains verification-only.
`approve_cache_zone_id` is retired and rejected; no zone-wide purge is offered.
From Core 0.3.55, removed public URLs retained by Cloudflare Pages are recorded in
`job.pages_cache_retention` and `warnings` after exact static candidate
verification, measured cache evidence and an uncached 404. The job may succeed
with this warning, without claiming immediate public removal or starting another
build. Each observation retains the actual public 200 and uncached 404. Current
files, candidate checks, unknown responses and routing errors remain strict.
From Core 0.3.147 the addresses of removed pages are forwarded for 8 days with a
temporary redirect to the nearest published page above them, so the retained copy
is not shown; `warnings` says when some could not be forwarded.
Changed connections, newer deployments and incomplete build receipts still
prevent verification-only recovery. The UI, REST and MCP expose the same result.

The response reports `verification_only: true`; there is no zone-wide refresh
variant. Poll the same job. A successful
Cloudflare API response is never sufficient to mark the publication live.
