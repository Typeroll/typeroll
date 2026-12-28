---
title: Deploy Tools
description: Build and deploy your static site to Cloudflare Pages.
---

## `trigger_deploy`

Starts a new deploy. Returns a `job_id` that the AI agent uses to track progress.

```
Deploy the site.
```

Ask the agent to deploy explicitly after you have reviewed and saved the intended changes.

Publishing needs admin permission on the site, or, for a
[site member](../../guides/teams-and-roles/#site-members), the `publish`
capability. `retry_deploy_verification` needs the same.

### Before you publish

A deploy publishes everything that is saved on the site, not only your own
changes: edits by other people and by other agent sessions ship too. Before a
real deploy:

1. Review your edits with `get_preview_link` and `include_working_copy: true`.
   Target the changed page (`page_id` or `slug`) so its path is in the link,
   For screenshots and rendering checks, mint it with `include_frame_url: true`
   and use its `frame_url`. Give the owner `url` to review, never `frame_url`.
2. Save the working copies you want to publish. Unsaved working copies are not
   deployed.
3. Read `get_publication_plan`: what ships, what blocks the publication now,
   what only slows it, how long it usually takes and the steps left. If it
   lists changes you did not make, stop and find out whose they are; changed
   configuration names its paths and `changed_by`.
4. Run `trigger_deploy` with `dry_run: true`. It validates the saved source
   and records the same blockers as `build_outlook`.

In the plan and in `get_publication_impact`, `changes` marks a record that visitors see already with `already_live: true`, and
`already_live_total` counts them. For those the publication updates the other pages
that show them, search on the site and what search engines read.

After switching an app's version, dry-run and publish soon: the live site keeps
the version it was published with until the next publication.

### Deploys after cutover

Before a site is cut over, a deploy publishes to its temporary, noindexed
address. Publishing to the temporary address ends at cutover: once the site
serves its live custom domain, the same publication serves both, so every
real deploy is a production release.

For such a site, a deploy that is not a dry run must include
`confirm_live_domains: true`, and only after the site owner approved this
release. Without it the call is refused with HTTP 409 and the code
`live_domain_confirmation_required`. The error names the live URLs and
returns them in `live_domains`, together with `targets` and
`production: true`, so the agent can show the owner exactly what will
change:

```json
{
  "code": "live_domain_confirmation_required",
  "error": "This site is live at https://example.com. Deploying publishes the saved content to https://example.com and https://site-….sites.example.net immediately: …",
  "requires_confirmation": true,
  "production": true,
  "live_domains": ["https://example.com"],
  "targets": ["https://example.com", "https://site-….sites.example.net"]
}
```

Every deploy result reports `production`, `live_domains` and `targets` (live
domains first, then the temporary address), and the deploy job records
`targets`, `production` and `live_domains_confirmed`. A site that is not cut
over reports `production: false` with its temporary address and needs no
acknowledgement. Dry runs, `get_preview_link` (including
`include_working_copy`) and `get_publication_impact` never need it, and a
verification retry of an already-confirmed job does not ask again. Use
`get_preview_link` with `include_working_copy: true` to review changes on a
live site without publishing. A production `rebuild_deploy` workflow takes the
same `confirm_live_domains: true` in its config. In the portal, every Publish
control asks in the page before it publishes: the question names the live
domains, or the site's test address before a domain is live, and says that the
saved content is built and published.

### Dry runs

Pass `dry_run: true` to validate without publishing. Customer publishing validates
the frozen source without pushing Git or starting an external build. It also
applies validation rules that need no rendering: an image link without an
accessible name (`<a><img alt=""></a>` without text, or an image block with a
`link` and empty `alt`) fails the dry run with `publication_validation_failed`,
as the build would after media preparation. It does not prove that Astro
compilation succeeds or that the rendered pages pass every other check. Other self-hosted adapters may build
locally without uploading. Inspect the reported phase; a successful dry run has
`dry_run: true` and no `deploy_url`.

From Core 0.3.35 a dry run also records `build_outlook` on the job: whether the
real publication would be refused now and why. Its `blockers` are build setup or
a build engine whose Node.js is older than this Typeroll requires. Its `notes`
are things that only make the publication slower, such as the engine being
updated first or images still being prepared. With blockers, `would_fail` is
`true` and the phase starts with "publication would fail:". The job still
succeeds, because it validated the source.

### Link check before the build

From Core 0.3.130, every publication and every dry run checks the saved links
before media preparation and before a build is queued. Links the build would
refuse stop the publication at once with `publication_validation_failed`, and
every finding is listed in `job.failure.validation_issues` with the page (id,
title and path), the block and the field. A large site is no longer refused for
one malformed link after a long build.

The same rules run in `check_internal_links`, when pages are written or saved,
before the build and after it:

- **Blocks:** `link_invalid` (a URL that cannot be parsed, such as
  `http:// www.example.com`), `link_target_missing` (an in-site link to a
  missing or unpublished page; `www.example.org` without `https://` is one) and
  `link_redirect_loop`.
- **Warns:** `link_empty` (`href=""`), `link_whitespace`, `link_scheme_doubled`
  (`http://Http://…`), `link_scheme_slashes` (`https:example.com`),
  `link_host_invalid` (no dot in the host), `link_scheme_unknown` (dropped from
  the page), `link_relative` (no leading slash), `link_redirected` and
  `link_fragment_missing` (such as `/#x` written for `#x` on the same page).

From Core 0.3.131, the Publish menu lists the warnings of `job.link_warnings`
under **Link warnings**, collapsed, with the message, the link, the page (opened
in the editor), the block and the field. The portal also sums them up in plain
words, one sentence per kind; `job.warnings` keeps the codes, which the portal
shows under **Technical details**.

Only what the build already refuses blocks, so a site that published before is
not newly blocked. A link in a value that may not render as a link (a `url`
field or custom page field) only warns. Links to files and archive pages
(`/page/2`) are checked by the build. Warnings are summarized in `job.warnings`
and listed in `job.link_warnings`.
`job.link_warnings` holds at most 100 entries; `job.link_warnings_total` counts
them all.

### Missing media

Every publication checks once, before anything goes live, that each media file
its content references is in the site's media storage. Dry runs make the same
check. It reads the media records only; nothing is downloaded and nothing keeps
checking afterwards.

A file counts as missing when nothing will copy it without someone acting:

- the media migration set its copy aside after its attempts were used up or the
  source was refused (the media migration reports it among its failed files),
- an imported source was rejected (for example an SVG that is not a usable
  image), or
- no stored copy and no pending import exists.

A picture whose file cannot be read stops a publication before anything is built,
with `job.failure.code` `media_unreadable`. The build engine reads every picture and
never leaves one out by itself. `job.failure.unreadable_media` lists each picture
with its `media_id`, `filename` and `used_by` (`kind`, `id` and `title` of the pages,
global blocks, templates or settings that use it), and
`unreadable_media_total` counts them all. `get_publication_plan` reports known ones
as a blocker before you publish, and `read_media` answers with `readiness.state`
`failed`. Replace the file ([Replace a file everywhere](../media/#replace-a-file-everywhere)),
or choose another picture and save; then publish again. In the portal the message
links to the picture and to each page that uses it. `accept_missing_media` does not
cover this.

Missing files fail the deploy job with `job.failure.code` `media_missing`.
`job.failure.missing_media` lists them (at most 100) and
`job.failure.missing_media_total` counts them all:

```json
{
  "status": "failed",
  "error": "Cannot publish: 99 referenced media file(s) are missing from this site's media storage because their copy failed and was set aside (…). Retry the media migration in Publishing or import those files again, or publish with accept_missing_media: true to leave their references empty. missing_media lists the files.",
  "failure": {
    "stage": "freezing source",
    "code": "media_missing",
    "missing_media_total": 99,
    "missing_media": [
      {
        "media_id": "m_123",
        "filename": "hero.jpg",
        "source_host": "old.example.com",
        "code": "media_transfer_unavailable",
        "reason": "The transfer was interrupted."
      }
    ]
  }
}
```

`source_host` is only the host of the file's original address, never the full
URL, which may carry a token. `code` and `reason` are the recorded copy
failure. Fix the files first: retry the media migration in Publishing, or
import or upload them again. If the site owner accepts publishing without
them, deploy again with `accept_missing_media: true`. Their references are
then left empty (an image renders as no file, never as a private Typeroll
address), and `job.warnings` names each file, or summarizes them when there
are more than 20. The job records `accept_missing_media: true`.

Files that are still uploading, waiting to be copied or waiting for an
automatic import retry are not missing. They fail the deploy with
`media_migration_pending` and their count, with or without
`accept_missing_media`: wait for the media migration to finish, then deploy
again. A domain change rebuilds the last publication and never accepts
missing media.

## `get_publication_impact`

Reports where a deploy lands and which saved public content changed since the
last verified publication. `production` is `true` when the site is cut over;
`live_domains` lists its live URLs and `targets` every public URL the
publication serves, live domains first. It never builds or publishes.

The comparison needs a baseline: the saved source recorded by the version's
last verified publication. `changes_known` says whether there was one.

- `changes_known: true` (`comparison: "verified_snapshot"`): `total`,
  `changed_pages`, `added_pages`, `removed_pages` and `changes` are the net
  saved public changes since that publication, which `baseline_publication_id`
  names. `total: 0` means nothing public changed.
- `changes_known: false` (`comparison: "baseline_unavailable"`,
  `classification: "unknown"`): nothing was compared. `total` stays `0` and
  `changes` empty for older clients, but the changes are **unknown, not
  none**. `baseline.reason` says why and `baseline.message` what to do.

| `baseline.reason`                  | Meaning                                                                                                        |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| `not_published`                    | This version has not been published yet.                                                                       |
| `publication_not_verified`         | Its last publication did not succeed or was a dry run.                                                         |
| `snapshot_without_source_baseline` | Its last publication records no saved source: it is from before Core 0.2.0, or a domain change built from one. |
| `baseline_snapshot_unreadable`     | The publication a domain change was built from can no longer be read.                                          |
| `baseline_identity_mismatch`       | The recorded source belongs to another organization, site or version.                                          |

Without a baseline, the next publication still builds and publishes every
saved public page, exactly as with one; only the preview is missing. Publish
once to record a baseline for later comparisons. Until then, run
`trigger_deploy` with `dry_run: true` to validate the saved source without
publishing (a dry run does not build and does not record a baseline).

A changed configuration entry (`kind: "configuration"`, such as Runtime
connections, Extensions, Apps or Site settings) lists `details`, the setting
paths that changed. Technical settings the built site publishes, such as
extension versions and endpoints, show `before` and `after`. Site settings show
only the path, because they can hold anything the owner typed. `changed_by` lists
the records that changed after the baseline was published, each with a time:

- an extension release that the installation uses automatically;
- installation and app changes;
- extension audit events and API writes, with actor ids;
- endpoints derived from the Typeroll installation.

A baseline published before Core 0.3.36 has no recorded paths and says
`details_unavailable: "baseline_predates_details"`.

`changed_by` is only for callers acting for the organization that owns the
site. A site shared with another organization, or a credential minted through
that share, gets each change without `changed_by`; the Publish menu then shows
the changes without who made them.

`build_engine` compares the Node.js version the organization's build engine
runs (`node_version`) with the one this Typeroll builds with
(`required_node_version`). `blocks_publication: true` means a publication is
refused until an organization admin updates the engine; with automatic engine
updates on, the publication updates it first.

## `get_publication_plan`

One read-only answer before publishing (Core 0.3.36; REST `GET
/api/v1/sites/{siteId}/publishing/plan`):

- `verdict`: `ready`, `ready_with_notes` or `blocked`;
- `blockers`: what refuses the publication now: setup, an engine whose Node.js
  is too old, or content that cannot be compared;
- `notes`: what only makes it slower: a publication of this site is already
  running and this one waits for it, the engine is updated first, images
  are still being prepared, other builds in the organization go first, or every
  page is rebuilt;
- `steps`: what is left, in order, each with the tool that does it;
- `estimate`: `typical_minutes` from the site's last successful publications
  and `longer_because`;
- `builds_ahead`: the organization's other builds that run first;
- `targets`, `production`, `build_engine` and `impact`, the full
  `get_publication_impact` comparison.

A caller outside the organization that owns the site, such as an organization
the site is shared with, sees only this site's builds in `builds_ahead` and no
`changed_by` in `impact`: the owner's other sites, actors and API keys are not
theirs. The `other_builds_running` note still counts the builds that go first.

It starts nothing: an engine update and the publication stay explicit calls.
The portal's Publish menu shows the same blockers, notes and estimate.

`platform_changes` lists what Typeroll itself changed since the baseline, for
example after a Typeroll release. These entries are never counted in `total` or
listed in `changes`, so they do not look like edits to the site:

```json
{
  "total": 0,
  "changes": [],
  "platform_changes": [
    {
      "id": "extension_runtime",
      "name": "Extension runtime",
      "before": "0.45.0 (protocol 1)",
      "after": "0.46.0 (protocol 1)",
      "affects_output": false
    }
  ]
}
```

- `core_commit`: the publication is built with another Typeroll Core release
  (`before` and `after` are its source commits). `reasons` also contains
  `toolchain_changed`, and every page is rebuilt.
- `extension_runtime`: the Extension runtime version or protocol changed.
  `affects_output` is `true` only when the site has Extension installations,
  because only those pages load the runtime; `reasons` then also contains
  `extension_runtime_changed`. On a site without installations it is listed
  for information and changes nothing.

Before Core 0.3.28, a release that raised the Extension runtime version listed
`configuration/extensions` as changed on every site. A baseline recorded by such
a release is now read correctly: `configuration/extensions` appears only when
the site's own installations changed.

A domain change republishes the previous publication's content at the new
addresses. From Core 0.3.28 it records that publication's source as its own
baseline. For a domain change prepared by an earlier release, the comparison
uses the publication it was built from and adds `baseline_predates_domain_change`
to `reasons`; the publication addresses are then listed as changed, because
that baseline predates them.

## `get_deploy_status`

Polls the deploy job for status. The AI agent calls this in a loop until the deploy completes or fails.

Possible statuses:

- `queued` — waiting to start
- `running` — build or distribution in progress
- `succeeded` — deployed successfully
- `failed` — build error (the AI agent will report what went wrong)

Over the API, `GET /api/v1/sites/{siteId}/deploys/{jobId}` returns the job
under `job`, so read the status from `job.status`, not the top level:

```json
{
  "job": { "status": "running", "warnings": [] },
  "build_progress": {},
  "waiting_for_job_id": null,
  "queue_timeout_seconds": 300,
  "site_urls": { "production": "https://www.example.com" }
}
```

While the build step prepares media, `job.phase` and `job.coordinator_observed_at`
follow `build_progress`: the phase names the same `completed` and `total` files
(`preparing media: 1000 of 1679 files ready; continuing automatically`), then
`building on Cloudflare` or `building on GitHub Actions` once every file is
ready. Judge progress by that count rising, not by elapsed time.

`job.failure` carries `stage` and `code`, and also `message` (the same text as
`job.error`). When the failure knows them it adds `next_step` (what to do),
`retry_after_fix` (`true`: publish or retry again once `next_step` is done) and
`details`, the facts behind it: for example `host`, `zone`, `records`
(`[{ type, content, proxied }]`), `reason`, `count`, `dns_mode` or
`missing_scopes`. Read `failure` first; it is enough to decide what to do.
For example, `bulk_redirect_hostname_required` with `details.reason`
`record_not_proxied` means the website record of `details.host` is DNS only, so
static redirect overflow (Cloudflare Bulk Redirects) could not take effect; see
[redirects](../redirects/#static-overflow-core-0346-and-later).

`job.bulk_redirect_record`, when present, says how the freeze-time check found
the website record that Bulk Redirects act on: `status` `proxied`, or
`proxied_at_cutover` for a domain change whose new host is proxied by the
switch. After the switch, `issue` (`bulk_redirect_record_not_proxied`, with
`records`, `message` and `next_step`) and the phase
`waiting for the website record to be proxied` mean the record is still DNS
only: proxy it and verification continues by itself.

A job that failed with `job.failure.code` `media_missing` lists the referenced
files whose copy to media storage failed in `job.failure.missing_media`; see
[Missing media](#missing-media).

A job that failed publication validation lists every finding in
`job.failure.validation_issues`, so a large import does not have to be fixed one
failure message at a time. Each entry has `code`, `message`, `page_id`, `path`,
`block_id`, `block_type` and `field` (`null` when unknown), at most 100 entries;
`job.failure.validation_issues_total` counts them all. A build names the block,
not its type; a dry run, which checks the saved source, also names the block
type and the field, such as `alt` for an Image block with a link. The failure
message still names the first finding and how many more there are. The list
comes from the report the build already sends, so it needs no build engine
update. From Core 0.3.131 page writes and imports see the same content
findings earlier, in their `validation_issues`; see [pages](../pages/).

From Core 0.3.132, a failed job that can continue without a build names the
call in `job.failure.retry`: `without_build` (always `true`), the MCP `action`,
the `rest` endpoint, the request `body` and the `scope`. It is set for an upload
that stopped with a kept built site (`retry_publication_upload`, scope `upload`)
and for the verification failures in
[`retry_deploy_verification`](#retry_deploy_verification) that it accepts by
failure code (scope `verification`). Verification start failures are not
named; check that section before publishing again. While a build
engine keeps the built site for an upload retry, `build_progress.upload_recovery`
reports `kept`, `parts`, `files`, `uploaded_parts`, `uploading_again`,
`upload_retries` and a `message`; see
[`retry_publication_upload`](#retry_publication_upload). Both fields are
additive.

### Publication receipt

From Core 0.3.132, a succeeded job carries `publication_receipt` at the top
level of the response, next to `job` (`null` while the job runs, for a failed
job and for a dry run). It collects what the publication already verified, so
an agent does not check it again by requesting the live site:

```json
{
  "job": { "status": "succeeded" },
  "publication_receipt": {
    "all_verified": true,
    "checks": {
      "pages": {
        "status": "passed",
        "count": 2000,
        "checked_at": "…",
        "summary": "…",
        "details": {}
      },
      "internal_links": {
        "status": "passed",
        "count": 48000,
        "checked_at": "…"
      },
      "published_files": {
        "status": "passed",
        "count": 15300,
        "checked_at": "…"
      },
      "media": { "status": "passed", "count": 3366, "checked_at": "…" },
      "redirects": { "status": "partial", "count": 40, "checked_at": "…" }
    },
    "changed_pages": {
      "compared": true,
      "total": 41,
      "added": 2,
      "changed": 38,
      "removed": 1,
      "sample": ["/about/"]
    },
    "remaining_checks": [
      { "check": "visual_review", "sample_size": 25, "why": "…", "how": "…" }
    ],
    "request_policy": {
      "max_concurrent_requests": 2,
      "max_requests_per_second": 1,
      "max_requests": 100
    }
  }
}
```

Each check has a `status`, a `count`, the time it finished (`checked_at`), one
sentence (`summary`) and the recorded numbers (`details`):

- `pages`: the pages built (rendered and reused) and the build's validation of
  every page.
- `internal_links`: the links the pre-build check read in the published
  content (`job.link_check`). Links to other websites are not requested.
- `published_files`: the built files and how they were verified: the build
  engine compares files byte for byte at the exact deployment before it goes
  live, and a few files, always the publication marker and the home page, are
  compared again at the public address. The first publication, and one after a
  change of domain or Cloudflare account, compares every file. Any other
  publication compares what changed: all of it up to about 100 addresses, else a
  sample (`candidate_sampled`) with the home page, the sitemap and every address
  a redirect rule could hide.
- `media`: every media file at its public media address, downloaded and
  compared with its SHA-256 before the deployment went live, or reused from a
  check of the same file within 24 hours; and the home page images requested
  once after going live. Images in the website deployment, `srcset` variants
  included, are files of the build and part of `published_files`.
- `redirects`: redirects to published files (checked with the files), overflow
  rules and redirect hosts. Rules in the `_redirects` file are deployed with the
  site but not requested one by one, so they make the check `partial`.

Only recorded results count. `not_checked` means the check did not run for this
job (a domain change, for example, publishes the previous publication again);
`not_recorded` means the job left no record of it (a job from before Core
0.3.132, or a publishing mode that does not record it). Neither is a pass.
`not_applicable` means there was nothing to check, such as a site without
redirects.

`changed_pages` lists the pages whose built HTML differs from the previous
publication of the same version (`compared: false` on a first publication).
A site-wide change, such as the header or the styles, changes every page.
`job.changed_pages` keeps up to 200 of them; `list_published_files` with
`changed_only: true` lists them all.

`remaining_checks` is what Typeroll does not check, with a `sample_size`: a
visual review (changed pages first, then a few unchanged pages of other
templates), content correctness, external links and, when redirects are
`partial`, a sample of old addresses. Review within `request_policy`: at most
2 requests at a time, 1 per second and 100 in total. Do not crawl the site or
request every image or `srcset` address.

The portal shows the same receipt under each succeeded publication in **Recent
deploys** on the site overview and in the editor's Publish menu, with the
changed pages, the remaining checks and the published file list.

### Queued builds

While the build or verification step waits for a runner, `build_progress.queue`
says why: `waiting_for_provider` (the provider has not started a runner yet;
`provider_status` is its own status, such as `queued`) or
`waiting_for_other_builds` (other builds in the Organization go first). With
[local builds](../../guides/build-on-your-own-computer/), it can also be
`waiting_for_build_agent` until `fallback_at`, when the cloud engine builds the
step. Its `message` is also the job's `phase`. A queued build is normal: keep polling the
same job and do not trigger another deploy. The step's working time starts when
a runner claims it; only a step no runner claims within 6 hours (`expires_at`)
fails, with `build_queue_timeout`. See
[A queued build that does not start](../../guides/customer-publishing/#a-queued-build-that-does-not-start).

### Partial rendering

From Core 0.2.15, generated publication builds can reuse unchanged HTML. The
optional `job.render_report` records actual `mode` (`full` or `partial`),
`rendered`, `reused`, `total`, `removed` and `reason`. `removed` counts routes in
the available cache that are absent from the current output. This is separate
from `get_publication_impact`, which compares source inputs before the build.

Recorded queries, visited records, references and navigation identify affected
consumers, including after additions and removals. Unchanged addresses are excluded
from the render queue. Missing or invalid cache falls back to full rendering. Both paths produce a complete static
site with regenerated global output. See [Partial builds](../../guides/customer-publishing/#partial-builds)
for engine updates, independent builds and limits. These counts do not measure
provider startup, media processing, upload time or billing savings.

### Build cost

Completed jobs also carry a `cost` object — what the build cost the platform in
server time:

```json
{
  "cost": {
    "currency": "USD",
    "total": 0.00085336,
    "cpu": 0.00077249,
    "memory": 0.00008047,
    "request": 0.0000004,
    "duration_s": 32.187,
    "vcpu": 1,
    "memory_gib": 1,
    "phases": {
      "materializing content": 0.955,
      "building": 17.176,
      "bundling block assets": 0.201,
      "uploading": 6.2
    },
    "output_bytes": 3417900,
    "output_files": 80,
    "estimated": true
  }
}
```

The `phases` breakdown is the useful part when a site starts building slowly —
it tells you which stage is actually consuming the time.

Two caveats worth stating plainly:

- **These are estimates, not billing records.** They're computed from a rate
  card (instance time × allocated vCPU and memory, the way a request-based
  container is billed), not read back from a cloud billing API. Free-tier
  allowances and committed-use discounts are not deducted, so the figures are
  gross and a real invoice comes out lower.
- **Failed builds are costed too.** A build that errors consumes the same
  server time as one that succeeds, so it gets a cost row. A site stuck in a
  build-failure loop should not look free.

Self-hosters can retune the rates — or set them to zero, if you run on hardware
you already pay for — with the `DEPLOY_COST_*` environment variables. See
[Self-Hosting](../../guides/self-hosting/).

## `list_published_files`

Lists the files a publication published, with their path, `kind` (`page`,
`file`, `redirect` or `removed`), `size` and `sha256`, from the file list the
publication recorded before its upload. Nothing requests the live site, so use
it to confirm that everything got there.

```
list_published_files job_id=<id>
list_published_files job_id=<id> changed_only=true kind=page
```

Over the API: `GET /api/v1/sites/{siteId}/deploys/{jobId}/files` with the query
parameters `cursor`, `limit` (1–2000, default 500), `changed_only`, `kind` and
`prefix` (for example `/blog/`). The list is sorted by path; pass `next_cursor`
back as `cursor` until it is `null`. Each file carries `change` (`added`,
`changed`, `unchanged` or `removed`) when the previous publication's list was
available (`compared: true`). `summary` is the job's `published_files` counts.

A job without a list answers 409: `published_files_pending` while the build
runs, `published_files_unavailable` for a dry run, a job that stopped before its
build finished or one published before Core 0.3.132 or in a mode that records no
list, and `published_files_not_compared` for `changed_only` on a first
publication. In the portal, **Show published files** under a publication's
receipt shows the same list, page by page, with **Changed only**.

## `get_preview_link`

Returns a signed preview URL for the current site state — without deploying. Use this to review changes before they go live.

```
Show me a preview of the site.
```

The preview link is valid for 24 hours and renders saved database state, not
the last deploy. Pass `include_working_copy: true` when the reviewer should also
see unsaved drafts; that choice is signed into the link. Anyone holding the link
sees unpublished content, so creating one needs write permission on the site, in
the portal as well as through the API.

A link ends before its expiry when it is revoked (`revoke_preview_link`), when
a share of the site is revoked or lowered, and when an API key is revoked: a
site key ends the links of its site, an Organization key those of every site it
reaches. Apart from `revoke_preview_link`, each of these ends every preview link
of the affected sites; create a new one if you still need it. So does removing
a member or a site member: it ends the links of the sites they could reach.
Giving a member a lower role does not end links.

Where an external access provider decides access, people are removed at the
provider, and Typeroll is not told. A link a person created there (in the
portal, or through their own MCP connection or personal API token) therefore
works only while that person can still open the site: once the provider no
longer gives them access to it, the link stops working within 30 seconds, the
time an access answer is reused. Other people's links are not affected. While
the provider cannot answer, such a link is refused, as a signed-in session is,
and works again afterwards. Links created with an Organization or site API key
or by an app belong to no person and end as described above.

Image addresses a preview already handed out stay valid for at most 60
seconds, so images can take up to a minute longer to stop loading. Links
created by an earlier Core release keep working until they expire, at most 24
hours; those created before Core 0.3.168 name no person, so the check above
does not apply to them.

From Core 0.3.39, navigation between preview pages uses ordinary browser
history. Back and Forward restore the previous scroll position without a
second scripted frame reload. Previews still read current CMS content when
loaded; they do not start a static publication or prepare images.

For a slow preview, inspect `Server-Timing` and `X-Typeroll-Timing-Id` on the
preview document's response in the browser's Network panel. The outer wrapper
and the inner page are separate requests: inspect the inner request with
`frame=1` for rendering time. Timings distinguish route lookup, content inputs,
rendering, media URL resolution, font planning and app-data derivation when
applicable. These steps can overlap; do not add their durations together.
They exclude subsequent image/font downloads and browser rendering. See
[request timing](../pages/#diagnose-a-slow-read-or-save) for storage metrics and
log correlation. Invalid or unauthorized preview requests expose no timings.

Images in the preview are the published ones: prepared AVIF and WebP sizes
with `srcset`, dimensions and the same loading rules (from Core 0.3.33; before,
every page loaded each original file again). The browser keeps them while the
link is valid, up to an hour, so moving between pages does not download them
again. An image the site has not prepared yet shows its original file.

The preview runs in a sandbox without cookies. Its review wrapper (`url`)
keeps the answer to a cookie banner for the rest of the review session: answer
it once and later pages, Back and a reload show no banner (from Core 0.3.33;
before, it returned on every page). "Reject" counts as necessary cookies only.
To answer it in advance, add `&consent=all` to the link: the banner stays
hidden and consented scripts and embeds load. `&consent=necessary` hides the
banner and loads only necessary scripts.
The sandbox itself is unchanged; a widget that needs a first-party origin may
still need a test publication.

Use the preview for content and layout review. Its page is a nested frame with
an opaque origin, served from the portal, so third-party iframes often stay
empty, consent choices, cookies and storage do not persist, analytics cannot be
verified, fonts load from Google, and DOM or computed-style reads from a
reviewing browser are limited. Verify those, and any measured design check, on
the published temporary or test address.

## `get_page_preview`

Returns one page rendered as a single HTML document in the response body
(`rendered_html`) together with its `internal_links`, without deploying. The
output matches the portal's **Preview**: header and footer, settings CSS, block
CSS, block JavaScript, installed Extension components and the cookie-consent
banner are all included. Pass `annotate: true` to tag each block's root element
with its block id and type, and `include_working_copy: true` to include unsaved
drafts. Over REST: `GET /api/v1/sites/{siteId}/pages/{pageId}/preview` with
`?annotate=true` and `?working_copy=true`.

Forms in both kinds of preview run in preview mode: they validate and step
through like the published form and show its success message, but store and
send nothing. See [Forms in previews](../forms/#forms-in-previews).

## `read_site_readiness`

A site-level launch report built from saved content and settings. Run it
before launch and after larger changes, then fix each open item or record why
it stays open. It never blocks a publication and never changes content.

```json
{
  "site_id": "...",
  "checked_at": "2026-11-01T12:00:00.000Z",
  "summary": { "ok": 15, "suggestions": 3, "warnings": 2 },
  "delivery": {
    "status": "failed",
    "message": "The site is not ready to deliver: page_weight failed on the published address. ...",
    "address": "https://www.example.com",
    "measured_at": "2026-11-01T11:40:00.000Z",
    "checks": [
      { "item": "compressed_pages", "status": "passed" },
      { "item": "page_weight", "status": "failed" },
      { "item": "embeds", "status": "passed" }
    ],
    "not_measured_here": [
      "the largest contentful paint (LCP) on a slow phone connection",
      "..."
    ],
    "script": "scripts/typeroll/check_delivery.cjs"
  },
  "items": [
    {
      "id": "share_image",
      "status": "suggestion",
      "message": "No default share image. Pages without their own image fall back to the logo when shared.",
      "fix": "Optional: upload or choose a 1200 × 630 px image, or create one with tr-imagegen, and set it as default_og_image.",
      "guide": "https://typeroll.com/docs/guides/launch-checklist/#share-image"
    }
  ]
}
```

`status` is `ok`, `suggestion` or `warning`. `details` lists up to 20 affected
pages or values, and `links` the portal address to fix each one, when it has one. Pass `version` to check a branch. The same report is
available at `GET /api/v1/sites/{siteId}/readiness` and in the portal on the
site overview.

`delivery` is about the published address, not the saved content. Each
publication of the main version reads the live site once, and the report shows
what it found; reading the report measures nothing again. `failed` or
`not_measured` means that the site does not count as ready to deliver. It never
stops a publication. `passed` means only that what Typeroll can measure passed:
loading time (LCP) on a slow phone connection, which picture file the logo and
the hero use, and Safari's engine (WebKit) need a browser. Run
`scripts/typeroll/check_delivery.cjs` from the
[agent workspace](../../getting-started/agent-workspace/) on the published address for
those.

| Item                                         | Checks                                                                                                                                                                                                  |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `share_image`                                | `default_og_image` is set (a suggestion when missing), and it and page `og_image` values are not SVG, data URLs or narrower than 600 px                                                                 |
| `home_description`                           | The home page at `/` exists and has its own `seo_description`                                                                                                                                           |
| `organization`                               | Organization name and logo for structured data                                                                                                                                                          |
| `same_as`                                    | Profile links in `organization.same_as` or the social settings                                                                                                                                          |
| `favicon`                                    | A favicon is set                                                                                                                                                                                        |
| `analytics_consent`                          | Tracking scripts or Integrations tags run only with the cookie banner; a suggestion when no analytics is set up                                                                                         |
| `analytics_setup`                            | Enabled Analytics: a live, read-only check that Cloudflare has its Web Analytics site enabled for the site's host. Disabled Analytics with event rules: their events are not recorded. Carries a `code` |
| `search_console`                             | A Google verification tag in `scripts_head`. DNS verification is not visible to Typeroll, so this stays a suggestion without one                                                                        |
| `privacy_page`, `contact_page`               | A published privacy page and a contact page or contact details                                                                                                                                          |
| `not_found_page`                             | Always OK: every publication includes a 404 page                                                                                                                                                        |
| `indexable_pages`                            | `sitewide_noindex` is off and more than one page can be indexed                                                                                                                                         |
| `orphan_pages`                               | Indexable pages that no other page, menu, template or listing links to                                                                                                                                  |
| `duplicate_titles`, `duplicate_descriptions` | Titles and descriptions shared by several pages, including pages that fall back to the site description                                                                                                 |
| `heading_h1`                                 | Each indexable page renders exactly one H1, counting the page, its template and the header and footer                                                                                                   |
| `long_descriptions`                          | Descriptions over 160 characters                                                                                                                                                                        |
| `duplicate_fonts`                            | Theme fonts loaded again by custom CSS or `scripts_head`                                                                                                                                                |
| `custom_css_overrides`                       | Custom CSS findings from `lint_design_tokens`: heavy `!important` use, fonts not in the theme, a first-section background image set in CSS, rules on platform block classes                             |
| `ai_crawler_zone_conflict`                   | The Cloudflare zone's AI crawler settings against the site's `ai_crawler_policy`                                                                                                                        |
| `structured_data`                            | Page JSON-LD missing required properties (FAQPage, Article, Product, SoftwareApplication, Event, Recipe, Organization and similar) or with invalid dates or URLs                                        |
| `compressed_pages`                           | Whether the last main publication sends HTML compressed (its `transport_compression` report; the home page, heaviest other page and one stylesheet or script, read once)                                |
| `page_weight`                                | How much HTML a visitor downloads for the home page and the heaviest other page, measured by the last main publication: at most 100 kB each                                                             |
| `embeds`                                     | Whether each embedded address answered the last main publication and lets the website show it (`X-Frame-Options`, `frame-ancestors`, allowed iframe hosts)                                              |

`ai_crawler_zone_conflict` reads the zone's bot settings only through the
organization's existing Cloudflare connection, and only when its token already
has Bot Management Read. Typeroll never asks for that permission for this
check and never changes zone settings. Without access, the item is a
suggestion that explains where to check in the Cloudflare dashboard. Blocking
Training in Cloudflare can also block Googlebot, Bingbot and Applebot, because
Cloudflare applies the strictest rule to crawlers that do several jobs.

## How customer publishing works

1. Typeroll freezes the selected Site Version and its saved content.
2. Generated source is committed to the Site's GitHub repository and version branch.
3. The Organization's selected shared build engine (Cloudflare or GitHub Actions)
   builds with pinned dependencies and the publication's media grants.
4. Finished static files, including referenced public media, go to Cloudflare
   Pages in the Site's Hosting Group account.
5. Typeroll verifies the public deployment before exposing its link.

Published and unlisted pages can be deployed. Draft and review pages are
excluded. Unlisted pages use `noindex`; non-main versions and default-domain
demos also remain out of search indexes. Build times depend on the content,
provider queue, dependencies and media work.

### Publishing again while a publication runs

Publications of a version run one at a time, and at most one waits. A
publication reads the saved content when it starts, so the waiting one includes
everything saved until the running one has finished. A further request, from the
portal, MCP, a schedule or a workflow, joins it:

- `waiting_for_job_id`: the running publication this one waits for;
- `joined: true`: the returned `job_id` already waited. `job.joined_by` lists who
  joined.

The waiting publication starts as soon as the running one has succeeded or
failed. In the portal, **Publish later changes too** adds it. A person who may
publish only some content types is checked again when it starts: if somebody
saved other changes meanwhile, it fails with `publication_outside_content_types`
and publishes nothing. Dry runs never join a publication.

### One publication at a time per Organization

All Sites in an Organization share one build engine, and its runners take the
oldest task in the Organization. Publish one Site at a time: start the next
publication when the previous job has `succeeded` or `failed` and
`read_organization_build_engine` shows no `active_jobs`. Scripts read the same
status with an organization API key from `GET /api/v1/publishing/builds`; each
active job lists its `job_id` (a deploy id, or `media-…` for image preparation),
`site_id`, `kind` and `status`. A publication stays listed with status
`publishing` after its build, while its files upload and the public deployment
is verified, until its deploy reaches `succeeded` or `failed`. A domain switch
that is built and verified and only waits for DNS approval is listed under
`awaiting_approval` instead: it uses no build capacity and has released its
site's publishing lock, so other Sites may publish while it waits. Concurrent
publications at best queue; up to Core 0.2.132 they could fail each other with
`build_result_missing`. That code means the build engine stopped without
reporting a result: a runner never ran the task, and the content did not cause
it. Publish again once the engine is idle. `retry_deploy_verification` does not
apply to it, nor to other build failures; it only retries public verification
of an already-served publication.

Reported server-cost estimates cover only the publisher's own work in the
portal's runtime; they are not the customer's Cloudflare or GitHub invoice.

## Deploy URLs

New customer-publishing sites use the assigned Hosting Group's site address base
or their configured custom domain. They do not receive a permanent Typeroll
subdomain. The `main` version uses the live branch. For review, use
`get_preview_link` or **Share a preview** on the Site overview. These render
the selected version without a build.

When you deploy another CMS version to customer-owned Cloudflare Pages, it
shares one static preview address with the other versions of the Site. When a
replacement is verified, Typeroll removes older unaliased builds from the
shared preview branch. If Cloudflare defers cleanup, Typeroll tries again on
a later successful build. Older version-specific addresses can still serve
builds published before this behavior was introduced.

A saved **Published** status is not a live-link guarantee. Wait for the job's
public availability verification. Use [Publishing](../../guides/customer-publishing/)
for setup and [Website and media domains](../../publishing/domains/) for domain changes.

Core 0.2.16 public probes do not require immediate deletion of retired versioned
Extension or hashed Astro CSS/JavaScript bundles, which Cloudflare may retain.
The exact candidate still checks their absence. Removed Pages/media and all
current files remain verified. See [verification and retired bundles](../../guides/customer-publishing/#verification-and-retired-static-bundles).

## `retry_publication_upload`

From **Core 0.3.132**, uploads a failed publication's built site again without
building it. It applies only when `job.failure.retry.action` is
`retry_publication_upload`: the build finished and passed validation, the build
engine (with the `upload_retry` capability) kept the checked output in the
Organization's private build storage, and the upload stopped before the
deployment existed.

The retry keeps the same job ID, publication ID, Git commit, frozen content and
validation result. The build engine downloads the kept parts, checks every file
against the recorded index and tree digest, skips parts the host already holds
and uploads the rest; nothing is rendered and no media is prepared again. A
file that does not match fails the job with
`artifact_upload_artifact_mismatch` instead of being uploaded. Poll
`get_deploy_status` for the same job; `build_progress.upload_recovery` shows
`parts`, `uploaded_parts` and `uploading_again`. To find such a job,
`list_deploys` (`GET /api/v1/sites/{siteId}/deploys`) carries the same
`upload_recovery` on each failed publication whose built site is kept, so the
number of parts that already arrived shows without reading each job. The field
is additive and absent on every other job.

`list_deploys` answers the jobs newest first, in pages: 10 at a time unless
`limit` (1–50) says otherwise, with `total` and `next_cursor`. Pass
`next_cursor` back as `cursor` for older jobs; it is `null` on the last page.

Each job is a summary. The lists of publication check
findings (`seo_report.errors`, `seo_report.warnings`), `link_warnings`,
`changed_pages.pages` and the publication's bookkeeping (`git_publication`)
are left out; their counts stay (`error_count`,
`warning_count`, `link_warnings_total` and the totals in `changed_pages`),
and `details_omitted` names what was left out of that job. Read one job whole
with `get_deploy_status`, or pass `full: true` (`?full=true`) to get every
job of the page whole, which is large on a big site.

`triggered_by` says who started a publication: the email of a person who
published in the portal, `scheduled-publish`, or `api-key:` followed by the
public prefix of the key or connection (never the secret). When that
connection is a person's own, `triggered_by_name` carries their name, or
their email when no name is set; the portal shows it as "Anna Andersson,
through the API". A key that belongs to no person has no
`triggered_by_name`.

In the portal the same retry is **Retry upload** on the site overview, in Recent
deploys and in the editor's Publish menu, for people who may publish.

```json
{ "job_id": "deployment-id", "version": "main" }
```

The equivalent authenticated API call is
`POST /api/v1/sites/{siteId}/deploy?version=main` with
`{ "retry_upload_job_id": "deployment-id" }`. Do not combine it with `dry_run` or
`retry_verification_job_id`. Requesting it again while the upload retry runs
returns the same job. It needs the `publish` capability, like
`trigger_deploy`.

It is refused with 409 `upload_retry_unavailable` when the build did not stop in
the upload, the kept site was deleted (after a newer publication of the same
Site version started, or after six days), or a newer publication of the version
exists, and with `upload_retry_engine_changed` when the Organization's build
engine changed since the failed run. Publish again in those cases.

Typeroll already retries such an upload automatically at most twice per
publication, within its attempt limit, so call this tool only for a job that
has failed. See
[An upload that stopped](../../guides/customer-publishing/#an-upload-that-stopped-retry-without-building).

## `retry_deploy_verification`

From **Core 0.3.43 / MCP 0.45.146**, retry also accepts verification runner start/queue failures
(`shared_runner_start_failed`, `github_build_attempts_exhausted`,
`build_queue_timeout`, `shared_build_timeout`, `build_connection_lost`, and
`verification_static_verification_pending`) when the artifact build completed
and its exact deployment is still served. Missing candidate checks run again;
source generation, uploads and DNS changes do not. `job.serving` distinguishes
`live_unverified`, `verified`, `different_publication` and `unavailable`, with
expected/observed IDs and a timestamp. `get_deploy_status` with
`include_provider: true` refreshes the public observation on demand.

From Core 0.2.39 / MCP 0.45.32, an admin can retry public verification of a
customer publication that timed out **after** its build and candidate checks
finished and its files reached the public host. In the site overview, choose
**Retry verification** beside the failed deployment. The server rejects
incomplete builds, newer deployments for the same version, changed hosting and
unrelated failure types. Correct the reported technical problem first.

The retry keeps the same job ID, saved source, Git commit and artifact. It checks
the real public marker and files, then updates CMS publication status only if
those checks pass. It does not rebuild pages, upload, change DNS or publish later edits.
Poll `get_deploy_status` for the same job after requesting the retry.

```json
{ "job_id": "deployment-id", "version": "main" }
```

The equivalent authenticated API call is
`POST /api/v1/sites/{siteId}/deploy?version=main` with
`{ "retry_verification_job_id": "deployment-id" }`. Do not combine it with
`dry_run`. Requesting another retry while the same verification is running
returns the existing job; it does not start another verification chain.

### Recovering stale hosting cache

Retry also accepts
`publication_cache_refresh_required`, `publication_cache_refresh_external` and
`publication_cache_refresh_failed`. These describe a completed, already-served
build whose normal public URL still returns old bytes. Inspect `static_probe`
and `cache_recovery` in `get_deploy_status`; do not start a new build.

A domain preparation checks the files at the current address before it offers
the switch, the same way as a normal publication. Traffic and DNS stay unchanged.

**Core 0.2.157:** when a check finds an old file, Typeroll refreshes the cache for
that one path on that site's own hostname, observes it about a minute, and makes
at most three such refreshes per publication. It never refreshes another host
or a whole Cloudflare zone, and retry no longer accepts `approve_cache_zone_id`
(it is refused with `publication_cache_zone_refresh_retired`).

Cloudflare Pages keeps its own cache, keyed by the public URL, above your zone.
Zone purges of any scope cannot clear it, so a file removed from a publication
can keep answering at some Cloudflare locations until its cache lifetime ends.
Three cases follow:

- **A removed file whose name carries its content hash** (`/_assets/…-<hash>.ext`
  or `/media/<hash>-name.ext`) passes when the served bytes have exactly that
  hash and the same URL with a fresh cache key returns 404, which proves the
  deployment no longer contains it. The job lists such files in
  `retained_immutable` and `warnings`; no page shows changed content.
- **From Core 0.3.55, a removed public URL with proven Pages cache retention**
  is reported in `pages_cache_retention` and `warnings` after the exact static
  candidate has passed verification. Cache evidence and an uncached 404 are
  required. The job may succeed as **Published with a cache warning**, retaining
  the actual public 200 and uncached 404. This does not confirm immediate public
  removal; Pages documents retention for up to one week. Do not rebuild or wait
  for provider support for this known state. Current public files, candidate
  checks, unknown responses and redirects remain strict.
- **From Core 0.3.147, a removed page's address** is forwarded for 8 days to the
  nearest published page above it, so an old copy in the Pages cache is not
  shown. See [after a page is removed](../redirects/#after-a-page-is-removed).
- **Anything else** that stays stale ends with `publication_cache_refresh_failed`.
  `cache_recovery.layer` says where: `upstream_cache` (the deployment is correct
  and a cache above the zone holds the old response), `origin` (the deployment
  itself still serves it) or `unknown`. `cache_recovery.cf_ray` identifies the
  observed response. Retry verification of the same job later; do not rebuild.

### Build cache forecast and diagnostics (Core 0.3.53)

`get_publication_impact.build_forecast` reports `mode: full | automatic | unknown`,
fixed `reasons`, cache state and optional `stored_bytes`. `automatic` means a
compatible cache is available; it is not a guarantee of fewer rendered routes.
`reuse_verified` remains false until the actual build checks dependencies.

`job.render_report.cache` reports read/save state, encoding, stored/decoded bytes,
retained/omitted routes and invalidations. Updated engines add `transfer`,
`transfer_reason` and `storage` states. Missing optional diagnostics mean an
older engine or renderer, not a successful cache save. Gzip caches remain scoped
to the Site and Version, bounded to 32 MiB stored and 128 MiB decoded. Large
sites retain a useful subset; missing routes render normally. Required output
and publication verification are unchanged.

From Core 0.3.62, `get_deploy_status({ job_id, diagnostics: true })` requests
numeric performance diagnostics. The equivalent REST query is
`GET /api/v1/sites/{site}/deploys/{job}?diagnostics=1`. Updated organization
engines send `job.build_report` with measured runner phases in milliseconds
(`source`, `sandbox`, `dependencies`, `media`, `extension_assets`, `rendering`,
`artifact`) and media materialization/rendering time plus reused file/byte counts.
Provider startup and subsequent public verification are outside runner timings.
For completed older Cloudflare builds, the explicit diagnostics request can
recover their existing media measurements from the provider result once, marked
`source: provider_log`. Missing phases are unmeasured, not zero. No raw log,
credential, new build or background monitoring is involved; an unavailable
diagnostic never changes a successful publication's status.
