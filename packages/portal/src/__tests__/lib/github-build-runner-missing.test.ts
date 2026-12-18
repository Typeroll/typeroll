import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath, sealCredentials } from '../../lib/publishing/connections';
import { engineConfigurationPath, readEngineConfiguration, type EngineConfiguration } from '../../lib/builds/state';
import { enginePath } from '../../lib/builds/cloudflare';
import { dispatchGithubBuild, githubBuildClient, readGithubEngine } from '../../lib/builds/github';
import { GITHUB_ENGINE_SOURCE } from '../../lib/builds/github-source';
import { BUILD_RUNTIME } from '../../lib/builds/contract.mjs';
import { digest } from '../../lib/publishing/providers.mjs';
import { fakeGitTrees } from '../helpers/fake-git-trees';
import { requireAnyApiKey } from '../../lib/api-auth';
import { GET, POST } from '../../pages/api/v1/publishing/builds';

// Only authentication, R2 retention and the build queue are replaced. Engine state,
// GitHub App authentication and every GitHub request run through the real code against a synthetic GitHub.
vi.mock('../../lib/api-auth', () => ({ requireAnyApiKey: vi.fn(), apiResponse: (_ctx: unknown, data: unknown) => Response.json(data), apiError: (error: string, status: number) => Response.json({ error }, { status }) }));
vi.mock('../../lib/builds/storage', () => ({ prepareBuildRetention: vi.fn() }));
const queue = vi.hoisted(() => ({ enqueue: vi.fn() }));
vi.mock('../../lib/builds/jobs', async original => ({ ...await original<object>(), enqueueBuild: queue.enqueue }));

const org = 'org';
const runnerRepo = `typeroll-github-builder-${digest(org).slice(0, 16)}`;
const description = `Generated Typeroll GitHub build engine ${digest(org).slice(0, 16)}`;
const owner = { id: 2, login: 'Example', type: 'Organization' };
const permissions = { contents: 'write', administration: 'write', actions: 'write', workflows: 'write' };
const installation = { id: 123, app_id: 12, account: owner, repository_selection: 'selected', suspended_at: null, permissions };
const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048, privateKeyEncoding: { type: 'pkcs8', format: 'pem' }, publicKeyEncoding: { type: 'spki', format: 'pem' } });
const runnerCommit = '1'.repeat(40);

/** A synthetic GitHub holding one generated runner repository that tests delete and recreate. */
function syntheticGithub() {
  const state = {
    repo: { id: 31, name: runnerRepo, private: true, archived: false, default_branch: 'main', owner, description } as Record<string, unknown> | null,
    workflow: { id: 88, state: 'active', path: '.github/workflows/build.yml' } as Record<string, unknown> | null,
    head: runnerCommit, created: 0, commits: 0,
  };
  const root = `/repos/Example/${runnerRepo}`;
  const json = (body: unknown, status = 200) => Response.json(body, { status });
  const notFound = () => json({ message: 'Not Found' }, 404);
  const createTree = fakeGitTrees();
  const fetch = vi.fn(async (url: string | URL, init: RequestInit = {}) => {
    const target = new URL(String(url)), route = target.pathname + target.search, method = init.method ?? 'GET';
    if (route === '/app') return json({ id: 12, slug: 'synthetic-publisher', permissions });
    if (route === '/app/installations/123') return json(installation);
    if (route === '/app/installations/123/access_tokens' && method === 'POST') return json({ token: 'synthetic-installation-token' });
    if (route === '/orgs/Example/repos' && method === 'POST') {
      const body = JSON.parse(String(init.body));
      state.created++;
      state.repo = { id: 31 + state.created, name: body.name, private: body.private, archived: false, default_branch: 'main', owner, description: body.description };
      state.workflow = null; state.head = 'a'.repeat(40);
      return json(state.repo, 201);
    }
    if (!route.startsWith(root)) throw new Error(`Unexpected provider request ${method} ${route}`);
    // GitHub answers 404 for every route of a deleted repository.
    if (!state.repo) return notFound();
    const rest = route.slice(root.length);
    if (rest === '' && method === 'GET') return json(state.repo);
    if (rest === `/actions/workflows/${state.workflow?.id}` || rest === '/actions/workflows/build.yml') return state.workflow ? json(state.workflow) : notFound();
    if (rest.startsWith('/actions/workflows/')) return notFound();
    if (rest === '/git/ref/heads/main') return json({ ref: 'refs/heads/main', object: { sha: state.head } });
    if (rest === '/contents/.github/workflows/build.yml?ref=main') return state.workflow ? json({ path: '.github/workflows/build.yml' }) : notFound();
    if (rest === '/branches/main') return json({ name: 'main', commit: { sha: state.head, commit: { tree: { sha: 'b'.repeat(40) } } } });
    if (rest === `/git/trees/${'b'.repeat(40)}?recursive=1`) return json({ tree: [], truncated: false });
    if (rest === '/git/trees' && method === 'POST') return json({ sha: createTree(JSON.parse(String(init.body))) });
    if (rest === '/git/commits' && method === 'POST') { state.commits++; return json({ sha: 'd'.repeat(40) }); }
    if (rest === '/git/refs/heads/main' && method === 'PATCH') {
      // Publishing the generated tree adds .github/workflows/build.yml; GitHub registers it as a new workflow.
      state.head = JSON.parse(String(init.body)).sha; state.workflow = { id: 99, state: 'active', path: '.github/workflows/build.yml' };
      return json({ object: { sha: state.head } });
    }
    throw new Error(`Unexpected provider request ${method} ${route}`);
  });
  return { state, fetch };
}

function readyEngine(overrides: Partial<EngineConfiguration> = {}): EngineConfiguration {
  return { provider: 'github', revision: 'engine-ready', status: 'ready', node_version: BUILD_RUNTIME, engine_source_sha256: GITHUB_ENGINE_SOURCE, static_verification: true, media_preparation: true, publication_validation: 1,
    account_id: 'a'.repeat(32), owner: 'Example', installation_id: '123', worker_tag: '', trigger_uuid: '', runner_commit: runnerCommit, token_hash: '', encrypted_token: '', setup_lease_until: 0,
    github: { repository_id: '31', owner_id: '2', repo: runnerRepo, app_bot: 'synthetic-publisher[bot]', workflow_id: 88 }, ...overrides };
}
const settingsRequest = (method: 'GET' | 'POST', body?: Record<string, unknown>) => new Request('https://cms.example.invalid/api/v1/publishing/builds',
  { method, ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
async function readSettings() {
  const response = await GET({ request: settingsRequest('GET') } as any);
  return { status: response.status, body: await response.json() };
}
async function post(body: Record<string, unknown>) {
  const response = await POST({ request: settingsRequest('POST', body) } as any);
  return { status: response.status, body: await response.json() };
}

let github: ReturnType<typeof syntheticGithub>;
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  for (const [name, value] of Object.entries({ INTEGRATIONS_SECRET_KEY: 'synthetic-encryption-key-for-tests-only-32chars', PORTAL_PUBLIC_URL: 'https://cms.example.invalid',
    TYPEROLL_PUBLISH_GITHUB_APP_ID: '12', TYPEROLL_PUBLISH_GITHUB_CLIENT_ID: 'synthetic-client', TYPEROLL_PUBLISH_GITHUB_CLIENT_SECRET: 'synthetic-client-secret', TYPEROLL_PUBLISH_GITHUB_PRIVATE_KEY: privateKey, TYPEROLL_PUBLISH_GITHUB_APP_SLUG: 'synthetic-publisher' })) vi.stubEnv(name, value);
  vi.mocked(requireAnyApiKey).mockResolvedValue({ ok: true, value: { tokenSiteId: null, tokenOrgId: org } } as any);
  queue.enqueue.mockReset();
  github = syntheticGithub(); vi.stubGlobal('fetch', github.fetch);
  const store = getStore();
  await store.setDoc(connectionPath(org, 'cloudflare'), { status: 'connected', revision: 'cf', media_ready: true,
    cloudflare: { account_id: 'a'.repeat(32), account_name: 'Build account' }, encrypted_credentials: sealCredentials(org, 'cloudflare', { api_token: 'synthetic-token' }) });
  await store.setDoc(connectionPath(org, 'github'), { status: 'connected', revision: 'gh', github: { owner: 'Example', installation_id: '123', account_id: '2', app_id: '12', account_type: 'Organization' } });
  await store.setDoc(engineConfigurationPath(org, 'github'), readyEngine());
  await store.setDoc(enginePath(org, 'github'), { ...await readGithubEngine(org), revision: 'doc-ready', state: 'ready', enabled: true, account_id: '2', account_name: 'Example' });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('a GitHub build engine whose generated runner was deleted on GitHub', () => {
  it('reports the missing repository and the setup that recreates it on check, never HTTP 502', async () => {
    github.state.repo = null;
    const checked = await post({ provider: 'github', revision: 'doc-ready' });
    expect(checked.status).toBe(200);
    expect(checked.body.engines.github).toMatchObject({ state: 'setup_required', enabled: false, issue: { code: 'runner_repo_missing' } });
    expect(checked.body.engines.github.issue.message).toContain(`Example/${runnerRepo}`);
    expect(checked.body.engines.github.issue.message).toContain('setup_organization_build_engine');
    expect(JSON.stringify(checked.body)).not.toContain('HTTP 404');
    // A second check keeps reporting it instead of failing.
    expect(await post({ provider: 'github', revision: checked.body.engines.github.revision })).toMatchObject({ status: 200, body: { engines: { github: { issue: { code: 'runner_repo_missing' } } } } });
  });

  it('reports the missing repository on the status read of an engine saved as ready', async () => {
    github.state.repo = null;
    const read = await readSettings();
    expect(read.status).toBe(200);
    expect(read.body.engines.github).toMatchObject({ state: 'setup_required', enabled: false, issue: { code: 'runner_repo_missing' } });
    expect(read.body.engines.github.issue.message).toContain('Finish build setup in Publishing → Builds');
    // Saved, so publication admission and later reads see it without asking GitHub again.
    expect(await readGithubEngine(org)).toMatchObject({ state: 'setup_required', issue: { code: 'runner_repo_missing' } });
    const calls = github.fetch.mock.calls.length;
    expect((await readSettings()).body.engines.github.issue.code).toBe('runner_repo_missing');
    expect(github.fetch.mock.calls.length).toBe(calls);
  });

  it.each([
    ['answers 404 for the workflow', (state: ReturnType<typeof syntheticGithub>['state']) => { state.workflow = null; }],
    ['lists the workflow as deleted', (state: ReturnType<typeof syntheticGithub>['state']) => { state.workflow = { ...state.workflow, state: 'deleted' }; }],
  ])('reports a missing build workflow when GitHub %s', async (_case, remove) => {
    remove(github.state);
    const read = await readSettings();
    expect(read.status).toBe(200);
    expect(read.body.engines.github).toMatchObject({ state: 'setup_required', enabled: false, issue: { code: 'runner_workflow_missing' } });
    expect(read.body.engines.github.issue.message).toContain('.github/workflows/build.yml');
    expect(read.body.engines.github.issue.message).toContain('setup_organization_build_engine');
    const checked = await post({ provider: 'github', revision: read.body.engines.github.revision });
    expect(checked).toMatchObject({ status: 200, body: { engines: { github: { state: 'setup_required', enabled: false, issue: { code: 'runner_workflow_missing' } } } } });
  });

  it('refuses a build dispatch with the missing-runner code instead of an upstream failure', async () => {
    github.state.repo = null;
    const config = readyEngine();
    await expect(dispatchGithubBuild(await githubBuildClient(config), config, 'f'.repeat(64), '11111111-1111-4111-8111-111111111111'))
      .rejects.toMatchObject({ status: 409, code: 'runner_repo_missing' });
    github.state.repo = { id: 31, name: runnerRepo, private: true, archived: false, default_branch: 'main', owner, description }; github.state.workflow = null;
    await expect(dispatchGithubBuild(await githubBuildClient(config), config, 'f'.repeat(64), '11111111-1111-4111-8111-111111111111'))
      .rejects.toMatchObject({ status: 409, code: 'runner_workflow_missing' });
  });

  it('recreates the runner on setup, after which readiness proceeds to ready', async () => {
    github.state.repo = null;
    const read = await readSettings();
    expect(read.body.engines.github.issue.code).toBe('runner_repo_missing');
    const setup = await post({ provider: 'github', action: 'setup', revision: read.body.engines.github.revision });
    expect(setup.status).toBe(200);
    expect(setup.body.engines.github).toMatchObject({ state: 'qualification_required', enabled: false, issue: { code: 'build_verification_running' } });
    expect(github.state.created).toBe(1);
    expect(queue.enqueue).toHaveBeenCalledOnce();
    const qualifying = (await readEngineConfiguration(org, 'github'))!;
    expect(qualifying).toMatchObject({ status: 'qualifying', runner_commit: 'd'.repeat(40), github: { repository_id: '32', workflow_id: 99, repo: runnerRepo } });
    // The verification build passed: the engine is saved as ready, as the qualification would leave it.
    await getStore().setDoc(engineConfigurationPath(org, 'github'), { ...qualifying, status: 'ready', qualification_key: undefined });
    const engine = await readGithubEngine(org);
    await getStore().updateDoc(enginePath(org, 'github'), { state: 'ready', enabled: true, issue: null });
    const checked = await post({ provider: 'github', revision: engine.revision });
    expect(checked).toMatchObject({ status: 200, body: { engines: { github: { state: 'ready', enabled: true, issue: null } } } });
  });

  it('keeps a present runner ready and checks GitHub at most once a minute on status reads', async () => {
    const first = await readSettings();
    expect(first.body.engines.github).toMatchObject({ state: 'ready', enabled: true, revision: 'doc-ready' });
    const calls = github.fetch.mock.calls.length;
    expect(calls).toBeGreaterThan(0);
    github.state.repo = null;
    expect((await readSettings()).body.engines.github).toMatchObject({ state: 'ready' });
    expect(github.fetch.mock.calls.length).toBe(calls);
  });
});
