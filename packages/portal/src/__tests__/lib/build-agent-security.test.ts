import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath } from '../../lib/publishing/connections';
import { OrganizationBuildQueue, buildTasksPath, type BuildTask } from '../../lib/builds/queue';
import { buildInputPath, engineConfigurationPath, selectionPath, renderCachePath, assetCachePath, dependencyCachePath, type BuildInput, type EngineConfiguration } from '../../lib/builds/state';
import { encodeSource, encodeArtifact, outputDigest, sha256, BUILD_PROTOCOL, BUILD_RUNTIME, type BuildIdentity } from '../../lib/builds/contract.mjs';
import { BUILD_AGENT_MIN_VERSION } from '../../lib/builds/agent-version';
import { createPersonalConnection } from '../../lib/api-keys';

// Build storage, media grants and the Cloudflare provider are fakes: these tests never reach the network.
const storage = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), grants: vi.fn(async (key: string, write = false) => `https://storage.invalid/${key}?write=${write}`) }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (_org: string, fn: any) => fn({ account: 'a'.repeat(32),
  read: async (key: string) => { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); return bytes; },
  stream: async function* (key: string) { const bytes = storage.objects.get(key); if (!bytes) throw Error('missing'); yield bytes; }, grant: storage.grants,
  remove: async (keys: string[]) => { for (const key of keys) storage.objects.delete(key); return { deleted: keys, failed: [] }; } }) }));
vi.mock('../../lib/publishing/r2-build-credentials', () => ({ customerBuildMediaAccess: vi.fn() }));
const provider = vi.hoisted(() => ({ dispatch: vi.fn(async () => 'b'.repeat(8) + '-2222-2222-2222-' + 'b'.repeat(12)) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: async () => async () => ({ status: 'running' }) }));
vi.mock('../../lib/builds/cloudflare', async original => ({ ...await original<typeof import('../../lib/builds/cloudflare')>(), dispatchCloudflareBuild: provider.dispatch }));
vi.mock('../../lib/deploy/queue', () => ({ getDeployQueue: () => ({ enqueue: vi.fn(async () => {}) }) }));

const { runnerRequest } = await import('../../lib/builds/runner-http');
const { dispatchPendingBuild } = await import('../../lib/builds/jobs');
const agents = await import('../../lib/builds/agents');
const { configureBuildSettings, readBuildSettings } = await import('../../lib/builds/selection');
const { POST: heartbeatRoute } = await import('../../pages/api/build-agents/[agentId]/heartbeat');

const org = 'org', runnerToken = 'r'.repeat(43), DAY = 24 * 60 * 60_000;
const start = Date.parse('2026-12-02T10:00:00.000Z');
let now = start;
const advance = (ms: number) => { now += ms; vi.setSystemTime(now); };
const engine: EngineConfiguration = { revision: 'engine-1', status: 'ready', provider: 'cloudflare', account_id: 'a'.repeat(32), installation_id: 'installation', owner: 'owner',
  worker_tag: 'worker', trigger_uuid: 't'.repeat(36), runner_commit: 'c'.repeat(40), token_hash: sha256(runnerToken), encrypted_token: '', setup_lease_until: 0 };
const source = encodeSource({ 'publication.json': JSON.stringify({ publication_id: 'b'.repeat(64) }) });
const identityFor = (site: string, job: string): BuildIdentity => ({ protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, org_id: org, site_id: site, version_id: 'main', job_id: job,
  publication_id: 'b'.repeat(64), source_sha256: sha256(source), commit: 'c'.repeat(40), branch: 'main' });
const LEGACY_SCOPE = '1'.repeat(64), GRAPH_SCOPE = '2'.repeat(64);

async function enqueue(site: string, job: string) {
  const { key } = await new OrganizationBuildQueue(getStore(), () => now).enqueue(identityFor(site, job), engine.revision);
  await getStore().setDoc(buildInputPath(org, key), { kind: 'publication', provider: 'cloudflare', source_key: 'builds/org/sources/source.json', storage_account_id: 'a'.repeat(32),
    validation_source_sha256: 'd'.repeat(64), validation_configuration_sha256: 'e'.repeat(64), dependency_cache_scope: LEGACY_SCOPE, dependency_cache_install_scope: GRAPH_SCOPE } satisfies BuildInput);
  await getStore().setDoc(paths.deploy(org, site, job), { id: job, status: 'running', version_id: 'main', git_publication: { build_task_key: key } });
  return key;
}
const task = async (key: string) => (await getStore().getDoc<BuildTask & Record<string, unknown>>(`${buildTasksPath(org)}/${key}`))!;

async function register(options: { user?: string; site?: string | null } = {}) {
  const user = options.user ?? 'owner-person';
  const connection = await createPersonalConnection(user, 'Build agent: 127.0.0.1:5000', 'oauth', { allowed_org_ids: [org], read_only: true });
  const registered = await agents.registerBuildAgent({ userId: user, prefix: connection.prefix, target: { org_id: org, site_id: options.site ?? null } },
    { name: 'Studio Mac', platform: 'darwin', arch: 'arm64', app_version: '0.1.0', concurrency: 1 });
  return { ...registered, connection, credential: `Agent ${registered.agent_id}.${registered.agent_secret}` };
}
const heartbeatBody = { state: 'ready', slots_total: 1, slots_free: 1, container: { ok: true, engine: 'docker', version: '27.1' }, active: [] };
const heartbeat = (agent: { agent_id: string; credential: string }) => heartbeatRoute({ request: new Request(`https://portal.test/api/build-agents/${agent.agent_id}/heartbeat`, { method: 'POST',
  headers: { Authorization: agent.credential, 'Content-Type': 'application/json', 'Typeroll-Build-Agent-Version': BUILD_AGENT_MIN_VERSION }, body: JSON.stringify(heartbeatBody) }), params: { agentId: agent.agent_id } } as never) as Promise<Response>;
const runner = (action: string, authorization: string, data: Record<string, unknown> = {}) => runnerRequest(new Request(`https://portal.test/api/builds/runner/${org}/${action}`, {
  method: 'POST', headers: { Authorization: authorization, 'Content-Type': 'application/json', 'Typeroll-Build-Agent-Version': BUILD_AGENT_MIN_VERSION }, body: JSON.stringify(data) }), org, action);
const agentClaim = async (credential: string, capabilities: Record<string, unknown> = {}) => runner('claim', credential, { provider: 'agent', protocol: BUILD_PROTOCOL, ...capabilities });
const engineClaim = async (capabilities: Record<string, unknown> = {}) => (await runner('claim', `Bearer ${runnerToken}`, { revision: engine.revision, protocol: BUILD_PROTOCOL, ...capabilities })).json();
async function localBuilds(settings: Record<string, unknown>) {
  const { selection } = await readBuildSettings(org);
  return configureBuildSettings(org, { action: 'local_builds', revision: selection.revision, ...settings });
}

/** A finished publication with a direct-upload receipt, so its completion records both a render and an asset cache pointer. */
function finishedArtifact(identity: BuildIdentity) {
  const markerPath = '.well-known/typeroll/publication.json';
  const marker = Buffer.from(JSON.stringify({ id: identity.publication_id }));
  const receipt = { format: 1, target: { account: 'a'.repeat(32), project: 'generated-site' }, files: { [markerPath]: { sha256: sha256(marker), size: marker.length }, 'index.html': { sha256: sha256('hello'), size: 5 } },
    controls: {}, manifest: { ['/' + markerPath]: 'a'.repeat(32), '/index.html': 'b'.repeat(32) } };
  const artifact = encodeArtifact(identity, { '.typeroll-direct-upload.json': Buffer.from(JSON.stringify(receipt)), [markerPath]: marker });
  const seo_report = { version: 1, publication_id: identity.publication_id, source_sha256: 'd'.repeat(64), configuration_sha256: 'e'.repeat(64),
    artifact_tree_sha256: outputDigest(receipt.files), checked_pages: 1, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [] };
  return { artifact, seo_report };
}
async function complete(claimed: any, extra: Record<string, unknown> = {}) {
  const { artifact, seo_report } = finishedArtifact(claimed.identity);
  storage.objects.set(`builds/org/tasks/${claimed.key}/${claimed.lease_id}/artifact.json`, artifact);
  return runner('complete', `Bearer ${claimed.token}`, { key: claimed.key, lease_id: claimed.lease_id, revision: engine.revision, sha256: sha256(artifact), seo_report,
    render_cache_sha256: 'f'.repeat(64), ...extra });
}
const pointer = (extra: Record<string, unknown> = {}) => ({ key: 'e'.repeat(64), lease: '12345678-1234-1234-1234-123456789012', sha256: 'd'.repeat(64), account: 'a'.repeat(32), created_at: 1, ...extra });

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
  for (const scope of [LEGACY_SCOPE, GRAPH_SCOPE]) await store.setDoc(dependencyCachePath(org, scope), pointer({ scope, key: scope, sha256: scope }));
  await localBuilds({ enabled: true, sites: 'all', fallback_ms: 60000 });
});
afterEach(() => { vi.useRealTimers(); });

describe('shared dependency cache (S1)', () => {
  it('neither binds nor restores the shared dependency cache for an agent claim', async () => {
    const agent = await register();
    const key = await enqueue('site', 'job-site');
    const claimed = await (await agentClaim(agent.credential, { dependency_cache: true, dependency_cache_format: 3 })).json();
    expect(claimed).toMatchObject({ key });
    expect(claimed).not.toHaveProperty('dependency_cache');
    expect(claimed).not.toHaveProperty('dependency_cache_format');
    expect(claimed).not.toHaveProperty('dependency_cache_scope');
    expect((await task(key)).dependency_cache_lease).toBeUndefined();
    expect(storage.grants.mock.calls.map(call => call[0])).not.toContainEqual(expect.stringContaining('dependencies.bin'));
  });

  it.each([{}, { dependency_cache_format: 3, dependency_cache_scope: GRAPH_SCOPE }])('refuses an agent a dependency cache upload grant (%o)', async fields => {
    const agent = await register();
    const key = await enqueue('site', 'job-site');
    const claimed = await (await agentClaim(agent.credential, { dependency_cache: true, dependency_cache_format: 3 })).json();
    // Even a lease bound before this rule existed grants no upload.
    await getStore().updateDoc(`${buildTasksPath(org)}/${key}`, { dependency_cache_lease: { lease_id: claimed.lease_id, format: 3, scope: GRAPH_SCOPE } });
    storage.grants.mockClear();
    const response = await runner('dependency-cache-upload', `Bearer ${claimed.token}`, { key, lease_id: claimed.lease_id, revision: engine.revision, ...fields });
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'build_agent_cache_write_refused' });
    expect(storage.grants).not.toHaveBeenCalled();
  });

  it.each([{}, { dependency_cache_format: 3, dependency_cache_scope: GRAPH_SCOPE }])('ignores dependency cache fields on an agent completion (%o)', async fields => {
    const agent = await register();
    const key = await enqueue('site', 'job-site');
    const claimed = await (await agentClaim(agent.credential)).json();
    const response = await complete(claimed, { dependency_cache_sha256: '9'.repeat(64), ...fields });
    expect(response.status).toBe(200);
    expect(await task(key)).toMatchObject({ status: 'completed' });
    for (const scope of [LEGACY_SCOPE, GRAPH_SCOPE]) expect(await getStore().getDoc(dependencyCachePath(org, scope))).toMatchObject({ key: scope, sha256: scope });
  });
});

describe('render and asset cache pointers (S1)', () => {
  it('names the agent on the render and asset cache pointers it writes', async () => {
    const agent = await register();
    await enqueue('site', 'job-site');
    const claimed = await (await agentClaim(agent.credential, { render_cache: true, asset_cache: true })).json();
    expect((await complete(claimed)).status).toBe(200);
    const writer = { type: 'agent', agent_id: agent.agent_id };
    expect(await getStore().getDoc(renderCachePath(claimed.identity))).toMatchObject({ key: claimed.key, writer, writer_agent_id: agent.agent_id });
    expect(await getStore().getDoc(assetCachePath(claimed.identity))).toMatchObject({ key: claimed.key, writer, writer_agent_id: agent.agent_id });
  });

  it('keeps engine pointers unmarked', async () => {
    await enqueue('site', 'job-site');
    const claimed = await engineClaim({ render_cache: true, asset_cache: true });
    expect((await complete(claimed)).status).toBe(200);
    expect(await getStore().getDoc(renderCachePath(claimed.identity))).not.toHaveProperty('writer');
    expect(await getStore().getDoc(assetCachePath(claimed.identity))).not.toHaveProperty('writer');
  });

  it('lets cloud engine claims ignore pointers an agent wrote, while agents may use them', async () => {
    const agent = await register();
    const identity = identityFor('site', 'job-cloud');
    const written = { writer: { type: 'agent', agent_id: agent.agent_id }, writer_agent_id: agent.agent_id };
    await getStore().setDoc(renderCachePath(identity), pointer(written));
    await getStore().setDoc(assetCachePath(identity), pointer({ ...written, identity }));
    await enqueue('site', 'job-cloud');
    const cloud = await engineClaim({ render_cache: true, asset_cache: true });
    expect(cloud).toMatchObject({ render_cache_supported: true, render_cache_state: 'pointer_missing' });
    expect(cloud.render_cache).toBeUndefined();
    expect(cloud.asset_cache).toBeUndefined();
    await enqueue('site', 'job-agent');
    const local = await (await agentClaim(agent.credential, { render_cache: true, asset_cache: true })).json();
    expect(local).toMatchObject({ render_cache_state: 'available', render_cache: { sha256: 'd'.repeat(64) }, asset_cache: { sha256: 'd'.repeat(64) } });
  });

  it('removes the pointers a revoked agent wrote and keeps the others', async () => {
    const revoked = await register(), other = await register();
    const by = (id: string) => ({ writer: { type: 'agent', agent_id: id }, writer_agent_id: id });
    const siteIdentity = identityFor('site', 'job'), otherIdentity = identityFor('other', 'job');
    await getStore().setDoc(renderCachePath(siteIdentity), pointer(by(revoked.agent_id)));
    await getStore().setDoc(assetCachePath(siteIdentity), pointer({ ...by(revoked.agent_id), identity: siteIdentity }));
    await getStore().setDoc(renderCachePath(otherIdentity), pointer(by(other.agent_id)));
    await getStore().setDoc(assetCachePath(otherIdentity), pointer({ identity: otherIdentity }));
    // The lasting copy of what it wrote goes too; no lifecycle rule would remove it.
    await getStore().updateDoc(renderCachePath(siteIdentity), { kept: true });
    const copy = `builds/${org}/render-caches/${renderCachePath(siteIdentity).split('/').pop()}/${'d'.repeat(64)}.json`;
    storage.objects.set(copy, Buffer.from('cache'));
    await agents.revokeBuildAgent(org, revoked.agent_id, 'owner-person');
    expect(storage.objects.has(copy)).toBe(false);
    expect(await getStore().getDoc(renderCachePath(siteIdentity))).toBeNull();
    expect(await getStore().getDoc(assetCachePath(siteIdentity))).toBeNull();
    expect(await getStore().getDoc(renderCachePath(otherIdentity))).toMatchObject({ writer_agent_id: other.agent_id });
    expect(await getStore().getDoc(assetCachePath(otherIdentity))).not.toHaveProperty('writer');
  });
});

describe('Site agent approval (S2)', () => {
  it('needs an enforced role for a Site agent: the legacy "every member is admin" mode does not approve one', async () => {
    await getStore().updateDoc(paths.org(org), { roles_enforced: false });
    expect(await agents.mayApproveBuildAgent('editor-person', org, 'site')).toBe(false);
    expect(await agents.buildAgentTargets('editor-person', [{ id: org, name: 'Example Organization', role: 'editor' }])).toEqual([]);
    expect(await agents.mayApproveBuildAgent('owner-person', org, 'site')).toBe(true);
  });

  it('revokes a Site agent whose approver is no longer an owner or admin, even without role enforcement', async () => {
    const agent = await register({ site: 'site' });
    await getStore().updateDoc(paths.org(org), { roles_enforced: false });
    await getStore().updateDoc(`${paths.members(org)}/owner-person`, { role: 'editor' });
    expect(await (await heartbeat(agent)).json()).toMatchObject({ revoked: true, reason: 'role_removed' });
    expect((await getStore().getDoc<any>(agents.buildAgentPath(org, agent.agent_id))).revoked_reason).toBe('role_removed');
  });
});

describe('release (S3)', () => {
  it('gives back the attempt, keeps the queue time and the agent hold, and makes the step cloud-only after a second release', async () => {
    const agent = await register();
    await heartbeat(agent);
    const key = await enqueue('site', 'job-site');
    const queued = await task(key);
    await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).not.toHaveBeenCalled();
    expect((await getStore().getDoc<BuildInput>(buildInputPath(org, key)))!.agent_hold_until).toBe(start + 60000);

    advance(10_000);
    const first = await (await agentClaim(agent.credential)).json();
    expect(await task(key)).toMatchObject({ attempt: 1, deadline: queued.deadline + 10_000 });
    expect(await getStore().getDoc(paths.deploy(org, 'site', 'job-site'))).toMatchObject({ runner: { type: 'agent', agent_id: agent.agent_id } });
    advance(20_000);
    expect((await runner('release', `Bearer ${first.token}`, { key, lease_id: first.lease_id, revision: first.revision })).status).toBe(200);
    // The 20 s it ran still count: the next claim gets the working time it had left.
    expect(await task(key)).toMatchObject({ status: 'queued', attempt: 0, queued_at: start, agent_releases: 1, runner: null, deadline: queued.deadline - 20_000 });
    expect((await task(key)).cloud_only).toBeUndefined();
    expect(await getStore().getDoc(paths.deploy(org, 'site', 'job-site'))).toMatchObject({ runner: null });
    // The hold still ends 60 s after the step was first queued.
    await heartbeat(agent);
    await dispatchPendingBuild(org, key, engine);
    expect(provider.dispatch).not.toHaveBeenCalled();
    expect((await getStore().getDoc<BuildInput>(buildInputPath(org, key)))!.agent_hold_until).toBe(start + 60000);

    advance(5_000);
    const second = await (await agentClaim(agent.credential)).json();
    expect(await task(key)).toMatchObject({ attempt: 1, deadline: queued.deadline - 20_000 + 35_000 });
    expect((await runner('release', `Bearer ${second.token}`, { key, lease_id: second.lease_id, revision: second.revision })).status).toBe(200);
    expect(await task(key)).toMatchObject({ status: 'queued', attempt: 0, queued_at: start, agent_releases: 2, cloud_only: true });
    // Agents never take it again; the cloud engine may at once, inside the hold.
    await heartbeat(agent);
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    expect(await engineClaim()).toMatchObject({ key });
  });
});

describe('warm verification (S4)', () => {
  it('does not keep an agent runner warm after its publication', async () => {
    const agent = await register();
    const key = await enqueue('site', 'job-site');
    const claimed = await (await agentClaim(agent.credential)).json();
    const response = await complete(claimed, { keep_warm: true });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const completed = await task(key);
    expect(completed.status).toBe('completed');
    expect(completed.warm_token_hash ?? null).toBeNull();
    expect(completed.warm_until ?? 0).toBe(0);
  });

  it('still keeps an engine runner warm when asked', async () => {
    await enqueue('site', 'job-site');
    const claimed = await engineClaim();
    expect(await (await complete(claimed, { keep_warm: true })).json()).toEqual({ ok: true, warm_verification: true });
  });
});

describe('a connected computer', () => {
  it('stays signed in without a time limit', async () => {
    const agent = await register();
    expect(agent).not.toHaveProperty('expires_at');
    advance(2 * 365 * DAY);
    expect(await (await heartbeat(agent)).json()).toMatchObject({ revoked: false, deactivated: false });
    const key = await enqueue('site', 'job-site');
    expect(await (await agentClaim(agent.credential)).json()).toMatchObject({ key });
  });

  it('builds nothing while deactivated, gives its step back and works again without a new sign-in', async () => {
    const agent = await register();
    await heartbeat(agent);
    const key = await enqueue('site', 'job-site');
    expect(await agents.readyAgentFor(org, 'site', 'publication')).not.toBeNull();
    const claimed = await (await agentClaim(agent.credential)).json();
    expect(claimed).toMatchObject({ key });
    expect(await agents.setBuildAgentActive(org, agent.agent_id, false, 'admin')).toMatchObject({ status: 'deactivated', revoked_at: null });
    expect(await agents.readyAgentFor(org, 'site', 'publication')).toBeNull();
    const lease = { key, lease_id: claimed.lease_id, revision: claimed.revision };
    for (const action of ['heartbeat', 'upload', 'complete', 'fail']) {
      const refused = await runner(action, `Bearer ${claimed.token}`, lease);
      expect(refused.status, action).toBe(409);
      expect(await refused.json()).toMatchObject({ code: 'build_agent_deactivated' });
    }
    expect(await (await heartbeat(agent)).json()).toMatchObject({ revoked: false, deactivated: true, enabled_sites: [] });
    expect((await runner('release', `Bearer ${claimed.token}`, { ...lease, reason: 'agent_stopped' })).status).toBe(200);
    expect(await task(key)).toMatchObject({ status: 'queued', runner: null });
    expect(await (await agentClaim(agent.credential)).json()).toBeNull();
    const first = (await agents.readBuildAgent(org, agent.agent_id)).deactivated_at;
    advance(1000);
    expect((await agents.setBuildAgentActive(org, agent.agent_id, false, 'other')).deactivated_at).toBe(first);
    await agents.setBuildAgentActive(org, agent.agent_id, true, 'admin');
    expect(await (await heartbeat(agent)).json()).toMatchObject({ deactivated: false });
    expect((await agents.readBuildAgent(org, agent.agent_id)).status).toBe('online');
    expect(await (await agentClaim(agent.credential)).json()).toMatchObject({ key });
  });

  it('cannot be activated once revoked, and is unknown to another Organization', async () => {
    const agent = await register();
    await agents.setBuildAgentActive(org, agent.agent_id, false, 'admin');
    await expect(agents.setBuildAgentActive('another-org', agent.agent_id, true, 'x')).rejects.toMatchObject({ status: 404 });
    await agents.revokeBuildAgent(org, agent.agent_id, 'admin');
    await expect(agents.setBuildAgentActive(org, agent.agent_id, true, 'admin')).rejects.toMatchObject({ code: 'build_agent_revoked' });
    expect((await agents.readBuildAgent(org, agent.agent_id)).status).toBe('revoked');
    expect((await agentClaim(agent.credential)).status).toBe(401);
  });
});
