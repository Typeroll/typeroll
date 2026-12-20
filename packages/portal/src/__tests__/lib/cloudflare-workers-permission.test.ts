// A Cloudflare connection whose credentials cannot write Workers Scripts: build engine setup or update
// records it on the connection with the step for its auth method, a status check keeps a failed update
// while the update is still available, and Workers Builds explains account-owned API tokens.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { encryptSecret } from '../../lib/secret-crypto';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import { BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { engineConfigurationPath, type EngineConfiguration } from '../../lib/builds/state';
import { enginePath } from '../../lib/builds/cloudflare';
import { generatedCloudflareNames } from '../../lib/publishing/cloudflare-account-claims';
import { organizationConnectionsStatus } from '../../lib/publishing/organization-connections';
import { readCloudflarePermissionIssue, recordWorkersScriptsDenied } from '../../lib/publishing/cloudflare-permission-issue';

const api = vi.hoisted(() => vi.fn());
vi.mock('../../lib/publishing/cloudflare-oauth', async original => ({ ...await original<object>(), cloudflareClient: vi.fn(async () => api) }));
vi.mock('../../lib/builds/storage', () => ({ prepareBuildRetention: vi.fn() }));
const { configureBuildEngine, CLOUDFLARE_ENGINE_SOURCE } = await import('../../lib/builds/setup');
const { readBuildSettings } = await import('../../lib/builds/selection');

const org = 'org', account = 'a'.repeat(32);
const sha = (value: string) => createHash('sha256').update(value).digest('hex');
const names = generatedCloudflareNames(org);
function engine(overrides: Partial<EngineConfiguration> = {}): EngineConfiguration {
  return { revision: 'old', status: 'ready', provider: 'cloudflare', node_version: BUILD_RUNTIME, engine_source_sha256: 'older-source', static_verification: true, media_preparation: true, publication_validation: 1,
    account_id: account, owner: 'Example', installation_id: '123', worker_tag: 'tag', trigger_uuid: '0'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12), runner_commit: '1'.repeat(40),
    token_hash: sha('old-token'), encrypted_token: encryptSecret(JSON.stringify({ org, token: 'old-token' })), setup_lease_until: 0, ...overrides };
}
async function connect(authMethod: 'api_token' | 'oauth', connectedAt = '2026-12-01T10:00:00.000Z') {
  await getStore().setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', revision: `cf-${connectedAt}`, auth_method: authMethod, media_ready: true, connected_at: connectedAt,
    cloudflare: { account_id: account, account_name: 'Build account', bucket: 'private', public_bucket: 'public' },
    encrypted_credentials: sealCredentials(org, 'cloudflare', authMethod === 'oauth' ? { oauth: { scope: 'workers-scripts.read workers-scripts.write' } } : { api_token: 'synthetic-token' }) });
}
/** Provider answers: a ready engine whose Worker exists, one build token, and `denied` for the step that fails. */
function provider(denied: (path: string, method: string) => ProviderError | null) {
  api.mockReset().mockImplementation(async (path: string, options?: { method?: string }) => {
    const refusal = denied(path, options?.method ?? 'GET');
    if (refusal) throw refusal;
    if (path.endsWith('/workers/scripts')) return [{ id: names.build_worker, tags: [names.build_worker_tag] }];
    if (path.endsWith('/builds/tokens')) return [{ build_token_uuid: 'token' }];
    if (path.endsWith('/subdomain')) return { enabled: false, previews_enabled: false };
    return {};
  });
}
const workersScriptsWrite = (path: string, method: string) => path.includes('/workers/scripts/') && method !== 'GET' ? new ProviderError('Cloudflare', 403, [10000]) : null;

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://cms.example.invalid');
  await getStore().setDoc(connectionPath(org, 'github'), { status: 'connected', revision: 'gh', github: { owner: 'Example', installation_id: '123' } });
  await getStore().setDoc(engineConfigurationPath(org), engine());
  await getStore().setDoc(enginePath(org), { revision: 'doc', provider: 'cloudflare', enabled: true, state: 'ready', issue: null, account_id: account, account_name: 'Build account',
    checked_at: null, worker_name: names.build_worker, runner_repo: names.build_worker, protocol: 1, node_version: BUILD_RUNTIME });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('an engine update denied at Workers Scripts', () => {
  it('restores the engine, says the API token lacks Workers Scripts: Edit and shows it on the connection', async () => {
    await connect('api_token');
    provider(workersScriptsWrite);
    const result = await configureBuildEngine(org, { action: 'setup', revision: 'doc' });
    expect(result).toMatchObject({ state: 'ready', enabled: true, issue: { code: 'build_engine_update_failed', cause_code: 'build_permission_required', next_action: 'rotate_api_token' } });
    expect(result.issue?.message).toContain('Workers Scripts: Edit');
    expect(result.issue?.message).toContain('Rotate API and R2 keys');
    expect(result.issue?.message).not.toContain('Approve build permissions');
    expect(result.issue?.failed_at).toEqual(expect.any(String));
    const status = await organizationConnectionsStatus(org);
    expect(status.cloudflare.permission_issue).toMatchObject({ missing_permissions: ['workers_scripts_write'], missing_permission_labels: ['Workers Scripts: Edit'],
      source: 'build_engine', http_status: 403, auth_method: 'api_token', action: { kind: 'rotate_api_token', label: 'Rotate API and R2 keys' }, checked_at: expect.any(String) });
    // The build settings read that read_organization_build_engine returns carries the same issue.
    expect((await readBuildSettings(org)).cloudflare_permission_issue).toMatchObject({ missing_permissions: ['workers_scripts_write'] });
  });

  it('offers the Cloudflare approval for an OAuth connection', async () => {
    await connect('oauth');
    provider(workersScriptsWrite);
    const result = await configureBuildEngine(org, { action: 'setup', revision: 'doc' });
    expect(result.issue).toMatchObject({ code: 'build_engine_update_failed', next_action: 'approve_permissions' });
    expect(result.issue?.message).toContain('Approve build permissions');
    expect((await organizationConnectionsStatus(org)).cloudflare.permission_issue).toMatchObject({ auth_method: 'oauth', action: { kind: 'approve_permissions' } });
  });

  it('clears the connection issue when a later setup writes Workers Scripts', async () => {
    await connect('api_token');
    await recordWorkersScriptsDenied(org, 'build_engine', 403);
    // Writes succeed; setup then stops at a later step, after Workers Scripts.
    provider((path, method) => path.includes('/builds/workers/') && method === 'GET' ? new ProviderError('Cloudflare', 503) : null);
    await configureBuildEngine(org, { action: 'setup', revision: 'doc' });
    expect(api.mock.calls.some(([path, options]) => String(path).endsWith('/subdomain') && options?.method === 'POST')).toBe(true);
    expect(await readCloudflarePermissionIssue(org)).toBeNull();
  });

  it('stops showing the issue once the credentials are rotated', async () => {
    await connect('api_token');
    await recordWorkersScriptsDenied(org, 'media_transfer', 403);
    expect(await readCloudflarePermissionIssue(org)).not.toBeNull();
    await connect('api_token', '2026-12-02T10:00:00.000Z');
    expect(await readCloudflarePermissionIssue(org)).toBeNull();
  });
});

describe('a status check after a failed update', () => {
  async function failedUpdate() {
    await connect('api_token');
    provider(workersScriptsWrite);
    return configureBuildEngine(org, { action: 'setup', revision: 'doc' });
  }

  it('keeps the update failure and its time while the update is still available', async () => {
    const failed = await failedUpdate();
    provider(() => null);
    const checked = await configureBuildEngine(org, { action: 'check', revision: failed.revision });
    expect(checked).toMatchObject({ state: 'ready', enabled: true, issue: { code: 'build_engine_update_failed', failed_at: failed.issue?.failed_at } });
    expect(checked.revision).not.toBe(failed.revision);
    const settings = await readBuildSettings(org);
    expect(settings).toMatchObject({ update_available: true, issue: { code: 'build_engine_update_failed' } });
  });

  it('clears it when no update is available any more', async () => {
    const failed = await failedUpdate();
    await getStore().updateDoc(engineConfigurationPath(org), { engine_source_sha256: CLOUDFLARE_ENGINE_SOURCE });
    provider(() => null);
    const checked = await configureBuildEngine(org, { action: 'check', revision: failed.revision });
    expect(checked).toMatchObject({ state: 'ready', issue: null });
  });

  it('reports another cause the check finds instead', async () => {
    const failed = await failedUpdate();
    provider(path => path.endsWith('/workers/scripts') ? new ProviderError('Cloudflare', 403, [10000]) : null);
    const checked = await configureBuildEngine(org, { action: 'check', revision: failed.revision });
    expect(checked).toMatchObject({ state: 'approval_required', issue: { code: 'build_permission_required', next_action: 'rotate_api_token' } });
  });
});

describe('Workers Builds refusing an account-owned API token', () => {
  const accountToken = (path: string) => path.endsWith('/builds/tokens') ? new ProviderError('Cloudflare', 401, [12006]) : null;

  it('asks for a user API token instead of a Cloudflare approval', async () => {
    await connect('api_token');
    provider(accountToken);
    const checked = await configureBuildEngine(org, { action: 'check', revision: 'doc' });
    expect(checked).toMatchObject({ state: 'approval_required', issue: { code: 'build_permission_required', http_status: 401, provider_codes: [12006], next_action: 'rotate_api_token' } });
    expect(checked.issue?.message).toContain('does not accept account-owned API tokens');
    expect(checked.issue?.message).toContain('My Profile → API Tokens');
    expect(checked.issue?.message).toContain('Rotate API and R2 keys');
    expect(checked.issue?.message).not.toContain('Approve build permissions');
    // Not a Workers Scripts problem: the connection does not report a missing Workers Scripts permission.
    expect(await readCloudflarePermissionIssue(org)).toBeNull();
  });

  it('replaces the token with one approval where the installation offers the Cloudflare sign-in', async () => {
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_CLIENT_ID', 'synthetic-client');
    vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_CLIENT_SECRET', 'synthetic-secret');
    await connect('api_token');
    provider(accountToken);
    const checked = await configureBuildEngine(org, { action: 'check', revision: 'doc' });
    expect(checked).toMatchObject({ state: 'approval_required', issue: { next_action: 'approve_permissions' } });
    expect(checked.issue?.message).toContain('Approve build permissions');
    expect(checked.issue?.message).not.toContain('Rotate API');
  });

  it('keeps the approval step for an OAuth connection', async () => {
    await connect('oauth');
    provider(accountToken);
    const checked = await configureBuildEngine(org, { action: 'check', revision: 'doc' });
    expect(checked).toMatchObject({ state: 'approval_required', issue: { next_action: 'approve_permissions' } });
    expect(checked.issue?.message).toContain('Approve build permissions');
  });
});
