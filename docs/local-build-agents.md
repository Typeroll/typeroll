# Local build agents

Status: released in Core 0.3.80 (Build Agent 0.1.1 since Core 0.3.81).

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
2. The consent screen ("Build on a computer of yours?") asks for the
   person's password when their sign-in is more than ten minutes old, like MCP
   approvals (accounts without a password are not asked), and lets the person choose the target: an Organization
   where they are owner or admin, or one Site they administer (Organization
   owner/admin, or a member whose role carries the Site `admin` permission in
   an Organization that enforces roles, `roles_enforced`). Without role
   enforcement only owners and admins approve agents: like
   `requireOrganizationOwnerOrAdmin`, a build agent never inherits the legacy
   "every member is admin" behaviour. Approval checks the role again on the
   server, and so does every heartbeat and claim. After a refused password the
   page keeps the chosen target; one that is no longer offered must be chosen
   again. Wrong passwords (confirming and changing the password together) are
   limited to five per person in ten minutes.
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
7. The secret has no time limit: the computer stays signed in until it is
   revoked (see Revocation) or signs out. It can be deactivated meanwhile.

### Revocation

An agent is revoked when:

- an Organization owner or admin revokes it (UI, API or MCP), which also
  revokes its sign-in;
- the person signs out in the app, which calls `sign-out` with the agent's own
  credential and also revokes the sign-in (best effort: offline, the app
  forgets its credential and says that the portal could not be told);
- its sign-in (personal connection) is revoked, or the person's account no
  longer allows delegated access (for example after a password change); or
- the person who approved it leaves the Organization or loses the role the
  approval needed (checked at every heartbeat, claim and lease call).

The agent's `revoked_reason` is `revoked`, `grant_revoked` or `role_removed`.
A revoked agent's heartbeat answers `200 { revoked: true, reason,
enabled_sites: [], … }`; its claims and queue reads answer `401
build_agent_revoked` with `details.reason`. Lease calls for a step it already
claimed answer `409 build_agent_revoked` (also with `details.reason`), except
`release`; the step then follows the existing lease recovery when its lease
expires.

Revocation also deletes the render and asset cache pointers the agent wrote
(see Caches and warm verification), so no other agent builds on its output.

### Deactivation

An Organization owner or admin deactivates an agent (UI, API or MCP) and
activates it again, without a new sign-in. `deactivated_at` and
`deactivated_by` are stored; no cache pointer is removed. A deactivated agent
is never counted as ready, its claims answer `null`, its heartbeat answers
`deactivated: true` with `enabled_sites: []`, and lease calls for a step it
already claimed answer `409 build_agent_deactivated`, except `release`. The app
stops its running builds and releases them, so they are queued again at once.
Signing out and revoking work as before; a revoked agent cannot be activated.

## Agent API

- `POST /api/build-agents/{agent_id}/sign-out`: the agent revokes itself; `{ ok:
  true }`, also when already revoked.

- `POST /api/build-agents/{agent_id}/heartbeat`: request `{ state: "ready" |
  "busy" | "paused" | "unavailable", slots_total (1–8), slots_free (0–slots_total),
  container: { ok, engine, version?, sandbox?: "bubblewrap" },
  active: [{ task, site_id, kind, stage, progress? }] }` where `progress` is a
  fraction from 0 to 1 and `container.sandbox` says how build code is isolated
  (see Client notes); response `{ enabled_sites: "all" | string[], fallback_ms,
  poll_ms, revoked: boolean, deactivated: boolean, reason?, min_version, latest_version,
  update_required }` (`reason` only with `revoked: true`: `revoked`,
  `grant_revoked` or `role_removed`).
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
  same identity. The release gives back the attempt the claim used
  (`attempt` becomes `max(0, attempt - 1)`), keeps the step's original
  `queued_at`, so the agent hold still ends `fallback_ms` after the step was
  first queued, and keeps the working time the step had left (the time it ran
  still counts). The coordinator then keeps it for another agent until that
  hold ends, or dispatches the cloud engine. The second release of a step by
  agents (`agent_releases: 2`) makes it `cloud_only`: agents never take it
  again and the cloud engine may claim it at once. The publication job's
  `runner` is reset to null on release. The 6-hour queue cap
  (`QUEUED_BUILD_LIMIT_MS`) also counts from the original `queued_at`, so a
  long media step released late must be claimed again soon. Engines get `409
  build_release_unsupported`.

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
- `POST /api/v1/publishing/build-agents/{agent_id}` `{ active: boolean }` →
  `{ agent: summary }` (see Deactivation).
- `DELETE /api/v1/publishing/build-agents/{agent_id}` →
  `{ revoked: true, agent: summary }`.
- `summary`: `{ id, name, platform, arch, app_version, concurrency, scope: {
  type, site_id?, site_name? }, created_by, created_by_email?, created_at,
  status: "online" | "busy" | "offline" | "deactivated" | "revoked", online, reported_state,
  last_heartbeat_at, slots_total, slots_free, container, current_work: [{ task,
  site_id, site_name, kind, stage, progress? }], deactivated_at, revoked_at,
  revoked_reason? }` (`revoked_reason`: `revoked`, `grant_revoked`,
  or `role_removed`). No secrets.
- The portal uses `/api/orgs/publishing/build-agents` (GET) and
  `/api/orgs/publishing/build-agents/{agent_id}` (POST, DELETE) with the session.
- MCP: `list_organization_build_agents`,
  `set_organization_build_agent_active`, `revoke_organization_build_agent`.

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

## Caches and warm verification

The Organization's caches are shared with its cloud engine, so a local
computer, which the Organization trusts less than its engine, must not be able
to change what the cloud engine builds with.

- Shared dependency cache: an agent never restores, binds or writes it. An
  agent claim gets no `dependency_cache`, `dependency_cache_format` or
  `dependency_cache_scope` and binds no `dependency_cache_lease`, whatever
  capabilities it sends. `dependency-cache-upload` for a step an agent holds
  answers `403 build_agent_cache_write_refused`. On `complete`, an agent's
  `dependency_cache_*` fields (install-graph and legacy) are ignored and no
  dependency cache pointer is written.
- Render and asset cache pointers that an agent's completion writes record
  `writer: { type: "agent", agent_id }` and the same id as the top-level
  `writer_agent_id`. A cloud engine claim ignores such a pointer, as if it were
  missing (`render_cache_state: "pointer_missing"`, no `asset_cache`); an agent
  may use any pointer. An agent pointer replaces the cloud engine's pointer
  for the same Site and version, so the next cloud build of that Site renders
  in full.
- When an agent is revoked (any reason), the coordinator deletes the render
  and asset cache pointers it wrote, found by `writer_agent_id` (at most 100
  per collection per revocation; best effort). A pointer another build
  replaced meanwhile is kept. Pointers that cleanup misses stay harmless to
  cloud engines through the rule above.
- Warm verification: an agent's `complete` never keeps its runner warm. A
  `keep_warm` request is ignored and the answer has no `warm_verification`, so
  the static verification step is queued and claimed through the normal agent
  or cloud path. `warm-claim` for a publication an agent built returns null.

## Residual risks (accepted)

- Grants issued before revocation stay valid until they expire. Revoking an
  agent stops its next request, but transfer grants it already received are
  signed URLs and tokens the coordinator cannot recall: build storage grants
  (source, artifact, render cache) for 15 minutes, media access grants for up
  to 6 hours, and a Cloudflare Pages upload token for its provider lifetime.
  They are scoped to that step's attempt, and nothing an agent uploads is
  published unless its lease completes, which revocation refuses.
- Prepared images outlive an agent. A media step stores each prepared image and
  its receipt under an address derived from the original and its preparation
  settings. The first writer wins, and later builds, cloud builds included,
  reuse it without preparing the image again. A controlled agent can therefore
  plant altered images, and revoking it does not remove them. The limits: only
  images that had no prepared version yet, only Sites the agent may build,
  only the image formats the grant names, and never HTML, scripts or styles.
  A changed original or preparation setting gets a new address.
- Steps share the engine's Linux kernel. Bubblewrap, seccomp and dropped
  capabilities limit build code, but a kernel flaw could break out into the
  engine's VM, or into the computer itself where the engine runs without one
  (Linux).
- An agent's ready state is self-reported. An agent that reports `ready` with
  a free slot but never claims keeps eligible steps held, but at most for
  `fallback_ms` after each step was queued (a release does not restart that
  hold); then the cloud engine is dispatched as without agents.

## Container

The image `typeroll-build-agent:<app-version>` contains the pinned Node
runtime, bubblewrap, nftables and the generated runner files, built for the
host's own architecture. The agent starts one container per claimed step, by
the image ID recorded when it built the image (never the tag), with the
claimed job on stdin, CPU/memory/pid limits, no host mount or volume (`/tmp`
is a tmpfs limited to the step's memory share and counted in its memory
limit), a read-only root, and the agent's own network.

## Client notes

The app and the headless agent live in `packages/build-agent` (Electron for
the window; `src/core` is plain Node ESM with no Electron import).

- Commands: `npm run dev` (window), `npm run build` (generate the container
  context), `npm run package` (electron-builder: dmg + zip for arm64 and x64,
  nsis, AppImage + deb; unsigned unless `CSC_LINK`/`WIN_CSC_LINK` and the
  Apple notarization variables are set), `npm test`, `npm run
  smoke:container`, `npm run screenshot`. Headless: `typeroll-build-agent
  login | run | status | logout | service install | service uninstall` (see
  Headless on Linux); `TYPEROLL_BUILD_AGENT_HOME` overrides the
  configuration directory (the same folder as the app's userData).
- Window: the portal's look (tokens of `packages/portal/src/styles/global.css`
  and `AppLayout.astro`, light only, Geist and Fraunces bundled) with the logos
  of `docs/brand`. The T-wheel press from typeroll.com runs exactly while
  `workInProgress` (`renderer.js`) returns something: builds, sign-in approval,
  setup, the image build, an engine check or an update. It lives outside
  `#app`, which is redrawn every second, so it never restarts. App icons
  (`build/icon*.png`) are the portal's `icon.svg` on a white tile.
- Credentials: the app stores the registration encrypted with Electron
  `safeStorage` and refuses Linux's plain-text fallback (`basic_text`); the
  CLI stores it in a 0600 file in a 0700 directory. Writes go to a random
  `.<name>.<hex>.tmp` created with `wx`, then renamed; the directory must be a
  real directory owned by this user (it is tightened to 0700 if looser), and
  a credential file that is a link, another user's or readable by others is
  refused. On Windows the directory's ACL is set once per process to this
  user's SID and SYSTEM (`icacls … /inheritance:r /grant:r`, no shell). Sign-out, in the
  window and the CLI, calls `POST /api/build-agents/{agent_id}/sign-out` first
  and then removes the credential, also when the portal does not answer.
- One app per configuration directory (`requestSingleInstanceLock`); a second
  start focuses the first window. Every IPC handler first checks that the
  sender is the app window's top frame showing the bundled renderer page
  (`event.senderFrame`, `src/electron/ipc-trust.mjs`).
- Sign-in requires the authorization server's `issuer` to be the portal
  origin and every endpoint (authorize, token, registration) to be on that
  origin.
- Sign-in sends no `resource` parameter (optional). The registered scope comes
  from the token's `site_id`: a Site approval registers that Site's agent,
  anything else an Organization agent, whatever was chosen in the app.
- Cadence: a heartbeat at least every 10 s and on every state change; queue
  reads every `max(5 s, poll_ms)`; claims every `poll_ms` when idle, at once
  while a slot is free after a claim or a finished build, `retry_after_ms`
  (1–10 s) while `pending`, and `2 × poll_ms` after 429 or errors. 401 or 403
  on any agent call, or `revoked: true`, stops claiming; running steps keep
  their own leases. A 403 `build_agent_cache_write_refused` is never read as a
  revocation (the agent does not ask for that upload). The window and log say
  why from `reason` (heartbeat) or `details.reason` (401): `revoked`
  (removed by an owner or admin), `grant_revoked` (sign-in revoked or ended) or `role_removed` (the approver lost the role). The heartbeat
  sends `container.engine: "none"` when no engine was found.
- Claims wait until the sandbox is known: `container.ok` is false, and
  nothing is claimed or started, while the image is (re)built, the probe has
  not finished, or the probe found the sandbox unavailable. A step whose
  container cannot start (unknown sandbox, network error) is released at
  once.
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
- At start the agent probes the image (by ID): bubblewrap with the step's
  security options and the mounts the executor falls back to (no private
  `/proc`, four device nodes), then `nft -f -` loading a small rule set. Both
  work: `bubblewrap`. Otherwise: `unavailable`, and no step starts (the window
  says why).
- Steps run with `--cap-drop ALL --cap-add SYS_ADMIN --cap-add
  NET_ADMIN --cap-add SETFCAP --cap-add SETUID --cap-add SETGID --cap-add
  DAC_OVERRIDE --security-opt seccomp=<profile> --security-opt
  apparmor=unconfined --security-opt no-new-privileges`, a read-only root,
  the size-limited `/tmp` tmpfs, no host mounts and CPU/memory/pid limits.
  - Seccomp: `container/seccomp-default.json` is Docker's default profile
    verbatim (moby/profiles `seccomp/default.json` at `4b8214f`, tag
    `seccomp/v0.3.0`, SHA-256 `6416b477…3053f6`, checked by a test);
    `npm run build` writes `seccomp-bubblewrap.json` next to the context: the
    same profile plus `pivot_root` for containers holding CAP_SYS_ADMIN, which
    bubblewrap needs (`bwrap: pivot_root: Operation not permitted` under the
    default profile). The Docker CLI reads the file itself; the app-managed
    Lima VM gets a copy at `/etc/typeroll-build-agent/seccomp-bubblewrap.json`
    (`limactl shell … sudo install`) because its CLI runs in the VM. With
    Podman's remote client (Windows machine) the profile path handling is
    unverified.
  - `/proc` stays masked (no `systempaths=unconfined` / `unmask=ALL`): the
    executor's existing fallbacks build without a private `/proc`
    (`SANDBOX_NO_PROC`) and, where `/dev` is refused, with four device nodes.
  - AppArmor stays unconfined because Docker's `docker-default` profile denies
    every mount, bubblewrap's included (`bwrap: Failed to make / slave:
    Permission denied`); there is no narrower built-in profile.
  - SETFCAP: Linux 5.12+ requires it to map the container's root into the
    sandbox's user namespace. SETUID/SETGID/DAC_OVERRIDE: the supervisor runs
    the static uploader as uid 1000 and removes what it wrote. Build code in
    bubblewrap holds no capability.
  - `--disable-userns` (bubblewrap 0.8.0) is tried in the agent container and
    dropped with a log line where `/proc/sys` is read-only, which is the case
    on Docker with masked paths (`bwrap: cannot open
    /proc/sys/user/max_user_namespaces: Read-only file system`): build code
    may then create nested user namespaces (residual risk).
- Network: each agent has its own bridge network `typeroll-agent-<agent_id>`
  (label `com.typeroll.build-agent.network=1`) with inter-container traffic
  off (`com.docker.network.bridge.enable_icc=false`); an existing network of
  that name without it is replaced. Podman cannot turn that off, so each
  Podman step gets its own network (`isolate=true`), removed afterwards.
- The root supervisor installs nftables rules (`table inet
  typeroll_agent`, one `nft -f` transaction) in the step container's network
  namespace before any build code runs: loopback and DNS (port 53) to the
  resolvers in `/etc/resolv.conf` stay open; `0.0.0.0/8`, `10.0.0.0/8`,
  `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`,
  `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`,
  `240.0.0.0/4`, `::/96`, `::ffff:0:0/96`, `64:ff9b::/96`, `64:ff9b:1::/48`,
  `2001::/32`, `2002::/16`, `fc00::/7`, `fe80::/10`, `fec0::/10`, `ff00::/8`,
  the default gateway, the computer's own addresses
  (`TYPEROLL_BUILD_AGENT_HOST_ADDRESSES`, from its network interfaces) and the
  addresses of `host.docker.internal`, `gateway.docker.internal`,
  `host.containers.internal` and `host.lima.internal` are rejected; the public
  internet is allowed. A portal on the same computer stays reachable on its own
  port only. Build code shares that namespace in its network steps
  but holds no capability over it. If the rules cannot be installed the build
  fails with `build_agent_network_rules_failed`.
- If the bubblewrap probe or the network rules probe fails (restricted
  kernels, some rootless engines), nothing builds on that computer: the
  sandbox is `unavailable`, the window says why, and the cloud engine builds.
  There is no weaker mode. The probe runs again every 30 s, and from **Check
  again**, until it succeeds.
- After each static upload the supervisor ends all of uid 1000's processes (a
  uid-1000 process sends SIGKILL to every process it may signal, repeated
  until `/proc` shows none; otherwise `build_agent_step_processes_remain`).
- The heartbeat reports `container.sandbox`; the window shows it above
  everything else, as a warning with the reason when it is `unavailable`.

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
  Debian `node_modules` must never replace a cloud engine's cache. The
  coordinator enforces this whatever an agent sends (see Caches and warm
  verification).
- Base image `node:22.23.5-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb`,
  the multi-platform index digest (linux/amd64 and linux/arm64/v8, checked
  with `docker buildx imagetools inspect` on 2026-12-02), committed as
  `PINNED_NODE_IMAGE_DIGEST` (`src/core/container.mjs`) and as the
  Dockerfile's `NODE_IMAGE` default. `TYPEROLL_NODE_IMAGE_DIGEST` overrides
  it. `node scripts/build.mjs --release` (used by `npm run package`, the
  release workflow and `release-macos.mjs`) fails unless the digest is a
  `sha256:` digest and the Dockerfile default names the same one.
- The image creates the root-owned marker `/opt/typeroll-runner/.agent-image`
  (0644); see Executor changes.
- Per step: the engine's CPUs and 85 % of its memory shared by the slots,
  1–4 CPUs and 1–8 GiB; `/tmp` (the build's work directory) is a tmpfs of the
  same size inside that memory limit, so a large build is killed for memory
  rather than filling the engine's disk. Default slots `min(2, cpus / 2)`, at
  least 1.

### Executor changes (`packages/portal/src/lib/builds/executor.mjs`)

All inert unless `TYPEROLL_BUILD_AGENT_CONTAINER=1`, which only the agent
sets, and the root-owned marker `/opt/typeroll-runner/.agent-image` exists
(a regular file in a root-owned directory, neither with setuid, setgid,
group- or other-write bits: `mode & 0o6022 === 0`); cloud engines have
neither and are unchanged. Changing the file changes the engine source
digest, so Organization engines are offered the usual update.

- `node executor.mjs --claimed-job-stdin`: reads the claimed job from stdin
  and calls `executeBuild(config, undefined, fetch, job)`; refuses to run
  without the flag (`build_agent_container_required`).
- In the agent container: arm64 is accepted besides x64; bubblewrap is the
  image's root-owned `/usr/bin/bwrap` (Debian package; no pinned amd64
  download; refused if it or `/usr`, `/usr/bin` has any `0o6022` bit);
  `/lib64` is bound only if present; no shared dependency cache;
  `--disable-userns` where it works; `TYPEROLL_SANDBOX {"mode"}` is printed
  after the sandbox probe; the network rules are installed before any build
  code runs. A bubblewrap that cannot start stops the build.
- The static uploader (wrangler) runs as uid 1000 in a sticky home
  (`<temp>/uploader`, 1777), never as the root supervisor. Before a chunk is
  moved, every path component of each name must be a real directory or a
  regular file with one link; after the move the chunk is walked again
  (symlinks, devices and hard links refused with
  `build_agent_upload_link_refused`) and made readable to the uploader; its
  manifest must be a regular single-link file. All uid-1000 processes are
  ended after each upload run.
- `TYPEROLL_STAGE {"stage", "progress"?}` at every stage change and media or
  verification checkpoint; `CLAIM_CAPABILITIES` is exported; `runStep`
  accepts `user: { uid, gid }`.

### Updates

- Every app version is a GitHub release `build-agent-v<version>` of
  Typeroll/typeroll (see Signing and release). The app version is `0.1.1`;
  bump `BUILD_AGENT_LATEST_VERSION` with it.
- Who updates itself (`updatePolicy`, `src/core/updates.mjs`): only a copy
  the operating system verifies as Autopilot Sverige AB's release.
  - macOS: `codesign --verify --deep --strict` of the running bundle,
    `Authority=Developer ID Application: Autopilot Sverige AB (3P6C9JLJ62)`
    and `TeamIdentifier=3P6C9JLJ62`, and `spctl --assess` reporting
    `source=Notarized Developer ID`. Squirrel.Mac then accepts only updates
    signed by the same team.
  - Windows: `Get-AuthenticodeSignature` of the running executable is `Valid`
    with the certificate's CN `Autopilot Sverige AB` (path passed in an
    environment variable, never in the command text), and the bundled
    `app-update.yml` has `publisherName: [Autopilot Sverige AB]`
    (electron-builder `publish.publisherName` and
    `win.signtoolOptions.publisherName`), so electron-updater verifies every
    downloaded installer's publisher.
  - Linux never updates itself (the deb would be installed through pkexec,
    and the AppImage is unsigned): no electron-updater, no `latest-linux.yml`.
  - Any other copy (unsigned, ad-hoc, not notarized) is in `notify` mode:
    it checks the version and shows "Version X is available" with a button
    that opens only that version's release page; it never downloads.
- In `auto` mode (electron-updater) the app checks at start, every 4 hours and
  whenever a heartbeat names a newer `latest_version`. It takes the
  coordinator's `latest_version` if that is a stable `MAJOR.MINOR.PATCH`,
  otherwise the newest GitHub release whose tag is exactly
  `build-agent-v<MAJOR.MINOR.PATCH>` and that is neither a draft nor a
  prerelease (both flags must be `false`); prerelease versions are ignored
  everywhere. It reads that release through a generic feed URL (the GitHub
  provider follows the repository's single "latest" release, which is
  Core's). If the named version's feed answers 404 (not published yet, or no
  file for this platform), it falls back to the newest published release
  when that is newer than the running one. Downloads run in the background;
  then the agent stops claiming, running builds finish, and it restarts into
  the new version, which builds its own image. If installing fails, the
  agent resumes building on its current version and the window says why.
  Development builds and `TYPEROLL_BUILD_AGENT_UPDATES=off` never update.
- `update_required` (heartbeat) or `426 build_agent_update_required` (claim)
  stops claiming at once; heartbeats and the queue continue, and claiming
  resumes if a later heartbeat accepts the version. The headless CLI never
  replaces itself: it prints the exact upgrade command (`git … checkout
  build-agent-v<latest> && npm ci` in a Core checkout, the path single-quoted
  for the shell, otherwise the release page).

### Headless on Linux

- `npm run package:headless` (`scripts/package-headless.mjs`) makes
  `typeroll-build-agent-<version>-linux-<x64|arm64>.tar.gz`: a launcher, the
  CLI with `src/core`, the image context and Node's official runtime (pinned
  by size and SHA-256, the same version as the agent image). No Electron, so a
  server needs no desktop libraries. Electron's RunAsNode fuse stays off; the
  deb and AppImage start the window only.
- `login --no-browser` (the default on Linux without `DISPLAY` or
  `WAYLAND_DISPLAY`): the person opens the printed address on any computer and
  pastes the loopback address the browser ends on. Only this sign-in's exact
  callback and state are accepted. The code works once and only with the PKCE
  verifier in that process. The loopback listener stays open too (SSH port
  forwarding). There is no device-code flow: it needs no code to be pasted
  back, so it is easier to trick someone into approving.
- `service install` writes `~/.config/systemd/user/typeroll-build-agent.service`
  for this copy, enables and restarts it, and runs `loginctl enable-linger`;
  if that is refused it prints the command for an administrator. It refuses
  root, and fails when the service is not running three seconds later. The unit
  keeps `DOCKER_HOST`, `DOCKER_CONTEXT` and `CONTAINER_HOST`. `service
  uninstall` keeps the unit when it cannot stop it, and leaves lingering on. The unit has `KillMode=mixed` (the agent stops its own containers) and
  no `NoNewPrivileges` (rootless Podman needs newuidmap).
- SIGTERM hands running steps back at once. `run` ends with 78 when there is
  no sign-in or the portal says it has ended; `RestartPreventExitStatus=78`
  keeps systemd from restarting it. Any other failure restarts after 30 s.
- One `run` per configuration directory (`run.sock`, a socket, or `r1`,
  `r2` … after one that a killed process left; on Windows a pipe with a random
  name from `run-pipe`).
- It never updates itself. Unpack the new version and run `service install`
  from it.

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
  `setup/runtimes.mjs`) into the app's data directory, `LIMA_HOME` in
  `~/.typeroll-agent/<hash of the data directory>` (the data directory is too
  deep for macOS's 104-byte socket paths; `limaHomeFor`),
  `limactl create --vm-type=vz --mount-none --set=<edits>
  template:docker-rootful` under the person's account, and a `docker` wrapper
  (`limactl shell … sudo docker`, paths single-quoted) that only the agent has
  on its PATH. The edits replace every port forward with rules that ignore
  all guest ports (Lima otherwise forwards every listening guest port to the
  Mac's 127.0.0.1, and the template forwards the Docker socket) and add a
  provision script that rejects container traffic to 192.168.5.2 (the Mac,
  whose loopback services Lima's user-mode network reaches) in Docker's
  `DOCKER-USER` chain, except name lookups (the same address is the VM's
  resolver), again after every Docker start (systemd `ExecStartPost`). The
  image's build context goes to `docker build -` as a tar archive on stdin,
  since the VM cannot read the Mac's files. No host folder is mounted. No administrator password and nothing outside those two folders. The VM's Linux image is verified by Lima's template digests; Docker
  inside the VM comes from Docker's signed apt repository.
- Windows: administrators enable WSL 2 with `wsl.exe --install
  --no-distribution` through UAC after their click, restart, and setup resumes
  (state in `setup.json`); others get the command for IT. Then per-user
  Podman: the pinned Podman 6.2.1 remote client zip (checksum-verified) in
  the app's data directory and `podman machine init --rootful --now
  typeroll`, used through `CONTAINER_CONNECTION=typeroll-root`.
- Linux: the exact package commands (apt: `apt-get update` then `apt-get
  install -y podman uidmap slirp4netns passt`; dnf/zypper/pacman: podman,
  passt) run through `/usr/bin/pkexec` with absolute tool paths
  (`/usr/bin/apt-get`, …; several commands in one prompt through `/bin/sh -c`
  with a fixed, quoted script) after the click, or are shown to run in a
  terminal; subordinate ids with `/usr/sbin/usermod --add-subuids
  <start>-<end> --add-subgids <start>-<end> <user>`, each range the next free
  65536-id block in `/etc/subuid` and `/etc/subgid` (never overlapping an
  existing range; only for account names usermod accepts); without sudo, a
  message for the administrator with that exact command. Without an engine
  the window says "Install Podman (or Docker Engine) to build on this
  computer."
- Windows: the Podman archive path and destination reach PowerShell's
  `Expand-Archive` as environment variables, never inside the command text.
- After setup the agent rebuilds the image, probes the sandbox and shows that
  builds are sandboxed, or that none start, with the reason.

### Verified on this Mac (Colima, Docker 29.5.2, Apple Silicon)

- Offline unit tests (`npm test`).
- Native linux/arm64 image build; the probe chose bubblewrap with the
  hardened options (custom seccomp profile, masked `/proc`, AppArmor
  unconfined); `npm run smoke:container` against a fake coordinator, storage
  and Pages candidate on an internal network (203.0.113.0/24): a static
  verification and a publication end to end in bubblewrap (render step: DNS
  `EAI_AGAIN`, direct connect `ENETUNREACH`; media step connected; `/proc` and
  `--disable-userns` fallbacks logged), a container without the sandbox
  capability building nothing, and on an agent network with internet access: before the rules the
  container reached the Mac's loopback through `host.docker.internal`, the
  VM's sshd through the gateway and a LAN address (192.168.1.1); after them
  build code in bubblewrap got `ECONNREFUSED` for the host, the gateway,
  10/8, 172.16/12, 192.168/16, 100.64/10 and 169.254/16, while public DNS and
  HTTPS worked; the uploader ran as uid 1000.
- `electron-builder --mac dir --arm64` (unsigned): the six fuses read back as
  set (`npx @electron/fuses read`), `ElectronAsarIntegrity` is in Info.plist,
  `app.asar` holds only electron-updater's tree; the app starts (mock window
  and a real start that probed the sandbox), a second start exits at once,
  and the update notice says the copy is not signed. Hardened runtime with an
  ad-hoc signature: without `allow-jit` Electron crashes; with only
  `allow-jit` it runs (`allow-unsigned-executable-memory` is not needed).
  Ad-hoc signatures have no Team ID, so library validation could only be
  exercised with a Developer ID signature.
- The managed macOS runtime (2026-12-03): the setup assistant's own path from
  download to ready in 2 minutes with a data directory in `~/Library/Application
  Support`, Docker 29.10.1 in Lima 2.3.0; the same smoke test passed inside
  that VM.
- Ubuntu 24.04 arm64 (kernel 6.8, unprivileged user namespaces restricted by
  AppArmor, 2026-12-03): the smoke test passed with rootful Docker 29.1.3,
  rootful Podman 4.9.3 and rootless Podman 4.9.3, all in bubblewrap with the
  network rules; unit tests, the CLI, the deb and the AppImage (packaged there,
  started under Xvfb, sandbox found). The arm64 AppImage needs `libz.so`
  (`zlib1g-dev`); releases ship x64.
- The headless archive on Ubuntu 24.04 arm64 with rootless Podman 4.9.3
  (2026-12-03, fake portal): pasted sign-in (a wrong address first), `service
  install`, ready with bubblewrap, after a reboot without signing in, stop,
  restart after a crash, no restart after a revocation, `logout`, `service
  uninstall`; and the smoke test with the host address rules.
- Not verified: a real site's build, rootless Docker, Docker Desktop, OrbStack,
  Windows and x64 Linux hosts, WSL setup,
  Developer ID signing, notarization and a real update, the release workflow
  and `release-macos.mjs` (never run), sign-in against a real portal.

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

- Releases come only from `main`. `.github/workflows/build-agent-release.yml`
  (manual, `version` input) refuses a version other than
  `packages/build-agent/package.json` and an existing release or tag
  `build-agent-v<version>` (it never replaces assets: no `--clobber`), builds
  Windows (signed) and Linux (unsigned) and creates a **draft** release with
  their files, never marked latest. Linux uploads only the AppImage, the deb and
  the headless archives (no `latest-linux.yml`). There is no macOS job.
- The input `windows` (on by default) leaves Windows out of a release until
  its certificate is in place. A failed Windows build still stops the release,
  and Windows is never released unsigned. A published version never gets
  Windows later: it comes with the next version.
- The Windows job and the publish job run in the GitHub environment
  `build-agent-release`. Configure it with required reviewers (release
  owners) and deployment branches limited to `main`; its secrets
  `BUILD_AGENT_WIN_CSC_LINK` and `BUILD_AGENT_WIN_CSC_KEY_PASSWORD` reach only
  the Windows job. The Windows job fails without them and checks the
  installer's Authenticode signature (`Valid`, CN Autopilot Sverige AB)
  before uploading. Switching to Azure Trusted Signing (`azureSignOptions`,
  same `publisherName`) changes only that job.
- macOS: on the Mac mini, through the signing wrapper (Developer ID
  Application identity of Autopilot Sverige AB, team `3P6C9JLJ62`, in the
  dedicated signing keychain; notarization with the app-specific password
  from the release credential profile), at the commit the draft targets:
  `node packages/build-agent/scripts/release-macos.mjs --version <x.y.z>
  [--dry-run] [--publish]`. It refuses a dirty checkout, another commit, a
  missing or already published release, missing notarization credentials and
  any macOS file name already on the release; installs dependencies without
  install scripts and packages without GitHub or 1Password access; builds with
  `--release`; checks
  every built `.app` with the same signature and notarization test the app
  uses (`macSignature`); uploads the dmg, zip, blockmaps and `latest-mac.yml`
  without overwriting; and with `--publish` publishes the draft (never
  latest), which makes the version available on every platform at once.
  macOS release builds are never made in GitHub Actions.
- Packaging flips Electron fuses in `afterPack` (`scripts/fuses.cjs`):
  RunAsNode off, EnableNodeOptionsEnvironmentVariable off,
  EnableNodeCliInspectArguments off, OnlyLoadAppFromAsar on,
  EnableEmbeddedAsarIntegrityValidation on, EnableCookieEncryption on. The
  macOS hardened runtime gets only `com.apple.security.cs.allow-jit`
  (`build/entitlements.mac.plist`, also for helpers); no
  `disable-library-validation`.
- Dependency audit (`scripts/audit-dependencies.mjs`): what the app ships
  (the production tree of `packages/build-agent`, electron-updater and its
  dependencies, plus Electron itself) blocks a release like Core's
  workspaces; electron-builder, @electron/fuses, vite and Electron's download
  helpers are build-time and only reported.
