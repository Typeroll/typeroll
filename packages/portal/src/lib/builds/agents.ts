import { fallBack, logSkipped } from '../runtime/error-log';
import { agentVersionReport } from './agent-version';
import { randomBytes } from 'node:crypto';
import { paths, isArchivedSite, type Member, type Site } from '@typeroll/shared';
import { getStore } from '../datastore';
import { ConnectionError } from '../publishing/connections';
import { rateLimit } from '../rate-limit';
import { organizationMembership } from '../organization-session';
import { resolveOwnerOrgAccess } from '../member-role';
import { accountAllowsDelegatedAccess } from '../identity/account-standing';
import { revokePersonalConnection, type ApiKeyLookupEntry } from '../api-keys';
import { equalToken, buildTasksPath, type BuildTask } from './queue';
import { sha256 } from './contract.mjs';
import { removeKeptRenderCaches } from './render-cache';
import { buildInputPath, selectionPath, agentWrittenCachePaths, type BuildInput, type BuildSelection, type RenderCachePointer } from './state';
import { normalizeLocalBuilds, siteUsesLocalBuilds, type LocalBuildSettings } from './local-builds';
import { accessDecisions } from '../access-provider';

/** An agent is online this long after its last heartbeat. */
export const AGENT_ONLINE_MS = 30_000;
/** How often an agent asks for work and the queue. */
export const AGENT_POLL_MS = 5_000;
/** How often an agent sends a heartbeat. */
export const AGENT_HEARTBEAT_MS = 10_000;
export const AGENT_MAX_CONCURRENCY = 8;
/** The steps an agent builds. Qualification stays with the cloud engine it verifies. */
export const AGENT_KINDS: ReadonlySet<string> = new Set(['publication', 'static_verification', 'media_preparation']);

export type BuildAgentReportedState = 'ready' | 'busy' | 'paused' | 'unavailable';
export interface BuildAgentActive { task: string; site_id: string; kind: string; stage: string; progress?: number }
export interface BuildAgentState {
  state: BuildAgentReportedState; slots_total: number; slots_free: number;
  /** `sandbox`: how build code is isolated; `bubblewrap`, as on cloud engines, is the only mode that builds. */
  container: { ok: boolean; engine: string; version?: string | null; sandbox?: 'bubblewrap' | null };
  active: BuildAgentActive[];
}
export interface BuildAgentScope { type: 'organization' | 'site'; site_id: string | null }
export interface BuildAgent {
  name: string; platform: 'macos' | 'windows' | 'linux'; arch: string; app_version: string;
  concurrency: number; scope: BuildAgentScope;
  /** Set at heartbeat: this release is below BUILD_AGENT_MIN_VERSION and gets no work until it updates. */
  update_required?: boolean;
  /** User id of the person who approved the agent. */
  created_by: string; created_at: string;
  secret_hash: string;
  /** The personal OAuth connection the agent was registered with; revoking it revokes the agent. */
  connection_prefix: string;
  revoked_at: string | null;
  revoked_reason?: 'revoked' | 'grant_revoked' | 'role_removed' | null;
  revoked_by?: string | null;
  /** Deactivated by an Organization owner or admin: it builds nothing until it is activated again. Its sign-in is kept. */
  deactivated_at?: string | null;
  deactivated_by?: string | null;
  /** Milliseconds since the epoch. */
  last_heartbeat_at: number | null;
  last_state: BuildAgentState | null;
}

const ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const AGENT_ID = /^ba[a-f0-9]{24}$/;
const CREDENTIAL = /^Agent (ba[a-f0-9]{24})\.([A-Za-z0-9_-]{43})$/;
export const buildAgentsPath = (org: string) => {
  if (!ID.test(org)) throw new ConnectionError('Invalid organization.', 400);
  return `organizations/${org}/build_agents`;
};
export const buildAgentPath = (org: string, id: string) => {
  if (!AGENT_ID.test(id)) throw new ConnectionError('Build agent not found.', 404, 'build_agent_not_found');
  return `${buildAgentsPath(org)}/${id}`;
};
/** Agent id → Organization, for the agent endpoints that carry no Organization. */
const indexPath = (id: string) => `build_agent_index/${id}`;
/** One agent per approved sign-in. */
const grantPath = (prefix: string) => `build_agent_grants/${prefix}`;

export const isBuildAgentId = (value: unknown): value is string => typeof value === 'string' && AGENT_ID.test(value);

export function parseAgentCredential(header: string | null | undefined): { agentId: string; secret: string } | null {
  const match = (header ?? '').match(CREDENTIAL);
  return match ? { agentId: match[1], secret: match[2] } : null;
}

export async function readLocalBuilds(org: string): Promise<LocalBuildSettings> {
  const selection = await getStore().getDoc<BuildSelection>(selectionPath(org));
  return normalizeLocalBuilds(selection?.local_builds);
}

/**
 * Whether a member who is not an Organization owner or admin administers the
 * Organization's Sites through a real role. Like requireOrganizationOwnerOrAdmin,
 * this never inherits the legacy "every member is admin" behaviour of an
 * Organization without role enforcement: the Organization must enforce roles
 * and the member's role must carry the Site `admin` permission.
 */
async function siteAdministratorByRole(org: string, userId: string, siteId?: string): Promise<boolean> {
  // With an external access provider, administering a Site is a grant on that Site (lib/access-provider).
  if (!accessDecisions().managesMembership) {
    if (!siteId) return false;
    const site = await getStore().getDoc<Site>(paths.site(org, siteId));
    return !!site && (await accessDecisions().organizationSite(userId, org, { ...site, id: siteId }))?.permission === 'admin';
  }
  const access = await resolveOwnerOrgAccess(org, userId);
  // resolveOwnerOrgAccess names a role only when the Organization enforces roles.
  return access.role !== undefined && access.permission === 'admin';
}

/**
 * Whether this person may approve, and keep, a build agent for the
 * Organization (an owner or admin) or for one of its Sites (an administrator
 * of that Site through an enforced role). A Site agent builds only a Site its
 * Organization owns.
 */
export async function mayApproveBuildAgent(userId: string, org: string, siteId: string | null): Promise<boolean> {
  const membership = await organizationMembership(userId, org);
  if (!membership) return false;
  if (['owner', 'admin'].includes(membership.role)) return siteId === null || !!await getStore().getDoc(paths.site(org, siteId));
  if (siteId === null || !await getStore().getDoc(paths.site(org, siteId))) return false;
  return siteAdministratorByRole(org, userId, siteId);
}

/**
 * The Organizations and Sites this person may approve a build agent for, for
 * the consent screen. The approval itself checks again (mayApproveBuildAgent).
 */
export async function buildAgentTargets(userId: string, organizations: Array<{ id: string; name: string; role: string }>) {
  const store = getStore();
  return (await Promise.all(organizations.map(async org => {
    const admin = ['owner', 'admin'].includes(org.role);
    const perSite = !admin && !accessDecisions().managesMembership;
    const siteAdmin = admin || perSite || await siteAdministratorByRole(org.id, userId);
    let listed = siteAdmin ? (await store.listDocs<{ name?: string; lifecycle?: unknown }>(paths.sites(org.id), { limit: 200 }))
      .filter(site => !isArchivedSite(site as never)) : [];
    // An external provider grants administration per Site.
    if (perSite) listed = (await Promise.all(listed.map(async site => await siteAdministratorByRole(org.id, userId, site.id) ? site : null))).filter(site => site !== null);
    const sites = listed.map(site => ({ id: site.id, name: site.name || site.id })).sort((a, b) => a.name.localeCompare(b.name));
    return { id: org.id, name: org.name, organization: admin, sites };
  }))).filter(org => org.organization || org.sites.length);
}

/** The Sites this agent builds now: `all`, or a list (empty when none). */
export function agentSites(agent: Pick<BuildAgent, 'scope'>, settings: LocalBuildSettings): 'all' | string[] {
  if (!settings.enabled) return [];
  if (agent.scope.type === 'site') return agent.scope.site_id && siteUsesLocalBuilds(settings, agent.scope.site_id) ? [agent.scope.site_id] : [];
  return settings.sites === 'all' ? 'all' : [...settings.sites];
}

function agentAllowsSite(agent: Pick<BuildAgent, 'scope'>, settings: LocalBuildSettings, siteId: string) {
  const sites = agentSites(agent, settings);
  return sites === 'all' || sites.includes(siteId);
}

export function agentOnline(agent: Pick<BuildAgent, 'revoked_at' | 'last_heartbeat_at'>, now = Date.now()) {
  return !agent.revoked_at && typeof agent.last_heartbeat_at === 'number' && agent.last_heartbeat_at <= now + 5000 && now - agent.last_heartbeat_at < AGENT_ONLINE_MS;
}

/** Online, reporting a working container and a free slot. */
export function agentReady(agent: BuildAgent, now = Date.now()) {
  const state = agent.last_state;
  return agentOnline(agent, now) && !agent.deactivated_at && !agent.update_required && !!state && ['ready', 'busy'].includes(state.state) && state.container.ok && state.slots_free > 0;
}

// ─── Registration ──────────────────────────────────────────────────────────

const PLATFORMS: Record<string, BuildAgent['platform']> = { darwin: 'macos', macos: 'macos', win32: 'windows', windows: 'windows', linux: 'linux' };
const text = (value: unknown, max: number) => typeof value === 'string' && value.trim().length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : null;

function registrationInput(body: Record<string, unknown>, target: { org_id: string; site_id: string | null }) {
  const name = text(body.name, 80);
  const platform = typeof body.platform === 'string' ? PLATFORMS[body.platform] : undefined;
  const arch = typeof body.arch === 'string' && /^[a-z0-9_]{1,16}$/.test(body.arch) ? body.arch : null;
  const version = typeof body.app_version === 'string' && /^[0-9A-Za-z.+-]{1,40}$/.test(body.app_version) ? body.app_version : null;
  const concurrency = body.concurrency === undefined ? 1 : body.concurrency;
  if (!name) throw new ConnectionError('name is required (at most 80 characters).', 400, 'build_agent_invalid');
  if (!platform) throw new ConnectionError('platform must be macos, windows or linux.', 400, 'build_agent_invalid');
  if (!arch || !version) throw new ConnectionError('arch and app_version are required.', 400, 'build_agent_invalid');
  if (typeof concurrency !== 'number' || !Number.isSafeInteger(concurrency) || concurrency < 1 || concurrency > AGENT_MAX_CONCURRENCY)
    throw new ConnectionError(`concurrency must be a whole number from 1 to ${AGENT_MAX_CONCURRENCY}.`, 400, 'build_agent_invalid');
  // The approval decides the scope: a Site approval always registers that
  // Site's agent (the app learns which from the answer); an Organization
  // approval registers an Organization agent, or one of its Sites' agents when
  // the app asks for a Site.
  const scope = body.scope as { type?: unknown; site_id?: unknown } | undefined;
  if (scope !== undefined && (!scope || typeof scope !== 'object' || !['organization', 'site'].includes(scope.type as string)))
    throw new ConnectionError('scope.type must be organization or site.', 400, 'build_agent_invalid');
  const type = target.site_id ? 'site' : scope?.type === 'site' ? 'site' : 'organization';
  const siteId = target.site_id ?? (type === 'site' ? scope?.site_id : null);
  if (type === 'site' && (typeof siteId !== 'string' || !ID.test(siteId))) throw new ConnectionError('scope.site_id is required for a Site agent.', 400, 'build_agent_invalid');
  if (target.site_id && scope?.site_id !== undefined && scope.site_id !== target.site_id)
    throw new ConnectionError('This sign-in was approved for another Site. Sign in again from the app for this Site.', 403, 'build_agent_scope_mismatch');
  return { name, platform, arch, app_version: version, concurrency, scope: { type, site_id: siteId as string | null } satisfies BuildAgentScope };
}

/**
 * Register a build agent for the Organization or Site a `build_agent` grant
 * was approved for. The secret is returned once and stored only as a hash.
 */
export async function registerBuildAgent(grant: { userId: string; prefix: string; target: { org_id: string; site_id: string | null } }, body: Record<string, unknown>, now = Date.now()) {
  const org = grant.target.org_id;
  const input = registrationInput(body, grant.target);
  if (!(await rateLimit(`build-agent-register:${grant.userId}`, 10, 3_600_000)).allowed) throw new ConnectionError('Too many build agent registrations. Try again later.', 429);
  if (!await mayApproveBuildAgent(grant.userId, org, input.scope.site_id))
    throw new ConnectionError(input.scope.type === 'site' ? 'Only an administrator of this Site can register its build agent.' : 'Only an Organization owner or admin can register an Organization build agent.', 403, 'build_agent_forbidden');
  const id = `ba${randomBytes(12).toString('hex')}`, secret = randomBytes(32).toString('base64url');
  const store = getStore();
  if (!await store.createDocIfMissing(grantPath(grant.prefix), { org_id: org, agent_id: id, created_at: new Date(now).toISOString() }))
    throw new ConnectionError('This sign-in already registered a build agent. Sign in again from the app to register another.', 409, 'build_agent_grant_used');
  const agent: BuildAgent = { ...input, created_by: grant.userId, created_at: new Date(now).toISOString(), secret_hash: sha256(secret), connection_prefix: grant.prefix,
    revoked_at: null, revoked_reason: null, revoked_by: null, last_heartbeat_at: null, last_state: null };
  await store.setDoc(buildAgentPath(org, id), agent);
  await store.setDoc(indexPath(id), { org_id: org });
  console.info(JSON.stringify({ event: 'build_agent_registered', org_id: org, agent_id: id, scope: input.scope.type, site_id: input.scope.site_id }));
  const [orgDoc, siteDoc] = await Promise.all([store.getDoc<{ name?: string }>(paths.org(org)), input.scope.site_id ? store.getDoc<{ name?: string }>(paths.site(org, input.scope.site_id)) : null]);
  return { agent_id: id, org_id: org, ...(input.scope.site_id ? { site_id: input.scope.site_id } : {}), agent_secret: secret,
    scope: input.scope, org_name: orgDoc?.name ?? org, ...(input.scope.site_id ? { site_name: siteDoc?.name ?? input.scope.site_id } : {}),
    poll_ms: AGENT_POLL_MS, heartbeat_ms: AGENT_HEARTBEAT_MS };
}

// ─── Authentication ────────────────────────────────────────────────────────

const authFailure = () => new ConnectionError('Build agent authentication failed.', 401, 'build_agent_unauthorized');

/** Why an agent's approval no longer holds, or null while it does. */
async function grantProblem(org: string, agent: BuildAgent): Promise<'grant_revoked' | 'role_removed' | null> {
  const lookup = await getStore().getDoc<ApiKeyLookupEntry>(paths.apiKeyLookupEntry(agent.connection_prefix));
  if (!lookup || lookup.revoked_at || lookup.personal_user_id !== agent.created_by) return 'grant_revoked';
  if (lookup.expires_at && Date.now() >= Date.parse(lookup.expires_at)) return 'grant_revoked';
  if (!await accountAllowsDelegatedAccess(agent.created_by, Date.parse(lookup.oauth_created_at || ''))) return 'grant_revoked';
  return await mayApproveBuildAgent(agent.created_by, org, agent.scope.type === 'site' ? agent.scope.site_id : null) ? null : 'role_removed';
}

export interface AuthenticatedAgent { org: string; id: string; agent: BuildAgent; revoked: boolean }

/**
 * Authenticate `Authorization: Agent <id>.<secret>`. A known agent with the
 * right secret authenticates even when revoked (`revoked: true`), so it can be
 * told to stop. With `checkGrant`, an agent whose OAuth grant was revoked or
 * whose approver lost the required role is revoked now.
 */
export async function authenticateBuildAgent(header: string | null | undefined, options: { org?: string; agentId?: string; checkGrant?: boolean } = {}): Promise<AuthenticatedAgent> {
  const credential = parseAgentCredential(header);
  if (!credential || (options.agentId && options.agentId !== credential.agentId)) throw authFailure();
  const store = getStore();
  const org = options.org ?? (await store.getDoc<{ org_id: string }>(indexPath(credential.agentId)))?.org_id;
  if (!org || !ID.test(org)) throw authFailure();
  const agent = await store.getDoc<BuildAgent>(buildAgentPath(org, credential.agentId));
  if (!agent || !equalToken(credential.secret, agent.secret_hash)) throw authFailure();
  if (agent.revoked_at) return { org, id: credential.agentId, agent, revoked: true };
  const problem = options.checkGrant ? await grantProblem(org, agent) : null;
  if (problem) {
    await revokeAgentRecord(org, credential.agentId, problem, null);
    const current = await store.getDoc<BuildAgent>(buildAgentPath(org, credential.agentId));
    return { org, id: credential.agentId, agent: current?.revoked_at ? current : { ...agent, revoked_at: new Date().toISOString(), revoked_reason: problem }, revoked: true };
  }
  return { org, id: credential.agentId, agent, revoked: false };
}

/** Why an authenticated agent is revoked, for its heartbeat and claim answers. */
export const agentRevokedReason = (agent: Pick<BuildAgent, 'revoked_reason'>) => agent.revoked_reason ?? 'revoked';

async function revokeAgentRecord(org: string, id: string, reason: NonNullable<BuildAgent['revoked_reason']>, by: string | null) {
  const revoked = await getStore().compareAndUpdateDoc<BuildAgent>(buildAgentPath(org, id), current => !current.revoked_at,
    { revoked_at: new Date().toISOString(), revoked_reason: reason, revoked_by: by });
  if (revoked) {
    console.info(JSON.stringify({ event: 'build_agent_revoked', org_id: org, agent_id: id, reason }));
    await removeAgentCachePointers(org, id);
  }
  return revoked;
}

/**
 * Remove the render and asset cache pointers a revoked agent wrote, so no
 * other agent builds on its output (cloud engines ignore agent pointers
 * anyway). Bounded: at most 100 per collection, found by the top-level
 * `writer_agent_id`; a pointer replaced meanwhile by another build is kept.
 * Best effort: losing a cache pointer only costs a full build.
 */
export async function removeAgentCachePointers(org: string, id: string) {
  const store = getStore();
  let removed = 0;
  for (const collection of agentWrittenCachePaths(org)) {
    try {
      const pointers = await store.listDocs<RenderCachePointer>(collection, { filters: [{ field: 'writer_agent_id', op: '==', value: id }], limit: 100 });
      for (const pointer of pointers) {
        const path = `${collection}/${pointer.id}`;
        const current = await store.getDoc<RenderCachePointer>(path);
        if (current?.writer_agent_id === id && current.key === pointer.key && current.lease === pointer.lease) { await store.deleteDoc(path); removed++; await removeKeptRenderCaches(org, [{ path, pointer: current }]); }
      }
    } catch { console.warn(JSON.stringify({ event: 'build_agent_cache_cleanup_failed', org_id: org, agent_id: id })); }
  }
  if (removed) console.info(JSON.stringify({ event: 'build_agent_cache_pointers_removed', org_id: org, agent_id: id, removed }));
  return removed;
}

/** Revoke an agent and the sign-in it was registered with. Its claimed steps keep their leases until they expire. */
export async function revokeBuildAgent(org: string, id: string, by: string | null) {
  const store = getStore(), path = buildAgentPath(org, id);
  const agent = await store.getDoc<BuildAgent>(path);
  if (!agent) throw new ConnectionError('Build agent not found.', 404, 'build_agent_not_found');
  await revokeAgentRecord(org, id, 'revoked', by);
  try { await revokePersonalConnection(agent.created_by, agent.connection_prefix); } catch (error) { logSkipped('agents/revokeBuildAgent/revokePersonalConnection', error); /* The agent record is already revoked. */ }
  return describeBuildAgent(org, id, (await store.getDoc<BuildAgent>(path))!);
}

/**
 * Deactivate an agent, or activate it again. A deactivated agent keeps its
 * sign-in and its heartbeat, gets no work, and its running steps stop at their
 * next lease call; giving them back is still allowed.
 */
export async function setBuildAgentActive(org: string, id: string, active: boolean, by: string | null) {
  const store = getStore(), path = buildAgentPath(org, id);
  if (!await store.getDoc<BuildAgent>(path)) throw new ConnectionError('Build agent not found.', 404, 'build_agent_not_found');
  const changed = await store.compareAndUpdateDoc<BuildAgent>(path, current => !current.revoked_at && Boolean(current.deactivated_at) === active,
    active ? { deactivated_at: null, deactivated_by: null } : { deactivated_at: new Date().toISOString(), deactivated_by: by });
  const agent = (await store.getDoc<BuildAgent>(path))!;
  if (agent.revoked_at) throw new ConnectionError('This build agent was revoked. Sign in from the app on that computer to connect it again.', 409, 'build_agent_revoked', { reason: agentRevokedReason(agent) });
  if (changed) console.info(JSON.stringify({ event: active ? 'build_agent_activated' : 'build_agent_deactivated', org_id: org, agent_id: id }));
  return describeBuildAgent(org, id, agent);
}

/**
 * Lease calls of a step an agent claimed stop once that agent is deactivated or revoked, its
 * sign-in ends, or the person who approved it loses the required role. The
 * last two revoke the agent here, without waiting for its next heartbeat.
 */
export async function assertBuildAgentActive(org: string, id: string) {
  const refused = (reason: NonNullable<BuildAgent['revoked_reason']>) => new ConnectionError('This build agent was revoked.', 409, 'build_agent_revoked', { reason });
  const agent = AGENT_ID.test(id) ? await getStore().getDoc<BuildAgent>(buildAgentPath(org, id)) : null;
  if (!agent) throw refused('revoked');
  if (agent.revoked_at) throw refused(agentRevokedReason(agent));
  const problem = await grantProblem(org, agent);
  if (problem) {
    await revokeAgentRecord(org, id, problem, null);
    throw refused(problem);
  }
  if (agent.deactivated_at) throw new ConnectionError('This build agent is deactivated.', 409, 'build_agent_deactivated');
}

export async function limitAgent(org: string, id: string, action: 'heartbeat' | 'queue' | 'claim') {
  const limits = { heartbeat: 20, queue: 30, claim: 30 } as const;
  if (!(await rateLimit(`build-agent-${action}:${id}`, limits[action], 60_000, { scope: `organizations/${org}` })).allowed)
    throw new ConnectionError('Too many build agent requests.', 429, 'build_agent_rate_limited');
}

// ─── Heartbeat ─────────────────────────────────────────────────────────────

function heartbeatState(body: Record<string, unknown>): BuildAgentState {
  const invalid = (detail: string) => new ConnectionError(`Invalid heartbeat: ${detail}.`, 400, 'build_agent_invalid');
  const state = body.state;
  if (!['ready', 'busy', 'paused', 'unavailable'].includes(state as string)) throw invalid('state must be ready, busy, paused or unavailable');
  const total = body.slots_total, free = body.slots_free;
  if (typeof total !== 'number' || !Number.isSafeInteger(total) || total < 1 || total > AGENT_MAX_CONCURRENCY) throw invalid(`slots_total must be 1 to ${AGENT_MAX_CONCURRENCY}`);
  if (typeof free !== 'number' || !Number.isSafeInteger(free) || free < 0 || free > total) throw invalid('slots_free must be 0 to slots_total');
  const container = body.container as Record<string, unknown> | undefined;
  const engine = text(container?.engine, 40);
  if (!container || typeof container.ok !== 'boolean' || !engine) throw invalid('container needs ok and engine');
  const version = container.version === undefined ? undefined : text(container.version, 80);
  if (container.version !== undefined && !version) throw invalid('container.version');
  if (container.sandbox !== undefined && container.sandbox !== 'bubblewrap') throw invalid('container.sandbox');
  const sandbox = container.sandbox as 'bubblewrap' | undefined;
  const active = body.active === undefined ? [] : body.active;
  if (!Array.isArray(active) || active.length > AGENT_MAX_CONCURRENCY) throw invalid(`active lists at most ${AGENT_MAX_CONCURRENCY} steps`);
  return { state: state as BuildAgentReportedState, slots_total: total, slots_free: free,
    container: { ok: container.ok, engine, ...(version ? { version } : {}), ...(sandbox ? { sandbox } : {}) },
    active: active.map(entry => {
      const value = entry as Record<string, unknown>;
      const progress = value?.progress;
      if (!value || typeof value.task !== 'string' || !/^[a-f0-9]{64}$/.test(value.task) || typeof value.site_id !== 'string' || !ID.test(value.site_id) ||
          typeof value.kind !== 'string' || !AGENT_KINDS.has(value.kind) || (value.stage !== undefined && !text(value.stage, 40)) ||
          (progress !== undefined && (typeof progress !== 'number' || !(progress >= 0 && progress <= 1)))) throw invalid('active entry');
      return { task: value.task, site_id: value.site_id, kind: value.kind, stage: text(value.stage, 40) ?? 'build', ...(progress !== undefined ? { progress: progress as number } : {}) };
    }) };
}

/** Record an agent's state. A revoked agent is answered `revoked: true` and records nothing. */
export async function agentHeartbeat(auth: AuthenticatedAgent, body: Record<string, unknown>, now = Date.now(), version: string | null = null) {
  const settings = await readLocalBuilds(auth.org);
  const versions = agentVersionReport(version);
  if (auth.revoked) return { enabled_sites: [] as string[], fallback_ms: settings.fallback_ms, poll_ms: AGENT_POLL_MS, revoked: true, reason: agentRevokedReason(auth.agent), ...versions };
  await limitAgent(auth.org, auth.id, 'heartbeat');
  const state = heartbeatState(body);
  const saved = await getStore().compareAndUpdateDoc<BuildAgent>(buildAgentPath(auth.org, auth.id), current => !current.revoked_at,
    { last_heartbeat_at: now,
      // Null for what this report leaves out: the datastore merges, so the earlier value would stay.
      last_state: { ...state, container: { version: null, sandbox: null, ...state.container } }, concurrency: state.slots_total, ...(version ? { app_version: version } : {}), update_required: versions.update_required });
  if (!saved) return { enabled_sites: [] as string[], fallback_ms: settings.fallback_ms, poll_ms: AGENT_POLL_MS, revoked: true,
    reason: agentRevokedReason((await getStore().getDoc<BuildAgent>(buildAgentPath(auth.org, auth.id))) ?? auth.agent), ...versions };
  const deactivated = Boolean(auth.agent.deactivated_at);
  return { enabled_sites: deactivated ? [] : agentSites(auth.agent, settings), fallback_ms: settings.fallback_ms, poll_ms: AGENT_POLL_MS, revoked: false, deactivated, ...versions };
}

// ─── Coordinator ───────────────────────────────────────────────────────────

/**
 * Whether a queued step of this Site and kind should wait for a local agent:
 * the Site is enabled for local builds and an agent that may build it is
 * online with a free slot. Returns the settings when it should.
 */
export async function readyAgentFor(org: string, siteId: string, kind: string, now = Date.now()): Promise<LocalBuildSettings | null> {
  if (!AGENT_KINDS.has(kind)) return null;
  const settings = await readLocalBuilds(org);
  if (!siteUsesLocalBuilds(settings, siteId)) return null;
  const agents = await getStore().listDocs<BuildAgent>(buildAgentsPath(org), { limit: 100 });
  return agents.some(agent => agentReady(agent, now) && agentAllowsSite(agent, settings, siteId)) ? settings : null;
}

/** Steps this agent holds now, by its recorded runner. */
async function agentRunningSteps(org: string, id: string, now = Date.now()) {
  const tasks = await getStore().listDocs<BuildTask>(buildTasksPath(org), { filters: [{ field: 'status', op: '==', value: 'running' }], limit: 100 });
  return tasks.filter(task => task.runner?.type === 'agent' && task.runner.agent_id === id && task.lease_until > now).length;
}

/** The claim filter for this agent, or null when it may not claim now (deactivated, no enabled Site, or every slot is in use). */
export async function agentClaimFilter(auth: AuthenticatedAgent, now = Date.now()) {
  if (auth.agent.deactivated_at) return null;
  const settings = await readLocalBuilds(auth.org);
  const sites = agentSites(auth.agent, settings);
  if (sites !== 'all' && !sites.length) return null;
  if (await agentRunningSteps(auth.org, auth.id, now) >= Math.max(1, Math.min(AGENT_MAX_CONCURRENCY, auth.agent.concurrency))) return null;
  return { agent_id: auth.id, name: auth.agent.name, sites: sites === 'all' ? 'all' as const : new Set(sites), kinds: AGENT_KINDS };
}

// ─── Queue and management views ────────────────────────────────────────────

const iso = (ms: number | null | undefined) => typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null;

/** The Organization's queued and running steps of the Sites this agent builds. */
export async function agentQueue(auth: AuthenticatedAgent, now = Date.now()) {
  const store = getStore();
  const settings = await readLocalBuilds(auth.org);
  const tasks = await store.listDocs<BuildTask>(buildTasksPath(auth.org), { filters: [{ field: 'status', op: 'in', value: ['queued', 'running'] }], limit: 100 });
  const names = new Map<string, string>();
  const siteName = async (id: string) => {
    if (!names.has(id)) names.set(id, (await store.getDoc<{ name?: string }>(paths.site(auth.org, id)))?.name ?? id);
    return names.get(id)!;
  };
  const agents = new Map<string, BuildAgent | null>();
  const agentState = async (id: string) => {
    if (!agents.has(id)) agents.set(id, isBuildAgentId(id) ? await store.getDoc<BuildAgent>(buildAgentPath(auth.org, id)) : null);
    return agents.get(id) ?? null;
  };
  const entries = await Promise.all(tasks.filter(task => agentAllowsSite(auth.agent, settings, task.identity.site_id)).map(async ({ id, ...rest }) => {
    const task = rest as BuildTask;
    const input = await store.getDoc<BuildInput>(buildInputPath(auth.org, id));
    if (!input || !AGENT_KINDS.has(input.kind)) return null;
    const runnerAgent = task.status === 'running' && task.runner?.type === 'agent' && task.runner.agent_id ? await agentState(task.runner.agent_id) : null;
    const reported = runnerAgent?.last_state?.active.find(entry => entry.task === id);
    const media = task.media_total ? Math.min(1, (task.media_cursor ?? 0) / task.media_total) : undefined;
    return { task: id, site_id: task.identity.site_id, site_name: await siteName(task.identity.site_id), kind: input.kind, status: task.status,
      runner: task.status === 'running' && task.runner?.type === 'agent' ? { type: 'agent' as const, agent_id: task.runner.agent_id, name: task.runner.name }
        : { type: input.provider === 'github' ? 'github' as const : 'cloudflare' as const },
      queued_at: iso(task.queued_at ?? task.created_at),
      ...(task.status === 'running' && task.claimed_at ? { started_at: iso(task.claimed_at) } : {}),
      ...(task.status === 'queued' && (input.agent_hold_until ?? 0) > now ? { held_until: iso(input.agent_hold_until) } : {}),
      ...(reported ? { stage: reported.stage } : task.status === 'queued' ? { stage: 'queued' } : {}),
      ...(reported?.progress !== undefined ? { progress: reported.progress } : media !== undefined ? { progress: media } : {}) };
  }));
  return { queue: entries.filter(entry => entry !== null).sort((a, b) => (a!.queued_at ?? '').localeCompare(b!.queued_at ?? '')) };
}

export type BuildAgentStatus = 'online' | 'busy' | 'offline' | 'deactivated' | 'revoked';

async function describeBuildAgent(org: string, id: string, agent: BuildAgent, now = Date.now(), siteNames = new Map<string, string>()) {
  const store = getStore();
  const siteName = async (siteId: string) => {
    if (!siteNames.has(siteId)) siteNames.set(siteId, (await store.getDoc<{ name?: string }>(paths.site(org, siteId)))?.name ?? siteId);
    return siteNames.get(siteId)!;
  };
  const online = agentOnline(agent, now);
  const state = agent.last_state;
  const status: BuildAgentStatus = agent.revoked_at ? 'revoked' : agent.deactivated_at ? 'deactivated' : !online ? 'offline'
    : state && (state.state === 'busy' || state.slots_free === 0 || state.active.length > 0) ? 'busy' : 'online';
  const member = await store.getDoc<Member>(`${paths.members(org)}/${agent.created_by}`).catch(fallBack('agents/describeBuildAgent/getDoc', null));
  return { id, name: agent.name, platform: agent.platform, arch: agent.arch, app_version: agent.app_version, update_required: agent.update_required === true, concurrency: agent.concurrency,
    scope: { type: agent.scope.type, ...(agent.scope.site_id ? { site_id: agent.scope.site_id, site_name: await siteName(agent.scope.site_id) } : {}) },
    created_by: agent.created_by, ...(member?.email ? { created_by_email: member.email } : {}), created_at: agent.created_at,
    status, online, reported_state: online ? state?.state ?? null : null,
    last_heartbeat_at: iso(agent.last_heartbeat_at),
    slots_total: state?.slots_total ?? agent.concurrency, slots_free: online ? state?.slots_free ?? 0 : 0,
    container: state?.container ?? null,
    current_work: online && state ? await Promise.all(state.active.map(async entry => ({ ...entry, site_name: await siteName(entry.site_id) }))) : [],
    deactivated_at: agent.deactivated_at ?? null, revoked_at: agent.revoked_at, ...(agent.revoked_at ? { revoked_reason: agent.revoked_reason ?? 'revoked' } : {}) };
}
export type BuildAgentSummary = Awaited<ReturnType<typeof describeBuildAgent>>;

/** Every agent of the Organization with its online state, newest first. Never returns secrets. */
export async function listBuildAgents(org: string, now = Date.now()) {
  const agents = await getStore().listDocs<BuildAgent>(buildAgentsPath(org), { limit: 100 });
  const names = new Map<string, string>();
  const summaries = await Promise.all(agents.map(({ id, ...agent }) => describeBuildAgent(org, id, agent as BuildAgent, now, names)));
  // `revision` is the build selection revision that saving local_builds (POST publishing/builds) needs.
  const selection = await getStore().getDoc<BuildSelection>(selectionPath(org));
  return { agents: summaries.sort((a, b) => Number(a.status === 'revoked') - Number(b.status === 'revoked') || b.created_at.localeCompare(a.created_at)),
    local_builds: normalizeLocalBuilds(selection?.local_builds), revision: selection?.revision ?? 'initial', online_window_ms: AGENT_ONLINE_MS };
}

export async function readBuildAgent(org: string, id: string, now = Date.now()) {
  const agent = await getStore().getDoc<BuildAgent>(buildAgentPath(org, id));
  if (!agent) throw new ConnectionError('Build agent not found.', 404, 'build_agent_not_found');
  return describeBuildAgent(org, id, agent, now);
}
