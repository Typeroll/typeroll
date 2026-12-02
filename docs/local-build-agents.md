# Local build agents

Status: in development (feature branch `feat/local-build-agents`).

A local build agent is a desktop app (macOS, Windows, Linux) that builds an
Organization's publications on a person's own computer. It runs the same
frozen publication executor as the Cloudflare and GitHub organization engines,
inside a Linux container (Docker, Podman or Colima), and talks to Typeroll
only through the existing pull-based runner protocol. It never receives
Cloudflare, GitHub or storage credentials: every transfer uses the
attempt-scoped grants that the coordinator already issues to engines.

Public guide: `packages/docs-site/src/content/docs/guides/build-on-your-own-computer.mdx`.

## Decisions (owner, 2026-12-02)

- Isolation: builds run in a Linux container through Docker or Podman.
- No ready agent: wait `fallback_ms` (default 60 s), then dispatch the
  Organization's cloud engine as today.
- Platforms: macOS, Windows and Linux.
- Location: public Core, so Cloud and self-hosted installations share it.

## Scope and distribution

- An agent is registered for an Organization or for one Site.
- An Organization agent builds only Sites enabled for local builds in the
  Organization's settings (`all` or a list). A Site agent builds only its Site,
  and only while that Site is enabled too.
- Agents build the step kinds `publication`, `static_verification` and
  `media_preparation`. Engine qualification stays with the cloud engine.
- Agents pull work. Each agent has `concurrency` slots (default 1, max 8). The
  first ready agent with a free slot claims the next eligible step, so several
  computers share one Organization queue. Per-Site serialization and queue
  order are unchanged. The coordinator refuses a claim while the agent already
  holds `concurrency` running steps.

## Local build settings

Saved as `local_builds` on the Organization's build selection
(`organizations/{org}/publishing/build_selection`):

```json
{ "enabled": false, "sites": "all", "fallback_ms": 60000 }
```

- `sites`: `"all"` or a list of Site ids. Every listed Site must belong to the
  Organization (`400 local_builds_unknown_site` otherwise).
- `fallback_ms`: whole milliseconds, 15000 to 600000, default 60000.

Read them in `local_builds` of `GET /api/v1/publishing/builds` (and the
portal's `/api/orgs/publishing/builds`). Change them with
`POST /api/v1/publishing/builds` `{ action: "local_builds", revision, enabled?,
sites?, fallback_ms? }`, where `revision` is `selection.revision` (a stale one
is refused with `409 build_settings_changed` and `details.current_revision`).
Omitted fields keep their value. MCP: `read_organization_build_engine` and
`set_organization_local_builds`.

## Authentication

1. The app runs OAuth 2.0 Authorization Code with PKCE (S256) against the
   portal's existing authorization server
   (`/.well-known/oauth-authorization-server`, which lists `build_agent` in
   `scopes_supported`), with dynamic client registration and a loopback
   redirect `http://127.0.0.1:<port>/callback`, requesting scope
   `build_agent`. A `build_agent` request with any other redirect (HTTPS,
   private schemes, a loopback address without a port) is refused.
2. The consent screen ("Build on this computer?") requires a recent sign-in
   like MCP approvals and lets the person choose the target: an Organization
   where they are owner or admin, or one Site they administer (Organization
   owner/admin, or the Site's `admin` permission through the Organization's
   roles). Approval checks the role again on the server.
3. The approval creates a personal connection named `Build agent: <host>`
   limited to that Organization and read-only (visible and revocable in
   Account → AI connections). The token endpoint returns one access token
   with `scope: "build_agent"` and no refresh token:
   `{ token_type, access_token, expires_in, scope: "build_agent", org_id,
   site_id }` (`site_id` is null for an Organization approval).
4. Isolation: `build_agent` tokens carry the audience
   `<portal>/api/build-agents` and scope `build_agent`. Only
   `POST /api/build-agents` accepts them. The MCP endpoint, the MCP refresh
   grant and every API route refuse them; `POST /api/build-agents` refuses MCP
   tokens, API keys and cookies.
5. `POST /api/build-agents` with `Authorization: Bearer <access token>`
   registers the agent. Request `{ name, platform, arch, app_version,
   concurrency?, scope?: { type: "organization" | "site", site_id? } }`
   (`platform`: `darwin`/`macos`, `win32`/`windows` or `linux`, stored as
   `macos`, `windows`, `linux`). The approval decides the scope: a Site
   approval always registers that Site's agent; an Organization approval
   registers an Organization agent, or a Site agent for one of its Sites when
   asked. `201` response: `{ agent_id, org_id, site_id?, agent_secret, scope:
   { type, site_id }, org_name, site_name?, poll_ms, heartbeat_ms }`. The
   secret is shown once and stored hashed. One sign-in registers one agent
   (`409 build_agent_grant_used`); registration is limited to 10 per person
   per hour.
6. All further agent calls send `Authorization: Agent <agent_id>.<secret>`
   (`agent_id` is `ba` + 24 hex characters, the secret 43 base64url
   characters; compared in constant time).

### Revocation

An agent is revoked when:

- an Organization owner or admin revokes it (UI, API or MCP), which also
  revokes its sign-in;
- its sign-in (personal connection) is revoked, expires, or the person's
  account no longer allows delegated access; or
- the person who approved it leaves the Organization or loses the role the
  approval needed (checked at every heartbeat and claim).

A revoked agent's heartbeat answers `200 { revoked: true, enabled_sites: [],
… }`; its claims and queue reads answer `401 build_agent_revoked`. Lease calls
for a step it already claimed answer `409 build_agent_revoked`, except
`release`; the step then follows the existing lease recovery when its lease
expires.

## Agent API

- `POST /api/build-agents/{agent_id}/heartbeat`: request `{ state: "ready" |
  "busy" | "paused" | "unavailable", slots_total (1–8), slots_free (0–slots_total),
  container: { ok, engine, version?, sandbox?: "bubblewrap" | "container" },
  active: [{ task, site_id, kind, stage, progress? }] }` where `progress` is a
  fraction from 0 to 1 and `container.sandbox` says how build code is isolated
  (see Client notes); response `{ enabled_sites: "all" | string[], fallback_ms,
  poll_ms, revoked: boolean, min_version, latest_version, update_required }`.
  An agent is online for 30 s after a heartbeat; send one at least every
  10 s. `slots_total` becomes the agent's `concurrency`. Limit: 20 per minute.
- `GET /api/build-agents/{agent_id}/queue`: `{ queue: [{ task, site_id,
  site_name, kind, status, runner: { type: "agent" | "cloudflare" | "github",
  agent_id?, name? }, queued_at, started_at?, held_until?, stage?, progress? }] }`
  — the Organization's queued and running steps of the Sites this agent
  builds, oldest first. `held_until` marks a step kept for local agents until
  its cloud fallback. Limit: 30 per minute.
- Claims use the existing runner endpoint
  `POST /api/builds/runner/{org}/claim` with `provider: "agent"` and the agent
  credential, and the same capability fields the executor sends
  (`protocol`, `media_batch_access`, `render_cache`, …). Limit: 30 per minute
  per agent (the Organization's engine claim limit does not apply). The
  response is `null` when nothing is eligible, otherwise the same claimed job
  the cloud executor gets plus `revision` (the engine revision every later
  call must send as `revision`) and `runner`. Every later call (`heartbeat`,
  `upload`, `complete`, `fail`, grants) uses the job's own lease token exactly
  as today.
- `POST /api/builds/runner/{org}/release` with the lease token and
  `{ revision, key, lease_id, reason? }`: an agent gives back a step it holds
  (for example when the app quits). The step is queued again at once with the
  same identity and attempt; the coordinator then keeps it for another agent
  or dispatches the cloud engine. Engines get `409 build_release_unsupported`.

### Version gate

- Every agent request sends `Typeroll-Build-Agent-Version: <semver>` (the app
  version, which is also the agent image's version).
- Every heartbeat answer (200) includes `min_version`, `latest_version` and
  `update_required`. The server's `BUILD_AGENT_LATEST_VERSION`
  (`packages/portal/src/lib/builds/agent-version.ts`) equals
  `packages/build-agent/package.json` `version`; a test keeps them equal.
- A claim without a valid version header, or below `min_version`, answers
  `426 { error, code: "build_agent_update_required", details: { min_version,
  latest_version, update_required: true } }`. It is checked after
  authentication, so bad credentials still get 401. Heartbeats and queue reads
  keep working.
- Outdated agents are never counted as ready, so held steps fall back to the
  cloud engine.

## Management API (Organization owners and admins)

- `GET /api/v1/publishing/build-agents` →
  `{ agents: [summary], local_builds, revision, online_window_ms }` (`revision` is
  the build selection revision that saving `local_builds` needs).
- `GET /api/v1/publishing/build-agents/{agent_id}` → `summary`.
- `DELETE /api/v1/publishing/build-agents/{agent_id}` →
  `{ revoked: true, agent: summary }`.
- `summary`: `{ id, name, platform, arch, app_version, concurrency, scope: {
  type, site_id?, site_name? }, created_by, created_by_email?, created_at,
  status: "online" | "busy" | "offline" | "revoked", online, reported_state,
  last_heartbeat_at, slots_total, slots_free, container, current_work: [{ task,
  site_id, site_name, kind, stage, progress? }], revoked_at, revoked_reason? }`.
  No secrets.
- The portal uses `/api/orgs/publishing/build-agents` (GET) and
  `/api/orgs/publishing/build-agents/{agent_id}` (DELETE) with the session.
- MCP: `list_organization_build_agents`, `revoke_organization_build_agent`.

## Coordinator behavior

- `dispatchPendingBuild` keeps a queued step of a Site enabled for local
  builds for agents while an eligible agent is online (heartbeat < 30 s,
  reporting `ready` or `busy`, a working container and `slots_free > 0`), no
  cloud dispatch is outstanding for it, and less than `fallback_ms` passed
  since the step was queued. It records `agent_hold_until` on the step's
  input. Until then the cloud engine is not dispatched, a runner started
  ahead of the publication (prewarm) is not started for that Site, and engine
  runners do not claim the step. Without an eligible agent the hold is
  released and the cloud engine is dispatched at once.
- The publication's existing queued-step recheck (`waitForBuild`) runs when
  the fallback is due, so the cloud engine starts without a new publication.
  `build_progress.queue.state` is `waiting_for_build_agent` with
  `fallback_at` while a step is held.
- A claimed agent step is never cancelled for a fallback. When an agent's
  lease expires, the existing lease recovery applies.
- Agent claims never change `dispatch_attempt`, and a step an agent claimed
  does not count as a step a provider runner served.
- Steps that agents run are not counted as running on the provider account,
  so they do not delay other Sites' cloud dispatches.
- Steps record `runner: { type: "agent", agent_id, name }` while an agent
  holds them; a publication job records the same `runner` when an agent
  claims its build (null again if a retry runs on the cloud engine). Active
  builds list `runner`; deployment history shows "Built on <name>".
  An absent `runner` means the Organization's cloud engine
  (`execution_backend`).
- Engine claims and their responses are unchanged.

## Container

The image `typeroll-build-agent:<app-version>` contains the pinned Node
runtime, bubblewrap and the generated runner files, built for the host's own
architecture. The agent starts one container per claimed step with the
claimed job on stdin, CPU/memory limits, no host mounts other than a per-step
work volume, and the network the executor needs.

## Client notes

The app and the headless agent live in `packages/build-agent` (Electron for
the window; `src/core` is plain Node ESM with no Electron import).

- Commands: `npm run dev` (window), `npm run build` (generate the container
  context), `npm run package` (electron-builder: dmg + zip for arm64 and x64,
  nsis, AppImage + deb; unsigned unless `CSC_LINK`/`WIN_CSC_LINK` and the
  Apple notarization variables are set), `npm test`, `npm run
  smoke:container`, `npm run screenshot`. Headless: `typeroll-build-agent
  login | run | status | logout`; `TYPEROLL_BUILD_AGENT_HOME` overrides the
  configuration directory (the same folder as the app's userData).
- Credentials: the app stores the registration encrypted with Electron
  `safeStorage` and refuses Linux's plain-text fallback (`basic_text`); the
  CLI stores it in a 0600 file in a 0700 directory. Sign-out is local only.
- Sign-in sends no `resource` parameter (optional). The registered scope comes
  from the token's `site_id`: a Site approval registers that Site's agent,
  anything else an Organization agent, whatever was chosen in the app.
- Cadence: a heartbeat at least every 10 s and on every state change; queue
  reads every `max(5 s, poll_ms)`; claims every `poll_ms` when idle, at once
  while a slot is free after a claim or a finished build, `retry_after_ms`
  (1–10 s) while `pending`, and `2 × poll_ms` after 429 or errors. 401/403 on
  any agent call, or `revoked: true`, stops claiming; running steps keep their
  own leases. The heartbeat sends `container.engine: "none"` when no engine
  was found.
- Quitting stops claiming and lets running steps finish; pause only stops
  claiming. A forced quit or sign-out stops the containers and calls `release`
  with the lease token and the step's stage.
- When a step container ends non-zero, the agent calls `fail` with
  `build_agent_container_exit` (or `build_agent_container_killed` for exit
  137) and the last stage. The executor normally reported first, so the
  coordinator answers 409 and the agent ignores it. **Open:** decide whether
  these codes are transient or final.

### Sandbox

- The image is built for the engine's own architecture (`linux/arm64` on
  Apple Silicon and ARM Linux, `linux/amd64` elsewhere), never emulated:
  bubblewrap cannot create namespaces under QEMU emulation.
- At start the agent probes bubblewrap in the image with the step flags. If
  it starts, every step container runs with `--cap-drop ALL --cap-add
  SYS_ADMIN --cap-add NET_ADMIN --cap-add SETFCAP --security-opt
  seccomp=unconfined --security-opt apparmor=unconfined --security-opt
  systempaths=unconfined` (Podman: `unmask=ALL`) `--security-opt
  no-new-privileges`, a read-only root, an anonymous `/tmp` volume, no host
  mounts and CPU/memory/pid limits, and the executor uses its normal
  bubblewrap sandbox: no network in the render step. SETFCAP is needed
  because Linux 5.12+ requires it to map the container's root into the
  sandbox's user namespace (`bwrap: setting up uid map: Operation not
  permitted` without it). The cost: the step container runs without seccomp
  and AppArmor profiles and with SYS_ADMIN, so the container boundary itself
  is weaker than Docker's default, while build code runs in bubblewrap.
- If the probe fails (rootless engines, restricted kernels), the agent runs
  steps with the engine's default profiles and only CHOWN, DAC_OVERRIDE,
  FOWNER, SETUID, SETGID and KILL, and sets `TYPEROLL_BUILD_AGENT_SANDBOX=container`:
  the executor's explicit `container` mode (build steps as uid 1000 with a
  clean environment; no per-step network isolation).
- The heartbeat reports `container.sandbox`; the window shows it above
  everything else, as a warning for `container`, with the reason.

### Image

- `npm run build` loads `cloudflareBuildFiles` from `setup.ts` through Vite
  and writes `container/.context/` (runner files without `engine.json`,
  `README.md` and `finalize.mjs`, the Dockerfile and `image.json`: app version,
  Core version, context digest including the app version, claim capabilities).
  The app bundles this context and builds `typeroll-build-agent:<app-version>`
  on first start and after every update (labels: context digest, platform,
  capabilities); it needs Docker Hub, Debian and npm once.
- Claims send the image's capabilities minus `dependency_cache` and
  `dependency_cache_format`, plus `provider: "agent"`. The executor in the
  agent container neither restores nor stores the shared dependency cache: its
  scope key names neither the OS nor the architecture, and an agent's arm64
  Debian `node_modules` must never replace a cloud engine's cache.
- Base image `node:22.23.5-bookworm-slim`, pinned with
  `TYPEROLL_NODE_IMAGE_DIGEST` (empty by default). Index digest on
  2026-12-02: `sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`.
- Per step: the engine's CPUs and 85 % of its memory shared by the slots,
  1–4 CPUs and 1–6 GiB. Default slots `min(2, cpus / 2)`, at least 1.

### Executor changes (`packages/portal/src/lib/builds/executor.mjs`)

All inert unless `TYPEROLL_BUILD_AGENT_CONTAINER=1`, which only the agent
sets; cloud engines are unchanged. Changing the file changes the engine
source digest, so Organization engines are offered the usual update.

- `node executor.mjs --claimed-job-stdin`: reads the claimed job from stdin
  and calls `executeBuild(config, undefined, fetch, job)`; refuses to run
  without the flag (`build_agent_container_required`).
- In the agent container: arm64 is accepted besides x64; bubblewrap is the
  image's root-owned `/usr/bin/bwrap` (Debian package; no pinned amd64
  download); `/lib64` is bound only if present; no shared dependency cache;
  `TYPEROLL_SANDBOX {"mode"}` is printed after the sandbox probe.
- `TYPEROLL_STAGE {"stage", "progress"?}` at every stage change and media or
  verification checkpoint; `CLAIM_CAPABILITIES` is exported; `runStep`
  accepts `user: { uid, gid }`.
- `container` sandbox mode only when the agent set
  `TYPEROLL_BUILD_AGENT_SANDBOX=container`, the supervisor is root and
  bubblewrap failed. Otherwise a failed bubblewrap probe stops the build.

### Updates

- Every app version is a GitHub release `build-agent-v<version>` of
  Typeroll/typeroll, built by `.github/workflows/build-agent-release.yml`
  (manual, `version` input; signs when the secrets exist; uploads with
  `gh release … --latest=false` so Core stays the repository's latest
  release).
- The app (electron-updater) checks at start, every 4 hours and whenever a
  heartbeat names a newer `latest_version`. It takes the version from the
  coordinator's `latest_version`, or the newest `build-agent-v*` release when
  none was given, and reads that release through a generic feed URL: the
  GitHub provider follows the repository's single "latest" release, which is
  Core's. Downloads run in the background; then the agent stops claiming,
  running builds finish, and it restarts into the new version, which builds
  its own image. If installing fails (an unsigned macOS app cannot update
  itself), the agent resumes building on its current version and the window
  says why. Development builds and `TYPEROLL_BUILD_AGENT_UPDATES=off` never
  update.
- `update_required` (heartbeat) or `426 build_agent_update_required` (claim)
  stops claiming at once; heartbeats and the queue continue, and claiming
  resumes if a later heartbeat accepts the version. The headless CLI never
  replaces itself: it prints the exact upgrade command (`git … checkout
  build-agent-v<latest> && npm ci` in a Core checkout, otherwise the release
  page).
- The app version is `0.1.0`; bump `BUILD_AGENT_LATEST_VERSION` with it.

### Setup assistant

- Detection (`src/core/setup/detect.mjs`) runs only non-interactive commands:
  engines (Docker Desktop, OrbStack, Colima, Rancher Desktop, Podman and its
  machines, Docker Engine on Linux), the docker context, administrator rights
  (macOS `admin` group; Windows Administrators SID S-1-5-32-544 and whether
  the session is elevated; Linux `sudo -n true` and sudo/wheel/admin groups,
  pkexec), WSL 2 and firmware virtualization on Windows, docker group
  membership and rootless Podman readiness (subuid/subgid, newuidmap) on
  Linux, and the app-managed runtime.
- Paths (`setup/plan.mjs`), recommended in this order: the app-managed
  runtime when installed, a running engine, starting a stopped one, the
  managed runtime (macOS) or per-user Podman (Windows), turning on WSL 2
  (Windows administrators), installing Podman (Linux with sudo), and copyable
  messages for IT or the administrator. Docker Desktop is listed last, with a
  neutral note on its license terms; Linux notes that the docker group is
  root-equivalent.
- macOS managed runtime: pinned Lima 2.3.0 (SHA-256 per architecture in
  `setup/runtimes.mjs`) into the app's data directory, `LIMA_HOME` there too,
  `limactl create --vm-type=vz template:docker-rootful` under the person's
  account, and a `docker` wrapper (`limactl shell … sudo docker`) that only the
  agent has on its PATH. No administrator password and nothing outside the
  app's folder. The VM's Linux image is verified by Lima's template digests;
  Docker inside the VM comes from Docker's signed apt repository.
- Windows: administrators enable WSL 2 with `wsl.exe --install
  --no-distribution` through UAC after their click, restart, and setup resumes
  (state in `setup.json`); others get the command for IT. Then per-user
  Podman: the pinned Podman 6.2.1 remote client zip (checksum-verified) in
  the app's data directory and `podman machine init --rootful --now
  typeroll`, used through `CONTAINER_CONNECTION=typeroll-root`.
- Linux: the exact package command (apt/dnf/zypper/pacman: podman, passt,
  plus uidmap and slirp4netns on apt) runs through pkexec after the click, or
  is shown to run in a terminal; subordinate ids with `usermod
  --add-subuids/--add-subgids`; without sudo, a message for the
  administrator.
- After setup the agent rebuilds the image, probes the sandbox and shows
  bubblewrap or container-only isolation with the reason (for example,
  rootless Podman cannot grant SYS_ADMIN).

### Verified on this Mac (Colima, Docker 29.5.2, Apple Silicon)

- 82 offline unit tests (`npm test`).
- Native linux/arm64 image build; the probe chose bubblewrap; `npm run
  smoke:container` against a fake coordinator, storage and Pages candidate on
  an internal network: a static verification and a publication end to end in
  bubblewrap (render step: DNS `EAI_AGAIN`, direct connect `ENETUNREACH`;
  media step connected), and the explicit container mode only when chosen.
- Not verified: a real site's build, Podman, Docker Desktop, OrbStack, Lima
  (the managed runtime never ran here), Windows and Linux hosts, WSL setup,
  signed or notarized packages and a real update, the release workflow
  (never run), sign-in against a real portal.

## Failures and usage logging

- An agent step whose container exits or is killed (`build_agent_container_exit`,
  `build_agent_container_killed`, usually out of memory) or whose lease expires
  (the computer slept, lost its connection, crashed or was revoked) is given
  back once with `cloud_only: true`: agents never take it again and the cloud
  engine may claim it at once, ignoring the agent hold. A second failure is
  final, as for every other step.
- Every claim, completion and failure writes one fixed-shape log line
  `build_runner_usage`: method (`agent`, `cloudflare`, `github`), engine
  provider and revision, executor source digest prefix, Node version, the
  negotiated capabilities, Core version, attempt and duration, plus an agent's
  release, platform, architecture and sandbox. The same object is kept on the
  step as `runner_usage`, so completions are attributed to the claim. No
  content, credentials, URLs or personal data are logged.

## Signing and release

- macOS: the Developer ID Application identity of Autopilot Sverige AB
  (team `3P6C9JLJ62`) in the Mac mini's dedicated signing keychain, unlocked
  through the existing signing wrapper; notarization uses the app-specific
  password from the release credential profile. macOS release builds are made
  on that Mac, never in GitHub Actions.
- Windows: Azure Trusted Signing (Artifact Signing) through electron-builder's
  `azureSignOptions`, once the Organization validation and certificate profile
  exist. Until then Windows builds are unsigned and must not be offered as
  automatic updates.
- Linux: AppImage and deb, unsigned.
