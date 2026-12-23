import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILD_AGENT_MIN_VERSION, BUILD_AGENT_LATEST_VERSION, compareVersions } from '../../lib/builds/agent-version';
import { readFileSync } from 'node:fs';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { OrganizationBuildQueue, buildTasksPath, type BuildTask } from '../../lib/builds/queue';
import { buildInputPath, engineConfigurationPath, selectionPath, type BuildInput, type EngineConfiguration } from '../../lib/builds/state';
import { encodeSource, sha256, BUILD_PROTOCOL, BUILD_RUNTIME, type BuildIdentity } from '../../lib/builds/contract.mjs';
import { createPersonalConnection, revokePersonalConnection } from '../../lib/api-keys';

// Build storage, media grants and the Cloudflare provider are fakes: these tests never reach the network.
const storage = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), grants: vi.fn(async (key: string, write = false) => `https://storage.invalid/${key}?write=${write}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, fn: any) => fn({ account: 'a'.repeat(32),
  read: async (key: string) => { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); return bytes; }, grant: storage.grants }) }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
const provider = vi.hoisted(() => ({ dispatch: vi.fn(async () => 'b'.repeat(8) + '-2222-2222-2222-' + 'b'.repeat(12)) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => async () => ({ status: 'running' }) }));
vi.mock('../../lib/builds/cloudflare', async original => ({ ...await original<typeof import('../../lib/builds/cloudflare')>(), dispatchCloudflareBuild: provider.dispatch }));

const { runnerRequest } = await import('../../lib/builds/runner-http');
const { dispatchPendingBuild, prewarmBuildRunner } = await import('../../lib/builds/jobs');
const { readBuildQueue } = await import('../../lib/builds/queue-state');
const agents = await import('../../lib/builds/agents');
const { configureBuildSettings, readBuildSettings } = await import('../../lib/builds/selection');
const { POST: heartbeatRoute } = await import('../../pages/api/build-agents/[agentId]/heartbeat');
const { POST: signOutRoute } = await import('../../pages/api/build-agents/[agentId]/sign-out');
const { GET: queueRoute } = await import('../../pages/api/build-agents/[agentId]/queue');

const org = 'org', runnerToken = 'r'.repeat(43);
const start = Date.parse('2026-12-02T10:00:00.000Z');
let now = start;
const advance = (ms: number) => { now += ms; vi.setSystemTime(now); };
const engine: EngineConfiguration = { revision: 'engine-1', status: 'ready', provider: 'cloudflare', account_id: 'a'.repeat(32), installation_id: 'installation', owner: 'owner',
  worker_tag: 'worker', trigger_uuid: 't'.repeat(36), runner_commit: 'c'.repeat(40), token_hash: sha256(runnerToken), encrypted_token: '', setup_lease_until: 0 };
const source = encodeSource({ 'publication.json': JSON.stringify({ publication_id: 'b'.repeat(64) }) });

async function enqueue(site: string, job: string, kind: BuildInput['kind'] = 'publication') {
  const identity: BuildIdentity = { protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, org_id: org, site_id: site, version_id: 'main', job_id: job,
    publication_id: 'b'.repeat(64), source_sha256: sha256(source), commit: 'c'.repeat(40), branch: 'main' };
  const { key } = await new OrganizationBuildQueue(getStore(), () => now).enqueue(identity, engine.revision);
  await getStore().setDoc(buildInputPath(org, key), { kind, provider: 'cloudflare', source_key: 'builds/org/sources/source.json', storage_account_id: 'a'.repeat(32),
    validation_source_sha256: 'd'.repeat(64), validation_configuration_sha256: 'e'.repeat(64) } satisfies BuildInput);
  await getStore().setDoc(paths.deploy(org, site, job), { id: job, status: 'running', version_id: 'main', git_publication: { build_task_key: key } });
  return key;
}
const task = async (key: string) => (await getStore().getDoc<BuildTask>(`${buildTasksPath(org)}/${key}`))!;
const input = async (key: string) => (await getStore().getDoc<BuildInput>(buildInputPath(org, key)))!;

async function register(options: { user?: string; site?: string | null; body?: Record<string, unknown> } = {}) {
  const user = options.user ?? 'owner-person';
  const connection = await createPersonalConnection(user, 'Build agent: 127.0.0.1:5000', 'oauth', { allowed_org_ids: [org], read_only: true });
  const registered = await agents.registerBuildAgent({ userId: user, prefix: connection.prefix, target: { org_id: org, site_id: options.site ?? null } },
    { name: 'Studio Mac', platform: 'darwin', arch: 'arm64', app_version: '0.1.0', concurrency: 1, ...options.body });
  return { ...registered, connection, credential: `Agent ${registered.agent_id}.${registered.agent_secret}` };
}
const heartbeatBody = (changes: Record<string, unknown> = {}) => ({ state: 'ready', slots_total: 1, slots_free: 1, container: { ok: true, engine: 'docker', version: '27.1' }, active: [], ...changes });
async function heartbeat(agent: { agent_id: string; credential: string }, body: Record<string, unknown> = heartbeatBody(), version: string | null = BUILD_AGENT_MIN_VERSION) {
  return heartbeatRoute({ request: new Request(`https://portal.test/api/build-agents/${agent.agent_id}/heartbeat`, { method: 'POST',
    headers: { Authorization: agent.credential, 'Content-Type': 'application/json', ...(version ? { 'Typeroll-Build-Agent-Version': version } : {}) }, body: JSON.stringify(body) }), params: { agentId: agent.agent_id } } as never) as Promise<Response>;
}
async function queue(agent: { agent_id: string; credential: string }) {
  return queueRoute({ request: new Request(`https://portal.test/api/build-agents/${agent.agent_id}/queue`, { headers: { Authorization: agent.credential } }), params: { agentId: agent.agent_id } } as never) as Promise<Response>;
}
const runner = (action: string, authorization: string, data: Record<string, unknown> = {}, version: string | null = BUILD_AGENT_MIN_VERSION) => runnerRequest(new Request(`https://portal.test/api/builds/runner/${org}/${action}`, {
  method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json', ...(version ? { 'Typeroll-Build-Agent-Version': version } : {}) }, body: JSON.stringify(data) }), org, action);
const agentClaim = (credential: string, version: string | null = BUILD_AGENT_MIN_VERSION) => runner('claim', credential, { provider: 'agent', protocol: BUILD_PROTOCOL }, version);
async function localBuilds(settings: Record<string, unknown>) {
  const { selection } = await readBuildSettings(org);
  return configureBuildSettings(org, { action: 'local_builds', revision: selection.revision, ...settings });
}

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks(); storage.objects.clear();
  now = start; vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(start);
  const store = getStore();
  storage.objects.set('builds/org/sources/source.json', source);
  await store.setDoc(paths.org(org), { name: 'Example Organization', roles_enforced: true });
  await store.setDoc(`${paths.members(org)}/owner-person`, { role: 'owner', email: 'owner@example.test' });
  await store.setDoc(`${paths.members(org)}/editor-person`, { role: 'editor', email: 'editor@example.test' });
  await store.setDoc(paths.site(org, 'site'), { name: 'Main Site' });
  await store.setDoc(paths.site(org, 'other'), { name: 'Other Site' });
  await store.setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', cloudflare: { account_id: 'a'.repeat(32) } });
  await store.setDoc(connectionPath(org, 'github'), { status: 'connected', github: { installation_id: 'installation' } });
  await store.setDoc(engineConfigurationPath(org), engine);
  await store.setDoc(selectionPath(org), { provider: 'cloudflare', revision: 'selection-1' });
});
afterEach(() => { vi.useRealTimers(); });

describe('registration', () => {
  it('registers an Organization agent once per approval and stores only a hash of its secret', async () => {
    const agent = await register();
    expect(agent).toMatchObject({ org_id: org, scope: { type: 'organization', site_id: null }, org_name: 'Example Organization', poll_ms: 5000 });
    expect(agent.agent_id).toMatch(/^ba[a-f0-9]{24}$/);
    expect(agent.agent_secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const stored = await getStore().getDoc<Record<string, unknown>>(agents.buildAgentPath(org, agent.agent_id));
    expect(stored).toMatchObject({ platform: 'macos', concurrency: 1, created_by: 'owner-person', revoked_at: null, secret_hash: sha256(agent.agent_secret) });
    expect(JSON.stringify(stored)).not.toContain(agent.agent_secret);
    await expect(agents.registerBuildAgent({ userId: 'owner-person', prefix: agent.connection.prefix, target: { org_id: org, site_id: null } },
      { name: 'Again', platform: 'linux', arch: 'x64', app_version: '0.1.0' })).rejects.toMatchObject({ status: 409, code: 'build_agent_grant_used' });
  });

  it('requires an owner or admin for an Organization agent and a Site administrator for a Site agent', async () => {
    await expect(register({ user: 'editor-person' })).rejects.toMatchObject({ status: 403, code: 'build_agent_forbidden' });
    await expect(register({ user: 'editor-person', site: 'site' })).rejects.toMatchObject({ status: 403 });
    await expect(register({ user: 'stranger', site: 'site' })).rejects.toMatchObject({ status: 403 });
    // Without role enforcement every member administers the Organization's Sites elsewhere, but a build
    // agent needs an owner or admin, or a role with the Site admin permission in an Organization that enforces roles.
    await getStore().updateDoc(paths.org(org), { roles_enforced: false });
    await expect(register({ user: 'editor-person', site: 'site' })).rejects.toMatchObject({ status: 403, code: 'build_agent_forbidden' });
    await expect(register({ user: 'editor-person' })).rejects.toMatchObject({ status: 403 });
    expect(await register({ site: 'site' })).toMatchObject({ scope: { type: 'site', site_id: 'site' }, site_name: 'Main Site' });
  });

  it('lets the approval decide the scope and refuses another Site or bad input', async () => {
    expect(await register({ site: 'site', body: { scope: { type: 'organization' } } })).toMatchObject({ site_id: 'site', scope: { type: 'site', site_id: 'site' } });
    await expect(register({ site: 'site', body: { scope: { type: 'site', site_id: 'other' } } })).rejects.toMatchObject({ code: 'build_agent_scope_mismatch' });
    expect(await register({ body: { scope: { type: 'site', site_id: 'other' } } })).toMatchObject({ scope: { type: 'site', site_id: 'other' } });
    await expect(register({ body: { scope: { type: 'site', site_id: 'missing' } } })).rejects.toMatchObject({ status: 403 });
    await expect(register({ body: { concurrency: 9 } })).rejects.toMatchObject({ status: 400, code: 'build_agent_invalid' });
    await expect(register({ body: { platform: 'amiga' } })).rejects.toMatchObject({ status: 400 });
  });
});

describe('credentials and revocation', () => {
  it('accepts only its own id and secret, compared as a hash', async () => {
    const agent = await register();
    expect((await heartbeat(agent)).status).toBe(200);
    expect((await heartbeat({ ...agent, credential: `Agent ${agent.agent_id}.${'x'.repeat(43)}` })).status).toBe(401);
    expect((await heartbeat({ ...agent, credential: `Bearer ${agent.agent_secret}` })).status).toBe(401);
    expect((await heartbeat({ agent_id: 'ba' + 'f'.repeat(24), credential: agent.credential })).status).toBe(401);
    expect((await heartbeat({ agent_id: 'not-an-agent', credential: agent.credential })).status).toBe(404);
    // An agent of one Organization cannot claim another's work.
    expect((await runnerRequest(new Request('https://portal.test/api/builds/runner/elsewhere/claim', { method: 'POST',
      headers: { Authorization: agent.credential, 'Content-Type': 'application/json' }, body: JSON.stringify({ provider: 'agent', protocol: 1 }) }), 'elsewhere', 'claim')).status).toBe(401);
    // The agent credential is only for claims; an engine token does not make an agent claim.
    expect((await runner('heartbeat', agent.credential, { key: 'a'.repeat(64), lease_id: 'x' })).status).toBe(401);
    expect((await runner('claim', `Bearer ${runnerToken}`, { provider: 'agent', protocol: 1, revision: 'engine-1' })).status).toBe(401);
  });

  it('records heartbeats, validates them and reports the Sites the agent builds', async () => {
    const agent = await register();
    expect((await heartbeat(agent, heartbeatBody({ slots_total: 9 }))).status).toBe(400);
    expect((await heartbeat(agent, heartbeatBody({ slots_free: 2 }))).status).toBe(400);
    expect((await heartbeat(agent, heartbeatBody({ active: [{ task: 'nope', site_id: 'site', kind: 'publication', stage: 'build' }] }))).status).toBe(400);
    expect(await (await heartbeat(agent)).json()).toEqual({ enabled_sites: [], fallback_ms: 60000, poll_ms: 5000, revoked: false, deactivated: false, min_version: BUILD_AGENT_MIN_VERSION, latest_version: BUILD_AGENT_LATEST_VERSION, update_required: false });
    await localBuilds({ enabled: true, sites: ['site'], fallback_ms: 30000 });
    expect(await (await heartbeat(agent, heartbeatBody({ slots_total: 2, slots_free: 2 }))).json()).toEqual({ enabled_sites: ['site'], fallback_ms: 30000, poll_ms: 5000, revoked: false, deactivated: false, min_version: BUILD_AGENT_MIN_VERSION, latest_version: BUILD_AGENT_LATEST_VERSION, update_required: false });
    const list = await agents.listBuildAgents(org);
    expect(list.revision).toBe((await readBuildSettings(org)).selection.revision);
    expect(list.local_builds).toEqual({ enabled: true, sites: ['site'], fallback_ms: 30000 });
    const listed = list.agents[0];
    expect(listed).toMatchObject({ status: 'online', concurrency: 2, slots_free: 2, last_heartbeat_at: new Date(start).toISOString(), created_by_email: 'owner@example.test', platform: 'macos' });
    expect(JSON.stringify(listed)).not.toContain(agent.agent_secret);
    for (const sandbox of ['chroot', 'container']) expect((await heartbeat(agent, heartbeatBody({ container: { ok: true, engine: 'docker', sandbox } }))).status).toBe(400);
    expect((await heartbeat(agent, heartbeatBody({ slots_total: 2, slots_free: 2, container: { ok: true, engine: 'docker', sandbox: 'bubblewrap' } }))).status).toBe(200);
    expect((await agents.listBuildAgents(org)).agents[0].container).toEqual({ ok: true, engine: 'docker', sandbox: 'bubblewrap', version: null });
    advance(30_000);
    expect((await agents.listBuildAgents(org)).agents[0]).toMatchObject({ status: 'offline', online: false, current_work: [] });
  });

  it('gives an outdated or unversioned agent no work and tells it to update', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: 'all' });
    for (const version of [null, '0.0.9', 'not-a-version']) {
      const claimed = await agentClaim(agent.credential, version);
      expect(claimed.status).toBe(426);
      expect(await claimed.json()).toMatchObject({ code: 'build_agent_update_required', details: { min_version: BUILD_AGENT_MIN_VERSION, update_required: true } });
    }
    expect(await (await heartbeat(agent, heartbeatBody(), '0.0.9')).json()).toMatchObject({ update_required: true, min_version: BUILD_AGENT_MIN_VERSION });
    const listed = (await agents.listBuildAgents(org)).agents[0];
    expect(listed).toMatchObject({ update_required: true });
    // An outdated agent never holds a step back from the cloud engine.
    expect(await agents.readyAgentFor(org, 'site', 'publication')).toBeNull();
    expect(await (await heartbeat(agent)).json()).toMatchObject({ update_required: false });
    expect((await agents.listBuildAgents(org)).agents[0]).toMatchObject({ update_required: false });
  });

  it('keeps the latest agent release in lockstep with the build-agent package', () => {
    const app = JSON.parse(readFileSync(new URL('../../../../build-agent/package.json', import.meta.url), 'utf8'));
    expect(app.version).toBe(BUILD_AGENT_LATEST_VERSION);
    expect(compareVersions(BUILD_AGENT_LATEST_VERSION, BUILD_AGENT_MIN_VERSION)).toBeGreaterThanOrEqual(0);
    expect(compareVersions('1.2.0-rc.1', '1.2.0')).toBe(-1);
    expect(compareVersions('1.10.0', '1.9.9')).toBe(1);
  });

  it('revokes an agent from management, with its sign-in, and stops its claims', async () => {
    const agent = await register();
    const revoked = await agents.revokeBuildAgent(org, agent.agent_id, 'owner-person');
    expect(revoked).toMatchObject({ status: 'revoked', revoked_reason: 'revoked' });
    expect(await (await heartbeat(agent)).json()).toMatchObject({ revoked: true, enabled_sites: [] });
    expect(await (await agentClaim(agent.credential)).json()).toMatchObject({ code: 'build_agent_revoked' });
    expect((await queue(agent)).status).toBe(401);
    const lookup = await getStore().getDoc<{ revoked_at?: string }>(paths.apiKeyLookupEntry(agent.connection.prefix));
    expect(lookup?.revoked_at).toBeTruthy();
  });

  it('lets the app sign out: the agent revokes only itself, with its sign-in', async () => {
    const agent = await register(), other = await register();
    const signOut = (id: string, credential: string) => signOutRoute({ request: new Request(`https://portal.test/api/build-agents/${id}/sign-out`, { method: 'POST', headers: { Authorization: credential } }), params: { agentId: id } } as never) as Promise<Response>;
    expect((await signOut(agent.agent_id, other.credential)).status).toBe(401);
    expect((await signOut(agent.agent_id, `Agent ${agent.agent_id}.${'x'.repeat(40)}`)).status).toBe(401);
    expect((await getStore().getDoc<any>(agents.buildAgentPath(org, agent.agent_id))).revoked_at).toBeFalsy();
    expect((await signOut(agent.agent_id, agent.credential)).status).toBe(200);
    expect((await agentClaim(agent.credential)).status).toBe(401);
    expect((await getStore().getDoc<{ revoked_at?: string }>(paths.apiKeyLookupEntry(agent.connection.prefix)))?.revoked_at).toBeTruthy();
    expect((await getStore().getDoc<any>(agents.buildAgentPath(org, other.agent_id))).revoked_at).toBeFalsy();
    expect((await signOut(agent.agent_id, agent.credential)).status, 'again is harmless').toBe(200);
  });

  it.each([
    ['the approver loses the role', 'role_removed', async () => { await getStore().updateDoc(`${paths.members(org)}/owner-person`, { role: 'editor' }); }],
    ['the approver is removed', 'role_removed', async () => { await getStore().deleteDoc(`${paths.members(org)}/owner-person`); }],
    ['the sign-in is revoked', 'grant_revoked', async (prefix: string) => { await revokePersonalConnection('owner-person', prefix); }],
  ] as const)('stops a step already running when %s, without waiting for a heartbeat', async (_name, reason, change) => {
    const agent = await register();
    const key = await enqueue('site', 'job-site');
    await localBuilds({ enabled: true, sites: ['site'] });
    const claimed = await (await agentClaim(agent.credential)).json();
    const lease = { key, lease_id: claimed.lease_id, revision: claimed.revision };
    expect((await runner('heartbeat', `Bearer ${claimed.token}`, lease)).status).toBe(200);
    await change(agent.connection.prefix);
    const refused = await runner('upload', `Bearer ${claimed.token}`, lease);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({ code: 'build_agent_revoked', details: { reason } });
    expect(await getStore().getDoc<any>(agents.buildAgentPath(org, agent.agent_id))).toMatchObject({ revoked_reason: reason });
  });

  it('revokes an agent whose sign-in was revoked or whose approver lost the role', async () => {
    const first = await register();
    await revokePersonalConnection('owner-person', first.connection.prefix);
    expect(await (await heartbeat(first)).json()).toMatchObject({ revoked: true });
    expect((await getStore().getDoc<any>(agents.buildAgentPath(org, first.agent_id))).revoked_reason).toBe('grant_revoked');
    const second = await register();
    await getStore().updateDoc(`${paths.members(org)}/owner-person`, { role: 'editor' });
    expect((await agentClaim(second.credential)).status).toBe(401);
    expect((await getStore().getDoc<any>(agents.buildAgentPath(org, second.agent_id))).revoked_reason).toBe('role_removed');
  });
});

describe('local build settings', () => {
  it('validates Sites and the fallback time and refuses a stale revision', async () => {
    await expect(localBuilds({ sites: ['site', 'missing'] })).rejects.toMatchObject({ status: 400, code: 'local_builds_unknown_site' });
    await expect(localBuilds({ fallback_ms: 14999 })).rejects.toMatchObject({ status: 400, code: 'local_builds_invalid' });
    await expect(localBuilds({ fallback_ms: 600001 })).rejects.toMatchObject({ status: 400 });
    await expect(localBuilds({ enabled: 'yes' })).rejects.toMatchObject({ status: 400 });
    await expect(localBuilds({ sites: 'some' })).rejects.toMatchObject({ status: 400 });
    expect((await readBuildSettings(org)).local_builds).toEqual({ enabled: false, sites: 'all', fallback_ms: 60000 });
    const saved = await localBuilds({ enabled: true, sites: ['site', 'site'] });
    expect(saved.local_builds).toEqual({ enabled: true, sites: ['site'], fallback_ms: 60000 });
    expect((await localBuilds({ fallback_ms: 120000 })).local_builds).toEqual({ enabled: true, sites: ['site'], fallback_ms: 120000 });
    await expect(configureBuildSettings(org, { action: 'local_builds', revision: 'selection-1', enabled: false })).rejects.toMatchObject({ status: 409, code: 'build_settings_changed' });
  });
});

describe('claims', () => {
  it('claims only steps of Sites the agent may build, and only the kinds agents build', async () => {
    const agent = await register();
    const other = await enqueue('other', 'job-other');
    const own = await enqueue('site', 'job-site');
    await enqueue('site', 'job-qualification', 'qualification');
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    await localBuilds({ enabled: true, sites: ['site'] });
    const claimed = await (await agentClaim(agent.credential)).json();
    expect(claimed).toMatchObject({ key: own, kind: 'publication', revision: 'engine-1', runner: { type: 'agent', agent_id: agent.agent_id, name: 'Studio Mac' } });
    expect(await task(own)).toMatchObject({ status: 'running', attempt: 1, runner: { type: 'agent', agent_id: agent.agent_id, name: 'Studio Mac' }, provider_dispatch_id: null });
    expect(await task(other)).toMatchObject({ status: 'queued', attempt: 0 });
    expect((await input(own)).dispatch_attempt).toBeUndefined();
    expect(await getStore().getDoc(paths.deploy(org, 'site', 'job-site'))).toMatchObject({ runner: { type: 'agent', agent_id: agent.agent_id, name: 'Studio Mac' } });
    // One slot: no second claim while it holds a step.
    await localBuilds({ sites: 'all' });
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    // Later calls use the step's own lease token and the engine revision from the claim.
    expect((await runner('heartbeat', `Bearer ${claimed.token}`, { key: own, lease_id: claimed.lease_id, revision: claimed.revision })).status).toBe(200);
    expect((await runner('heartbeat', `Bearer ${claimed.token}`, { key: own, lease_id: claimed.lease_id, revision: 'other' })).status).toBe(409);
    // Revocation stops lease calls too; giving the step back is still allowed.
    await agents.revokeBuildAgent(org, agent.agent_id, 'owner-person');
    expect(await (await runner('heartbeat', `Bearer ${claimed.token}`, { key: own, lease_id: claimed.lease_id, revision: claimed.revision })).json()).toMatchObject({ code: 'build_agent_revoked' });
    expect(await (await runner('release', `Bearer ${claimed.token}`, { key: own, lease_id: claimed.lease_id, revision: claimed.revision, reason: 'agent_stopped' })).json()).toEqual({ ok: true, released: true });
    // The release gives the attempt back.
    expect(await task(own)).toMatchObject({ status: 'queued', lease_id: null, token_hash: null, runner: null, attempt: 0, agent_releases: 1 });
  });

  it('lets a Site agent build only its own Site while it is enabled', async () => {
    const agent = await register({ site: 'other' });
    const own = await enqueue('other', 'job-other');
    await enqueue('site', 'job-site');
    await localBuilds({ enabled: true, sites: ['site'] });
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    await localBuilds({ sites: 'all' });
    expect(await (await agentClaim(agent.credential)).json()).toMatchObject({ key: own });
  });

  it('keeps engine claims and their responses unchanged', async () => {
    const key = await enqueue('site', 'job-site');
    const response = await (await runner('claim', `Bearer ${runnerToken}`, { revision: 'engine-1', protocol: BUILD_PROTOCOL })).json();
    // Golden: the exact fields an engine received before local agents existed.
    expect(Object.keys(response).sort()).toEqual(['deadline', 'direct_upload', 'expires_at', 'identity', 'key', 'kind', 'lease_id', 'media_access_batched',
      'media_cursor', 'media_total', 'source_url', 'storage_account_id', 'token'].sort());
    expect(response).toMatchObject({ key, kind: 'publication', direct_upload: true, media_access_batched: false, media_cursor: 0, media_total: 0, storage_account_id: 'a'.repeat(32),
      source_url: 'https://storage.invalid/builds/org/sources/source.json?write=false', expires_at: start + 90_000 });
    expect(await task(key)).not.toHaveProperty('runner');
    expect(await getStore().getDoc(paths.deploy(org, 'site', 'job-site'))).not.toHaveProperty('runner');
    // An agent credential never stands in for the engine token on lease calls.
    expect((await runner('release', `Bearer ${response.token}`, { key, lease_id: response.lease_id, revision: 'engine-1' })).status).toBe(409);
  });

  it('leaves a step held for a local agent to the agents, then to the engine after the fallback', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: 'all', fallback_ms: 15000 });
    await heartbeat(agent);
    const key = await enqueue('site', 'job-site');
    await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).not.toHaveBeenCalled();
    expect(await (await runner('claim', `Bearer ${runnerToken}`, { revision: 'engine-1', protocol: BUILD_PROTOCOL })).json()).toBeNull();
    advance(15_000);
    await heartbeat(agent, heartbeatBody({ state: 'busy', slots_free: 0 }));
    expect(await (await runner('claim', `Bearer ${runnerToken}`, { revision: 'engine-1', protocol: BUILD_PROTOCOL })).json()).toMatchObject({ key });
  });
});

describe('agent failures', () => {
  it('gives a step back to the cloud engine once when the agent container exits or is killed', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: 'all', fallback_ms: 60000 });
    await heartbeat(agent, heartbeatBody({ slots_total: 2, slots_free: 2 }));
    const key = await enqueue('site', 'job-site');
    const claimed = await (await agentClaim(agent.credential)).json();
    expect((await runner('fail', `Bearer ${claimed.token}`, { key, lease_id: claimed.lease_id, revision: claimed.revision, code: 'build_agent_container_killed', stage: 'build' })).status).toBe(200);
    expect(await task(key)).toMatchObject({ status: 'queued', cloud_only: true, agent_failure_retried: true, runner: null });
    // Agents never take it back; the engine may at once, inside the agent fallback window.
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    const engineClaim = await (await runner('claim', `Bearer ${runnerToken}`, { revision: 'engine-1', protocol: BUILD_PROTOCOL })).json();
    expect(engineClaim).toMatchObject({ key });
    // A second failure of the cloud attempt is final.
    expect((await runner('fail', `Bearer ${engineClaim.token}`, { key, lease_id: engineClaim.lease_id, revision: 'engine-1', code: 'build_agent_container_killed', stage: 'build' })).status).toBe(200);
    expect(await task(key)).toMatchObject({ status: 'failed' });
  });

  it('requeues a vanished agent step for the cloud engine when its lease expires', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: 'all', fallback_ms: 60000 });
    await heartbeat(agent);
    const key = await enqueue('site', 'job-site');
    const claimed = await (await agentClaim(agent.credential)).json();
    expect(claimed).toMatchObject({ key });
    advance(120_000);
    const engineClaim = await (await runner('claim', `Bearer ${runnerToken}`, { revision: 'engine-1', protocol: BUILD_PROTOCOL })).json();
    expect(engineClaim).toMatchObject({ key });
    expect(await task(key)).toMatchObject({ status: 'running', cloud_only: true, agent_failure_retried: true, attempt: 2 });
    // The vanished agent's lease token is no longer accepted.
    expect((await runner('complete', `Bearer ${claimed.token}`, { key, lease_id: claimed.lease_id, revision: claimed.revision, sha256: 'a'.repeat(64) })).status).not.toBe(200);
  });

  it('gives a source over 32 MiB back to the cloud engine when the agent image cannot read it', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: 'all', fallback_ms: 60000 });
    await heartbeat(agent);
    const key = await enqueue('site', 'job-site');
    await getStore().updateDoc(buildInputPath(org, key), { source_bytes: 40 * 1024 * 1024, source_files: 12 });
    // An agent image from before Core 0.3.134 claims without source_bytes: no work, and the step is the engine's.
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    expect(await task(key)).toMatchObject({ status: 'queued', attempt: 0, runner: null, cloud_only: true, lease_id: null, token_hash: null });
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    const engineClaim = await runner('claim', `Bearer ${runnerToken}`, { revision: 'engine-1', protocol: BUILD_PROTOCOL, source_bytes: 512 * 1024 * 1024 });
    expect(await engineClaim.json()).toMatchObject({ key, source_bytes: 40 * 1024 * 1024 });
  });
});

describe('dispatch fallback', () => {
  it('does not dispatch the cloud engine while a ready agent may claim the step, until the fallback', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: ['site'], fallback_ms: 60000 });
    await heartbeat(agent);
    const key = await enqueue('site', 'job-site');
    await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).not.toHaveBeenCalled();
    expect(await input(key)).toMatchObject({ agent_hold_until: start + 60000 });
    expect(await readBuildQueue(org, key)).toMatchObject({ state: 'waiting_for_build_agent', fallback_at: new Date(start + 60000).toISOString() });
    // A step of a Site without local builds is dispatched as before.
    const other = await enqueue('other', 'job-other');
    await dispatchPendingBuild(org, other, engine);
    expect(provider.dispatch).toHaveBeenCalledTimes(1);
    provider.dispatch.mockClear();
    advance(30_000); await heartbeat(agent);
    advance(29_999); await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).not.toHaveBeenCalled();
    advance(1); await heartbeat(agent);
    await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).toHaveBeenCalledTimes(1);
    expect(await input(key)).toMatchObject({ agent_hold_until: start + 60000, dispatch_attempt: 1 });
  });

  it('dispatches at once when no eligible agent is online or none has a free slot', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: 'all' });
    const first = await enqueue('site', 'job-site');
    await dispatchPendingBuild(org, first, engine);
    expect(provider.dispatch).toHaveBeenCalledTimes(1);
    await heartbeat(agent, heartbeatBody({ state: 'busy', slots_free: 0 }));
    const second = await enqueue('other', 'job-other');
    await getStore().setDoc(`${buildTasksPath(org)}/${first}`, { ...(await task(first)), status: 'completed' });
    await dispatchPendingBuild(org, second, engine);
    expect(provider.dispatch).toHaveBeenCalledTimes(2);
    expect((await input(second)).agent_hold_until).toBeUndefined();
  });

  it('releases a hold when the agent goes offline so the engine can claim the step', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: 'all' });
    await heartbeat(agent);
    const key = await enqueue('site', 'job-site');
    await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).not.toHaveBeenCalled();
    advance(30_000);
    await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).toHaveBeenCalledTimes(1);
    expect(await input(key)).toMatchObject({ agent_hold_until: 0 });
    expect(await (await runner('claim', `Bearer ${runnerToken}`, { revision: 'engine-1', protocol: BUILD_PROTOCOL })).json()).toMatchObject({ key });
  });

  it('does not count an agent claim as a provider runner serving the step', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: ['site'] });
    const cloud = await enqueue('other', 'job-other');
    await dispatchPendingBuild(org, cloud, engine);
    expect(await input(cloud)).toMatchObject({ dispatch_attempt: 1 });
    await enqueue('site', 'job-site');
    advance(1000);
    expect(await (await agentClaim(agent.credential)).json()).toMatchObject({ kind: 'publication' });
    const { runnerServedAnotherStep } = await import('../../lib/builds/jobs');
    expect(await runnerServedAnotherStep(org, cloud, start)).toBe(false);
  });

  it('does not start a runner ahead of a publication a ready agent will build', async () => {
    const agent = await register();
    await localBuilds({ enabled: true, sites: ['site'] });
    await heartbeat(agent);
    expect(await prewarmBuildRunner(org, { ...engine, claim_wait: true }, 'site')).toEqual({ started: false, reason: 'build_agent_ready' });
    expect(provider.dispatch).not.toHaveBeenCalled();
  });
});

describe('agent queue', () => {
  it('shows an agent only the steps of the Sites it builds', async () => {
    const orgAgent = await register();
    const siteAgent = await register({ site: 'other' });
    await localBuilds({ enabled: true, sites: ['site'] });
    const own = await enqueue('site', 'job-site');
    await enqueue('other', 'job-other');
    await enqueue('site', 'job-qualification', 'qualification');
    const listed = (await (await queue(orgAgent)).json()).queue;
    expect(listed).toEqual([{ task: own, site_id: 'site', site_name: 'Main Site', kind: 'publication', status: 'queued', runner: { type: 'cloudflare' },
      queued_at: new Date(start).toISOString(), stage: 'queued' }]);
    expect((await (await queue(siteAgent)).json()).queue).toEqual([]);
    await heartbeat(orgAgent);
    await agentClaim(orgAgent.credential);
    await heartbeat(orgAgent, heartbeatBody({ state: 'busy', slots_free: 0, active: [{ task: own, site_id: 'site', kind: 'publication', stage: 'rendering', progress: 0.5 }] }));
    expect((await (await queue(orgAgent)).json()).queue[0]).toMatchObject({ status: 'running', runner: { type: 'agent', agent_id: orgAgent.agent_id, name: 'Studio Mac' },
      started_at: new Date(start).toISOString(), stage: 'rendering', progress: 0.5 });
    expect((await agents.listBuildAgents(org)).agents.find(entry => entry.id === orgAgent.agent_id)).toMatchObject({ status: 'busy',
      current_work: [{ task: own, site_id: 'site', site_name: 'Main Site', kind: 'publication', stage: 'rendering', progress: 0.5 }] });
  });
});
