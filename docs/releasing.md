# Releasing Typeroll OSS

Status: normative for maintainers of `Typeroll/typeroll`

Public `main` is the only OSS release source. A push starts `Tests`; a successful
run starts `.github/workflows/publish-mcp.yml`, which owns the complete release
train. Do not push `core-v*` or `mcp-v*` tags manually.

## Version the candidate

Run `npm run release:bump` once the candidate's changes are complete. It reads
`npm run release:plan`, bumps Core and/or MCP by a patch (or to `--core` /
`--mcp`), keeps every version literal and the lockfile in lockstep, aligns Core
with a newer render version, and prints the passing plan. `--dry-run` shows the
change first.

- Core changes when portal, Forms, shared runtime, renderer, hosted MCP, or
  self-host behavior changes.
- MCP changes when the standalone MCP package or its shared contract changes.
- Documentation-only changes need no package version bump.

Install dependencies once and run focused checks during development. For broad
changes, release infrastructure or unresolved risk, run the complete local gate:

```bash
npm ci
git fetch origin --tags
node scripts/oss-release-check.mjs
```

Refresh release tags before the local check so it sees the same published
versions as CI. Shared contract changes require a new MCP version; changing only
`packages/shared/src/release.ts` does not change the standalone MCP package.

This is the same fail-fast check run by `Tests`: release planning, dependency
audit, documentation schema and Astro checks, formatting, type checking, tests,
and all workspace builds. The release plan includes committed, staged,
unstaged, and new files. It fails when product files changed after an existing
tag without the corresponding version bump.

### Upgrade from earlier releases

`scripts/publication-upgrade-check.mjs` runs after the tests. Media preparation
leaves variants and receipts in each customer's R2 bucket, and every later
release must read them. For the three newest earlier `core-v*` tags, the check
prepares and publishes a small media library with that release's media code and
its own locked `sharp` and S3 client (installed into a temporary cache when they
differ), then publishes the same library with this source. It fails when the
upgrade cannot publish, when a published file changes bytes, or when media is
prepared again under the same `MEDIA_RECIPE_VERSION`. A deliberate recipe change
bumps that version; it is then prepared again under new keys and still passes.
The library is prepared twice: as a legacy publication (recipe `v2`) and, for a
release that has it, with recipe `v3`. The `v3` library has a site logo
(`logo_source`), so the logo variants (logo recipe `l1`) are prepared, read
back from their receipt and published as well; the check fails when this source
publishes no logo variants for it, and when it writes them again after a release
that already wrote them. A release older than the logo recipe never wrote them,
so this source writing them once is expected. The same holds for the mid
variant (mid recipe `m1`, Core 0.3.179): the wide image of the library must get
its 768 pixel copies, no narrower image may, and they are written once. Core 0.2.72 would have failed it: the sharp 0.35.5 update rejected every receipt
0.2.71 had written. Check a specific release with `--from core-v0.2.71`. The
check needs the tags and network access to install an earlier release's runtime.

## Parallel publication

After the exact `main` commit passes `Tests`, the release workflow runs these
steps:

1. verify the exact qualified documentation artifact, then validate versions,
   tags, and changed product scopes;
2. in parallel, build the Core Worker bundle from the commit the Core tag names,
   verify its release contract and that the packed bundle serves its release
   identity in local workerd, attest its build provenance, verify that
   attestation as Cloud does, then create the `core-vX.Y.Z` Git tag and attach
   the bundle and its descriptor to the Core GitHub release;
3. in the same parallel phase, build and inspect MCP, publish with npm Trusted
   Publishing, verify npm, then create `mcp-vX.Y.Z`; a following job lists the
   new version in the MCP Registry;
4. in the same parallel phase, deploy the already built documentation from the
   exact source commit;
5. after Core and MCP succeed, build the deterministic, versioned agent plugin
   ZIPs and receipt, add missing assets to the Core release, and verify the
   downloaded bytes; existing assets must match and are never replaced;
6. after Core, MCP, docs and verified plugin assets succeed, upload
   `oss-upstream.lock.json`, containing the exact Core source commit, the
   Worker bundle digest and descriptor, Core/MCP versions, schema range,
   template capabilities, Extension protocol/runtime versions and the operator
   API and site hosting contract versions.

The publishing jobs do not repeat the complete audit, type, unit, integration,
and workspace-build gate that the exact SHA already passed in `Tests`. They keep
their artifact-specific proofs: Core version, Worker bundle contract and local
workerd checks, MCP package build and dry-run inspection, and documentation
artifact integrity.

An already released unchanged Core or MCP version is verified and reused.

### Core Worker bundle

Core ships as one Worker bundle, `typeroll-core-X.Y.Z-workers.tar.gz`, with a
descriptor `typeroll-core-X.Y.Z-workers.json`. `scripts/release-worker-bundle.mjs`
packs the `@astrojs/cloudflare` build of `packages/portal` reproducibly together
with a `release.json` contract: the build commit (`source_sha`), build identity
(lockfile hash, Node and Wrangler versions, build root), Worker contract, roles
and a hash inventory of every file. Forms deploys the same bundle as a second
script with `SERVICE_ROLE=forms`. Cloud pins the bundle's SHA-256 from the
manifest and verifies its attestation before `wrangler versions upload`.

The bundle is built from `core_source_sha`: the release source itself, or the
commit the existing Core tag names when only MCP or documentation changed. A
published bundle is immutable. When the Core release already carries both the
tarball and its descriptor, a rerun downloads them, verifies them against the
Core source commit and tag, and never rebuilds or replaces them. A release that
carries only one of the two, or whose state cannot be read, stops the run.
`Tests` builds no Core bundle and creates no tag, and no container image is
published.

### Build provenance

`actions/attest-build-provenance` signs SLSA v1 provenance for the tarball digest
with the job's GitHub OIDC identity. Before the Core tag is created, the job
verifies it exactly as Cloud does:

```sh
gh attestation verify typeroll-core-X.Y.Z-workers.tar.gz --repo Typeroll/typeroll \
  --signer-workflow Typeroll/typeroll/.github/workflows/publish-mcp.yml \
  --source-ref refs/heads/main --predicate-type https://slsa.dev/provenance/v1 \
  --deny-self-hosted-runners
```

GitHub fills the provenance's source fields from the job's OIDC token, so they
name the commit of the release run, `GITHUB_SHA`, and the workflow cannot set
them. For a release started by `workflow_run`, `GITHUB_SHA` is the latest `main`
commit when the release run was triggered, not the `Tests` run's `head_sha`;
when only MCP or documentation changed, it is also not the earlier commit the
Core tag names. The provenance commit can therefore be newer than the commit the
bundle was built from. The build commit is `source_sha` in the bundle's
`release.json`, which the attested digest covers; the descriptor and the
manifest's `source_commit` repeat it. Before attesting, the job checks that
`CORE_SOURCE_SHA` is an ancestor of `GITHUB_SHA`, so the provenance commit always
contains the build commit. Read the build commit from the verified bundle's
`release.json`, not from the provenance, and do not pass the Core source commit
to `gh attestation verify --source-digest`.

### Token permissions and install scripts

`publish-mcp.yml` has no default token permissions; each job requests only what
its steps use:

| Job | Permissions | Used for |
| --- | --- | --- |
| Validate release plan | `contents: read`, `actions: read` | source checkout, qualified `Tests` run and docs artifact |
| Publish immutable Core | `contents: write`, `id-token: write`, `attestations: write`, `actions: read` | Core tag and release assets, build provenance |
| Publish MCP package | `contents: write`, `id-token: write` | MCP tag, npm Trusted Publishing |
| Publish versioned agent plugins | `contents: write` | plugin assets on the Core release |
| Publish to the MCP Registry | `contents: read`, `id-token: write` | GitHub OIDC proof of the `io.github.Typeroll/*` namespace |
| Publish public documentation | `contents: read`, `actions: read` | qualified docs artifact; Cloudflare credentials come from secrets |
| Record release manifest | `contents: read` | manifest from the Core descriptor |

Every checkout sets `persist-credentials: false`, and `GH_TOKEN` is set only on
the steps that call GitHub, never for a whole job. The Core and MCP tag steps
pass the token to their single `git push` through `GIT_CONFIG_*` environment
variables. Release installs run `npm ci --ignore-scripts`; the Core job then runs
`npm rebuild esbuild workerd`, whose install scripts only verify and link their
prebuilt platform binaries. The MCP and plugin builds need no install scripts.
The documentation deployer is installed from the same `uploader-lock.json` as
customer static uploads, with `npm ci --ignore-scripts`. Build steps still run
the locked build tools (Astro, Vite, Wrangler, TypeScript) that `Tests` ran for
the same source.

External actions are pinned to full commit SHAs with the release tag in a
comment; update the SHA and the comment together. The npm publishing job
runs in the `npm-publish` environment and the MCP Registry job in
`mcp-registry`; both environments allow deployments from `main` only. After the
first release through `npm-publish`, set the same environment name in the npm
trusted publisher for `@typeroll/mcp-server`; setting it there first would stop
publishing.

A manual workflow dispatch is dry-run-only by default; a real
manual release also requires `RELEASE_TYPEROLL_OSS`. The npm trusted publisher
must remain bound to `publish-mcp.yml`.

Cloud must consume the manifest artifact from a successful completed train. It
must never reconstruct a release from a mutable tag or rebuild the bundle.

## Documentation-only source checks

`source-check-plan.mjs` selects the documentation lane for:

- A push to public `main` whose previous commit passed this repository's exact
  `Tests` workflow.
- A same-repository pull request targeting `main`, whose tested merge has the
  event's exact base and head commits as its two parents, and whose base passed
  the same successful `main` workflow. The checkout must match that tested merge.

Both paths inspect the complete Git diff against the qualified baseline, not a
PR label, title or changed-file summary. Only Markdown/MDX under `docs/` or
`packages/docs-site/src/content/`, or the named top-level Markdown guides qualify.
Renames include both paths, including runtime files moved into documentation.
Unknown paths, dependencies, CI changes, docs components/styles/configuration,
incomplete history, missing or failed baseline proof and fork pull requests use
the full source gate, unless a main push qualifies for full PR reuse below.
If main moves after PR qualification, its push checks its own complete delta;
PR documentation success is never accepted as proof of full source qualification.

The short lane still installs locked dependencies, validates the release plan,
audits dependencies, checks documentation schema/types and formatting, builds
production docs and seals the exact artifact. It skips application tests,
application/browser builds and external customer-builder download probes.
Core and MCP versions remain unchanged; documentation work needs no Cloud rollout.
A docs-only CI success can serve as the baseline for the next docs-only delta.
A change to this selection logic is never documentation-only, so it always
receives full qualification, in its pull request run or on `main`.

## Merge an approved documentation candidate

Keep the pull request and the user's production approval. An explicit request
such as "merge PR 76" authorizes merging that reviewed candidate and its normal
automatic docs publication; do not ask for the same approval again after checks.
For an approved candidate, wait for its checks and merge with an exact head guard
in one operation rather than manually polling individual jobs:

```sh
# Set PR and APPROVED_SHA to the reviewed number and full 40-character head SHA.
gh pr checks "${PR:?Set the approved PR number}" --repo Typeroll/typeroll --watch --interval 30 &&
  gh pr merge "$PR" --repo Typeroll/typeroll --merge --delete-branch \
    --match-head-commit "${APPROVED_SHA:?Set the approved full head SHA}"
```

Run through the documented release credential profile. A failed check or changed
head stops the merge; never use `--admin` to bypass checks. This bounded operation
needs no repository-wide auto-merge setting and cannot silently approve a later
head. GitHub's persistent `--auto` setting is not a durable approval for an exact
commit: new commits require a fresh scope review. Keep automatic branch deletion,
then fast-forward the ordinary local checkout and remove its merged branch.

After merge, the existing main docs lane seals the artifact for the merge SHA;
the normal release workflow publishes it and verifies that exact SHA live.
Check both the HTML guide and its agent-readable `index.txt` when text changed.
No separate Core/MCP version or Cloud deployment is needed for documentation-only
changes. Do not report a merge as a completed docs deployment.

## Pull request qualification reuse

A push to `main` whose Git tree is byte-identical to a tree that a pull request
run already fully qualified counts as the exact source. For `pull_request`
events `GITHUB_SHA` is the test merge commit, which the run API does not expose,
so a same-repository full-lane run uploads `pr-qualified-TREE` (kept 7 days)
from `Select source checks`. It records that commit, its tree, the pull request
number, the event's base and head commits, and a hash of the `core-v*`/`mcp-v*`
tags the run saw. Recording requires the checked-out test merge to have exactly
that base and head as its parents. Recording never fails a pull request; a
missing record only costs the full gate on `main`.

The record is written by the pull request's own run, so `main` treats every
field as a claim. `source-check-plan.mjs` on `main` looks the record up by its
own tree and selects the `reuse` lane only when every check holds:

- the record's run is a completed, successful `pull_request` run of
  `.github/workflows/test.yml` in this repository from a branch of this
  repository, not a fork;
- the record is version 2, from the full lane, names this repository, this
  tree, the release tags `main` sees now, and the run's head commit;
- `git/commits/SHA` on GitHub returns the recorded commit with this tree and
  exactly two parents: the recorded base, then the run's head commit;
- `pulls/NUMBER` returns the recorded pull request, from this repository into
  `main`, at the run's head commit and branch; when the run lists pull
  requests, the recorded one is among them;
- the recorded base is an ancestor of the `main` commit;
- `.github/workflows/test.yml`, `scripts/source-check-plan.mjs` and
  `scripts/qualified-docs.mjs` have the same blob SHAs on `main`, the recorded
  base and the pull request head. The run executed these files from its test
  merge of that base and head, so a pull request that changes the workflow or
  the selection logic never qualifies a tree for reuse.

The `Select source checks` job has `pull-requests: read` for the lookup. A run
that is still finishing is awaited for up to one minute. Any API, Git or
download error, expired or version 1 record, failed, cancelled or running run,
fork, other workflow file, different tree (main moved after pull request CI),
tag change (a release happened in between) or decision-file difference selects
the full gate. Pushes without a qualifying record, including those that fail the
documentation-only rules, also run it.

The `reuse` lane skips the release-candidate check and Playwright, which already
passed for this tree. It still verifies the pinned build dependencies, and runs
the documentation lane (`release:plan`, `security:audit`, docs checks and
build) to seal `docs-SOURCE_SHA`, because the artifact and its `release.json`
name the `main` commit. The successful `push` run for the exact SHA remains the
proof `Release OSS` requires, and it can serve as the baseline for a following
documentation-only push.

## Qualified artifact reuse

For full candidates, source checks and Playwright run independently on isolated
runners after scope selection; both must pass before `Release OSS` can start.
Playwright is split into four shards, each with its own server and fixtures,
and the required `Playwright e2e` check passes only when every shard passed.
The release check runs as `oss-release-check.mjs --skip-tests` beside two source
test jobs (infrastructure and workspace tests); the required `Release candidate
check` passes only when the build and both test jobs passed. Locally the script
without `--skip-tests` remains the complete sequential gate.
A third early job downloads
the pinned Bubblewrap archive and AppArmor profile, rejects redirects/oversize
responses, and verifies their exact hashes. Availability failures stop before
immutable publication, without changing runtime integrity requirements.

The source gate runs `oss-release-check.mjs --release-artifacts`. Its one workspace
build uses the `/docs/` target, then `prepare-migration.mjs --reuse-build` assembles
the deployment overlay. `release-artifact.mjs` records source SHA, lockfile hash,
exact Node version, target and a hash inventory including every generated file. CI uploads
`docs-SOURCE_SHA` for 30 days. This artifact contains public files only.

Release planning resolves a successful `Tests` push on `main` for that exact
source and repository. Both automatic and manual release require this proof;
manual dispatch does not bypass source qualification. Planning and docs deployment
verify the downloaded inventory and identity. Neither rebuilds documentation or
installs its build dependencies. Deployment still verifies the published source
marker and public routes. Expired or absent artifacts fail explicitly; qualify the
source again instead of silently building untested files during publication.

Workflow/helper-only changes are explicitly classified as release
infrastructure and do not require a fictitious Core/MCP version bump; changes to
runtime source still do.

The Core release job installs build dependencies only when it builds a new
bundle; a rerun that finds the published bundle verifies it without installing
anything. An unchanged MCP package is verified in the registry without
reinstalling build dependencies or the publishing client.
