# Organization build execution

Source storage, build execution and static hosting are separate responsibilities.
The accepted Cloudflare design uses one generated runner repository and one
Workers Builds project per organization. Sites retain independent repositories
and version branches. Hosting Groups receive static artifacts and do not need
the organization's GitHub installation.

## Current implementation status

The shared executor is connected to the existing frozen customer publication
pipeline. Setup provisions the organization repository, disables automatic Git
build triggers, installs the pinned executor and checks isolated execution plus
private artifact transfer before enabling new shared publications. Existing
in-flight native Pages jobs retain their original backend.

Release qualification must additionally exercise real Astro publications,
media and version branches in the selected Hosting Groups. The initial setup
check verifies the executor and transport; it does not measure a 50-page build
or claim that every customer extension has been exercised.

## Setup and permissions

Open **Publishing → Builds → Finish build setup** to prepare the engine.
**Refresh status** reads the current permission and verification status. This checks the existing
organization Cloudflare account for Workers Scripts and Workers Builds access.
When permission is missing, select **Approve build permissions**, approve the
requested access in Cloudflare, return to Publishing and check again. This uses
the existing connection and preserves its R2 credentials and hosting identity.
No GitHub reinstallation or Hosting Group reconnection is required for this step.

Self-hosted operators must register the following optional scopes on their
Cloudflare OAuth client before offering build consent:

- `workers-scripts.read`
- `workers-scripts.write`
- `workers-ci.read`
- `workers-ci.write`

The application requests them only for organization build consent, not for
ordinary Hosting Group connections. Later organization reconnections preserve
previously granted build scopes. OAuth consent does not automatically create
a Workers Builds deployment token. If no token exists, the access check reports
that requirement separately.

### First build token

When the organization build project exists and the token is missing, Builds
shows **One-time setup in Cloudflare**, an account-specific **Open Cloudflare
setup** link and the **In Cloudflare** steps. The instructions name
the build account, Worker and generated repository. They describe **Settings →
Builds → Connect**, branch `main`, build command `npm run build`, deploy command
`npm run qualify:artifact`, and **API token → Create new token**. Both commands
can be copied. Before Typeroll installs runner authentication, these commands finish with a
setup-pending notice. They do not publish a customer site. An already connected project can use **Settings → Builds
→ API token** directly.

After saving in Cloudflare, returning to the Typeroll tab checks the setup.
**I’ve finished — check again** also performs that check and displays a persistent
text result. If no token is found, the instructions remain available. If one is
found, the card moves on to **Finish build setup**; finding a token never
marks the engine ready on its own. The token value stays in Cloudflare.
OAuth reconnection and tokens in individual Hosting Groups are not required.

If the expected Worker is missing, **Prepare build project** creates the generated
private repository and a Worker anchor with public URLs disabled. After the first
build token exists, select **Finish build setup** to complete setup. Typeroll configures
the trigger and secret, dispatches a verification build and updates the card
automatically. **Update build engine** installs the current pinned executor;
updates wait until current queued or running builds finish.

With `build_selection.auto_update`, a publication updates an outdated engine
itself just before it enqueues its build (`builds/auto-update.ts`), and once
more after a build failure that `engineUpdateFixes` recognizes. Every update
snapshots the ready engine in `previous`; if setup or verification fails,
`engine-restore.ts` puts it back: on Cloudflare by restoring the trigger's
runner token (builds are dispatched at the pinned old commit), on GitHub by
moving `main` back to the old runner commit. Nothing runs in the background:
the update is a step of a publication and its result is on that job.
The executor probes the sandbox mounts in `sandboxFeatures` and falls back per
mount; add a mount there, with a fallback that keeps the isolation guarantees,
when a provider starts refusing another one.

Cloudflare currently does not expose `API Tokens Write` in its OAuth scope
catalog. Its build-token creation endpoint registers an existing API token
secret/ID. Do not substitute an expiring OAuth access token. See
[Cloudflare build tokens](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#api-token)
and [token creation via API](https://developers.cloudflare.com/fundamentals/api/how-to/create-via-api/).

## API and MCP

Organization API keys can read `GET /api/v1/publishing/builds` and check access
with `POST /api/v1/publishing/builds`, JSON body `{ "revision": "<current revision>" }`.
Pass `"action": "setup"` with the current revision to provision or update the
engine. Site keys are rejected. Requests cannot select another organization through their
body. Responses contain safe status and numeric provider diagnostics, never
provider tokens. Reads and writes disable response caching.

Each engine in `engines`, and the selected one at the top level, carries
`update_available` (boolean) and `update_reason`: `engine_source_changed` when
a ready engine runs older generated code than this Core installs (publishing
still works), `capability_missing` when it lacks a capability this Core requires
(the engine then also reads `state: "setup_required"` with issue
`build_engine_update_required`), or `null`. Both come from `engineUpdateReason`
in `builds/selection.ts`, which `engineOutdated` uses when a publication decides
whether to update the engine, so the read and the publication agree. With
`selection.auto_update` on, the next publication applies either update first.
The Builds card shows the same as **Build engine update available**.

MCP exposes `read_organization_build_engine` and
`check_organization_build_access` and `setup_organization_build_engine`. None requires an existing site.

## Frozen build and lease contracts

Protocol 1 pins the organization, site, version, job, publication hash, exact Git
commit, branch, source hash and Node version. Source packages contain text files;
image inputs must use separate scoped grants. Artifacts contain bounded static
files with per-file hashes and the matching publication marker. Reject source
or artifact corruption, path traversal, duplicate output paths and dynamic
Worker/Functions output before deployment.

Each organization queue uses the existing datastore's atomic conditional writes.
Concurrent claims acquire distinct jobs, expire after 90 seconds without a
heartbeat, and stop retrying after three attempts or the 45-minute job deadline.
Each attempt gets its own token and artifact path. Completion revokes the token;
cancellation and reassignment reject stale completion. Runner endpoints use separate organization and attempt tokens, never browser
cookies or public API keys. A cancelled publication cannot renew its attempt or
obtain an upload grant. Upload grants are issued on demand after rendering.

### Render time budget and batched rendering

A build runs inside a provider run with a hard limit: Workers Builds stops
every build after 20 minutes on Free and Paid plans
(<https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/>),
the generated GitHub workflow sets `timeout-minutes: 15`, and a local build
agent has none. `build-budget.mjs` (shipped next to `executor.mjs`) holds these
limits; `executeBuild` takes `options.runLimit` and otherwise uses the agent
limit in the agent container and Workers Builds' elsewhere. The run's safe end
is counted from the executor process's start minus the provider's startup.

The render step's timeout is the time until the earlier of the step deadline
and the run's safe end, less a three-minute reserve for the artifact, plus 30
seconds. The absolute render deadline reaches the frozen renderer as
`TYPEROLL_BUILD_RENDER_DEADLINE`; it gives Astro that deadline less a reserve
for postprocessing and validation sized by page count, and caps validation by
it. Without the variable the renderer keeps its 10- and 20-minute limits. The
renderer prints `TYPEROLL_BUILD_FAILURE {step, outcome, elapsed_ms, limit_ms,
status, signal, error}` when Astro or validation fails; `runStep` maps the
outcomes timeout, killed and out_of_memory to `build_render_*` /
`build_validation_*`, and V8 heap exhaustion to `build_out_of_memory`.

Before rendering the executor plans with `planRender`: pages times the rate the
site's last completed build measured (sent as `render_rate` with the claim),
else 400 ms a page. `render` fits this run. `batch` renders a portion
(`TYPEROLL_RENDER_PORTION`, frozen renderers from Core 0.3.130): the renderer
renders the first N changed routes, defers the rest without emitting them,
saves the render cache and stops before postprocessing. The executor uploads
that cache with the `render-cache-upload` grant and calls `render-checkpoint`
(`mode: portion`, cache hash, rendered, remaining, routes); the coordinator
stores it on the task as `render_checkpoint`, never as the site's baseline,
and queues the step like a media checkpoint (lease revoked, a planned
continuation that raises the attempt limit, deadline extended to at least 45
minutes ahead within 6 hours of creation). The next claim gets that checkpoint
as `render_cache` with `render_progress`; when the rest fits its portion the
renderer completes, so the output equals a single full build. A portion that
leaves no fewer routes turns batching off (`render_batching: false`), as does
the 20th continuation. `checkpoint` (`mode: restart`, at most once, media
complete) gives rendering to a fresh run when too little time is left;
`over_budget` logs a `TYPEROLL_BUILD_BUDGET` warning and renders. Runners send
`render_checkpoint: true` with the claim; the coordinator answers
`render_checkpoint_supported` only then, and older coordinators answer the new
action with 404, which the executor treats as "render in this run". Protocol 1
is unchanged.

From Core 0.3.146 a run goes on by itself after a portion (`renderPortions` in
`executor.mjs`), for a coordinator that answers the claim with
`render_save_supported`. `planNextPortion` uses only the rate this run just
measured (`rate_source: this_run`), never an earlier publication's: it continues
when the rest fits the time left with the usual margin, or at least 100 routes
do. The cache is then uploaded to an object named by its digest
(`render-checkpoint-<sha256>.json`, `checkpoint_sha256` in the grant request) and
recorded with `render-checkpoint` `mode: saved`: the lease stays, no continuation
is counted and the deadline is extended as for a handover. A portion that cannot
be saved does not stop the run. Otherwise the run hands over with `mode: portion`
as before. A run that loses its connection after it saved a portion is queued
again from there (`renderResume`), within the attempt limit; a portion that runs
out of time keeps the saved ones. An engine never continues from a checkpoint a
local build agent saved; it starts from the site's baseline.

From Core 0.3.131 the plan keeps a margin. The rate is a whole-render-step
rate and Astro gets the render deadline less `postRenderReserveMs(pages)`, so
`render` needs `estimate × 1.25 + postRenderReserveMs(pages) ≤ available`
(`required_ms` in the plan); a portion is `(available − post reserve) /
(rate × 1.25)` routes, also in batched runs. `renderRate` uses a measured rate
as it is only when it measured a full render of at least 80 % of the current
pages (`render_rate.routes`, sent from Core 0.3.131), scaled up by pages /
measured routes when the site grew; a partial render, a smaller site or a
measurement without routes plans with `max(measured, 400 ms)`. The fresh-run
overhead in the plan is what this run spent before rendering, less media
preparation. `buildTimeBudget` (dry run, publication plan) subtracts
`pre_render_ms` from the run: 2 minutes plus 50 ms for each prepared media
file, or the last completed build's measured preparation
(`measuredPreRenderMs`) when longer, and `fits` uses the same margin.

A render that ran out of time (`build_render_timeout` or
`build_validation_timeout` in the rendering stage) on an engine that claimed
with `render_checkpoint` is queued again instead of failing
(`renderTimeoutRetry` in `queue.ts`): the task records
`render_batching_forced`, `render_timeouts` and `render_rate_floor` (twice the
rate the failed run planned with), and extends its deadline like a
checkpoint. Later claims send `render_progress` even before the first
checkpoint, which makes engines from Core 0.3.130 render a portion, and
`render_rate: { ms_per_page: floor, mode: 'full', after_timeout: true }`, so
each portion is about half of the one that ran out of time. Forcing happens
once; a forced run that still rendered everything, a step whose batching was
turned off, the third timeout or the attempt limit fail as before. The
coordinator also reads `TYPEROLL_BUILD_FAILURE` from the diagnostic of older
engines that report `build_process_exit_1` (`rendererFailureCode`), whose
failure message asks for an engine update. `build_progress.render_recovery`
reports the retry.

### Upload retries without building

From Core 0.3.132 an engine that claims with `upload_retry` keeps a
publication's checked output until its direct upload succeeded, so a stopped
upload is repeated without rendering (`direct-upload.mjs`, `queue.ts`
`uploadRetry`, `upload-artifact.ts`). The claim says `upload_retry_supported`
for a direct-upload publication; older engines never see it and upload as
before.

- **Keep.** After the output check, `retainUploadArtifact` rereads every file
  (regular, single link, size and SHA-256 equal to the checked description,
  else `upload_artifact_changed`) and writes one artifact part per upload run
  (`planUploadChunks`, at most 120 MiB and 64 parts) plus `index.json` to
  `builds/{org}/tasks/{key}/{lease}/upload/` with grants from the
  `upload-artifact` action. The index binds the build identity, the validation
  report (`seo_report`, with the frozen source and configuration digests), the
  tree digest (`outputDigest` of new plus reused files), the marker and each
  part's names, bytes and SHA-256.
- **Prove.** `upload-checkpoint` with `mode: 'artifact'` reads the index,
  checks its SHA-256, runs `validateUploadArtifactIndex` against the claimed
  identity and the task's frozen source and configuration digests (the
  validation must have passed, the marker must carry the publication ID, the
  parts must cover every non-control file once), checks each part's stored
  size, then records `upload_artifact` on the task once and points the Site
  version's `build_upload_artifacts` document at it. Only then does the engine
  upload. A part the host accepted is recorded with its Pages manifest
  (`mode: 'part'`). Keeping is optional: if it fails the engine logs
  `TYPEROLL_UPLOAD_ARTIFACT not retained` and uploads as before.
- **Retry.** A `fail` in the artifact stage with a transient upload code
  (`UPLOAD_RETRY_CODES`), or a lease that expired in that stage, requeues the
  task with `upload_retry_pending` at most twice (`MAX_UPLOAD_RETRIES`), within
  the attempt limit and six days of recording. `retry_publication_upload`
  (`POST …/deploy` with `retry_upload_job_id`) requeues a failed publication
  the same way when the engine revision is unchanged and no newer publication
  of the version exists. The claim then carries `upload_retry` (index and tree
  digests, part digests, recorded parts) and the engine skips source, media
  and rendering: `uploadRetainedArtifact` verifies the index digest, the
  recorded part digests and the tree, skips recorded parts whose hashes Pages
  reports present (`check-missing`), downloads and verifies every other part
  file by file against the index, uploads it and records it. `complete` must
  report the recorded tree digest. Any mismatch fails with
  `upload_artifact_mismatch`, which is not retried.
- **Delete.** `complete` deletes the parts, manifests and index through the
  batched `DeleteObjects` path and clears the record. Queuing a newer
  publication of the same Site version, or recording its artifact, deletes the
  older one unless its step is still queued or running. The seven-day lifecycle
  on task objects removes anything missed.

Resume works per part: Wrangler already skips individual files whose content
hash Pages holds, so the coordinator only needs to remember which parts
completed. `build_progress.upload_recovery` and `job.failure.retry`
(`{ without_build, action, rest, body, scope }`) report the state; the job
lists (`GET /api/v1/sites/{siteId}/deploys`, MCP `list_deploys`, and the
portal's `GET /api/sites/{siteId}/deploy`) carry `upload_recovery` on a failed
publication with a kept built site.

## Isolation, storage and static hosting

The Linux x64 supervisor pins Node and a SHA-256-verified Bubblewrap package.
Source executes as an unprivileged user in separate user, mount, PID and network
namespaces with a read-only root, a synthetic user/group database, cleared environment and no provider tokens or
Docker socket. Dependency installation disables lifecycle scripts. The media
preparation stage receives only publication-scoped object grants. Rendering has
no network. Bundled Extension scripts and styles are fetched through the frozen
renderer’s URL and SHA-256 guards in a separate credential-free preparation
stage, then served from an exact-URL local cache during rendering. Recorded DNS
answers let the frozen URL validator run offline without authorizing new
destinations. A trusted adapter lets older frozen renderers reuse prepared media
without altering files covered by their source manifest.

The existing private originals bucket stores build packages separately from
published media. Public bucket domains are rechecked before granting access.
Inputs and attempt artifacts expire after seven days; previous output manifests
remain available to verify removed URLs in later publications. Retention setup
preserves unrelated lifecycle rules.

Only the Typeroll coordinator uses the selected Hosting Group credential for the
official static Pages uploader. The executor receives no hosting token. Existing
matching Git-connected Pages projects have automatic builds disabled before
source pushes. Each publication retains its exact Git commit and version branch.
The immutable deployment and public hosts must pass publication-marker and
actual-file byte checks; removed routes must return 404 on the exact candidate,
or a redirect. From Core 0.3.147 each removed page address gets a temporary
redirect to the nearest published page above it for 8 days
(`removed-page-redirects.ts`), because Cloudflare applies `_redirects` before it
looks for a file and can otherwise serve the old copy for up to a week.
From Core 0.3.146 the engine checks every entry at the candidate only on the
first publication and when the account, project, website host or domain revision
changed (`customerVerificationPlan`). Otherwise it checks the changes, as a
sample of about 100 when there are more (`sampleStaticChecks`), always with the
coordinator's public probes and every route a `_redirects` rule captures.
From Core 0.3.55, a verified static Pages candidate plus cache evidence and an
uncached 404 permits a removed public URL's cached 200 as a non-blocking
`pages_cache_retention` warning. It never claims immediate public removal.
Current public-file mismatches, missing candidate proof and unknown responses
remain blocking; a fresh marker alone cannot establish correct content.

Uncertain Cloudflare dispatch responses are reconciled against build history.
They do not cause an immediate second billable dispatch. No engine is enabled
solely because permission checks or the first token setup succeeded.

Engines whose configuration records `claim_wait` (set up from this Core on)
can be started ahead of a publication. `prewarmBuildRunner` in `builds/jobs.ts`
dispatches one runner when the organization has no queued or running step and no
unconsumed prewarm, recording the intent in
`publishing_private/build_runner_prewarm` before the provider call; a lost
response is never repeated. While that record is fresh (`CLAIM_WAIT_MS`, 75 s)
the claim endpoint answers `{ pending: true }` to runners that send
`claim_wait: true`, and they ask again every 2.5 s, within the per-organization
claim limit. The first dispatch of the next step consumes the record once
(`PREWARM_ADOPT_MS`, 60 s) and adopts its build as `dispatch_id` without
counting an attempt; provider-status polling and redispatch after `stopped`
apply unchanged. The runner authenticates as the organization and claims only
its steps. Older engines never get `pending` and exit idle at once.

The trigger command `[ -f uploader-install.mjs ] || npm ci … && npm run build`
starts a runner source that installs its own locked uploader at once; the
executor runs the same `npm ci --ignore-scripts` in the background and awaits
it before the first uploader use, retrying once. Any other runner commit, such
as an older engine restored after a failed update, still installs first.

## Public availability checks

Publishing verifies actual static response bytes and records the outcome for
deleted routes before exposing the new live URL. Small publications are checked in bounded concurrent batches
within one observation; larger publications resume persisted progress. A skipped
Pages Git trigger is not an uploaded deployment when migrating an existing project.

When a process still reports a newly created hostname as missing, the availability
check can resolve public IPv4 records through Cloudflare DNS over HTTPS and pin
its HTTPS connection to those validated addresses. Private addresses, certificate
failures and redirects to other origins remain rejected. This does not replace
customer DNS configuration or weaken the output checks.
