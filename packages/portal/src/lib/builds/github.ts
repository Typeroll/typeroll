import { logSkipped } from '../runtime/error-log';
import { ensureGithubMainBranch } from '../publishing/providers.mjs';
import { createGithubRepository } from '../publishing/github-user';
import { githubRepositoryPending, prepareGithubRepository } from '../publishing/github-repositories';
import { randomUUID } from 'node:crypto';
import { getStore } from '../datastore';
import { ConnectionError, getConnection } from '../publishing/connections';
import { checkGithubPermissions } from '../publishing/github-permissions';
import { githubConfiguration } from '../publishing/github-connection';
import { githubAppClient, githubInstallationClient, publishTree, digest, ProviderError, type ProviderClient } from '../publishing/providers.mjs';
import { enginePath, buildSettingsChanged, type BuildEngine } from './cloudflare';
import { engineConfigurationPath, readEngineConfiguration, assertEngineConnections, type EngineConfiguration, type BuildInput } from './state';
import { buildTasksPath, buildTaskKey, type BuildTask } from './queue';
import { BUILD_PROTOCOL, BUILD_RUNTIME, MAX_LARGE_SOURCE_BYTES, encodeSource, sha256 } from './contract.mjs';
import { qualificationSource } from './qualification';
import { prepareBuildRetention } from './storage';
import { githubBuildFiles, GITHUB_ENGINE_SOURCE } from './github-source';

export async function readGithubEngine(org: string): Promise<BuildEngine> {
  return await getStore().getDoc<BuildEngine>(enginePath(org, 'github')) ?? {
    provider: 'github', revision: 'initial', state: 'not_configured', enabled: false, account_id: null, account_name: null,
    worker_name: '', runner_repo: `typeroll-github-builder-${digest(org).slice(0, 16)}`, checked_at: null, issue: null,
    protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME,
  };
}

export async function githubBuildClient(config: EngineConfiguration) {
  return githubInstallationClient({ ...githubConfiguration(), owner: config.owner, installationId: config.installation_id });
}
export function githubBuildRoot(config: EngineConfiguration) {
  if (!config.github || !/^[a-z0-9-]{1,39}$/i.test(config.owner) || !/^[a-z0-9-]{1,100}$/.test(config.github.repo)) throw new ConnectionError('GitHub build configuration is invalid.', 409);
  return `/repos/${config.owner}/${config.github.repo}`;
}

/** Provider metadata independently binds the run to the dispatch, App and immutable runner. */
export function assertGithubRun(run: any, config: EngineConfiguration, nonce: string, expectedId?: string) {
  assertGithubRunIdentity(run, config, nonce, expectedId);
  if (run.display_title !== `Typeroll build ${nonce}`) throw new ConnectionError('The GitHub run does not match this build attempt.', 409, 'github_build_run_mismatch');
}

function assertGithubRunIdentity(run: any, config: EngineConfiguration, nonce: string, expectedId?: string) {
  const github = config.github;
  if (!github || !/^[a-f0-9-]{36}$/.test(nonce) || !Number.isSafeInteger(run?.id) || (expectedId && String(run.id) !== expectedId) ||
      String(run.repository?.id) !== github.repository_id || String(run.repository?.owner?.id) !== github.owner_id ||
      run.path !== '.github/workflows/build.yml' || run.event !== 'workflow_dispatch' || run.head_sha !== config.runner_commit ||
      run.head_branch !== 'main' || run.run_attempt !== 1 || run.actor?.login !== github.app_bot ||
      run.triggering_actor?.id !== run.actor?.id) {
    throw new ConnectionError('The GitHub run does not match this build attempt.', 409, 'github_build_run_mismatch');
  }
}

/**
 * What recreates a missing generated runner: GitHub build setup, which the
 * admin runs from the portal, MCP or REST. Named in every missing-runner issue.
 */
export const GITHUB_RUNNER_SETUP_HINT = 'Run GitHub build setup to recreate it: Finish build setup in Publishing → Builds, setup_organization_build_engine with provider github in MCP, or POST /api/v1/publishing/builds with action setup and provider github. Site repositories and published sites are not affected.';
/** Issue codes for a generated runner that GitHub no longer has. Setup recreates both. */
export const GITHUB_RUNNER_MISSING_CODES = ['runner_repo_missing', 'runner_workflow_missing'] as const;
export type GithubRunnerIssue = { code: string; message: string };
const BUILD_WORKFLOW = '.github/workflows/build.yml';
const runnerName = (config: EngineConfiguration) => `${config.owner}/${config.github!.repo}`;
export function githubRunnerRepoMissing(config: EngineConfiguration): GithubRunnerIssue {
  return { code: 'runner_repo_missing', message: `The generated GitHub runner repository ${runnerName(config)} no longer exists or the GitHub App can no longer access it, so builds cannot run. ${GITHUB_RUNNER_SETUP_HINT}` };
}
export function githubRunnerWorkflowMissing(config: EngineConfiguration): GithubRunnerIssue {
  return { code: 'runner_workflow_missing', message: `The build workflow ${BUILD_WORKFLOW} is missing from the generated GitHub runner repository ${runnerName(config)}, so builds cannot run. ${GITHUB_RUNNER_SETUP_HINT}` };
}

/**
 * Whether the generated runner of a ready engine can still build: its
 * repository (the same one setup created), the build workflow and the pinned
 * runner commit. A resource GitHub answers 404 for is reported as missing,
 * never as a failed request; other provider failures are thrown.
 */
export async function githubRunnerIssue(client: ProviderClient, config: EngineConfiguration): Promise<GithubRunnerIssue | null> {
  const root = githubBuildRoot(config);
  const repository = await client(root, { missing: true });
  // A repository recreated under the same name by someone else is not the runner the engine verified.
  if (!repository || String(repository.id) !== config.github!.repository_id) return githubRunnerRepoMissing(config);
  const workflow = await client(`${root}/actions/workflows/${config.github!.workflow_id}`, { missing: true });
  if (!workflow || workflow.state === 'deleted') return githubRunnerWorkflowMissing(config);
  if (workflow.state !== 'active' || workflow.path !== BUILD_WORKFLOW) return { code: 'github_workflow_disabled', message: 'Enable Actions for the generated build repository, then check again.' };
  const ref = await client(`${root}/git/ref/heads/main`, { missing: true });
  if (ref?.object?.sha === config.runner_commit) return null;
  if (ref && !await client(`${root}/contents/${BUILD_WORKFLOW}?ref=main`, { missing: true })) return githubRunnerWorkflowMissing(config);
  return { code: 'github_runner_changed', message: 'The generated runner changed. Update the GitHub build engine before publishing.' };
}

/** A GitHub 404 outside the runner reads: a resource the engine needs is gone, not an upstream failure. */
function githubNotFound(error: unknown) {
  if (!(error instanceof ProviderError) || error.provider !== 'GitHub' || error.status !== 404) return error;
  return new ConnectionError('GitHub could not find a resource the build engine needs, such as the publisher App installation. Check the GitHub connection in Publishing, then run GitHub build setup again.', 409, 'github_resource_missing');
}

/**
 * The status read's own runner check: a ready GitHub engine whose repository
 * or workflow GitHub no longer has is shown as needing setup. At most once a
 * minute; a failed or inconclusive read leaves the saved state unchanged.
 */
export const GITHUB_RUNNER_CHECK_INTERVAL_MS = 60_000;
export async function refreshGithubRunnerState(org: string, engine: BuildEngine): Promise<BuildEngine> {
  if (engine.state !== 'ready' || !engine.enabled || Date.now() - (engine.runner_checked_at ?? 0) < GITHUB_RUNNER_CHECK_INTERVAL_MS) return engine;
  const config = await readEngineConfiguration(org, 'github');
  if (config?.status !== 'ready' || !config.github) return engine;
  let issue: GithubRunnerIssue | null;
  try {
    await assertEngineConnections(org, config);
    issue = await githubRunnerIssue(await githubBuildClient(config), config);
  } catch (error) { logSkipped('github/refreshGithubRunnerState/assertEngineConnections', error); return engine; }
  const store = getStore(), path = enginePath(org, 'github'), checked = Date.now();
  if (!issue || !(GITHUB_RUNNER_MISSING_CODES as readonly string[]).includes(issue.code)) {
    await store.compareAndUpdateDoc<BuildEngine>(path, value => value.revision === engine.revision, { runner_checked_at: checked });
    return { ...engine, runner_checked_at: checked };
  }
  const next: BuildEngine = { ...engine, revision: randomUUID(), state: 'setup_required', enabled: false, checked_at: new Date(checked).toISOString(), runner_checked_at: checked, issue };
  if (!await store.compareAndUpdateDoc<BuildEngine>(path, value => value.revision === engine.revision, next)) return readGithubEngine(org);
  return next;
}

/** A build found the runner of the ready engine missing: show it as needing setup, as the status read would. */
export async function recordGithubRunnerMissing(org: string, issue: GithubRunnerIssue) {
  const engine = await readGithubEngine(org);
  if (engine.state !== 'ready') return;
  await getStore().compareAndUpdateDoc<BuildEngine>(enginePath(org, 'github'), value => value.revision === engine.revision,
    { revision: randomUUID(), state: 'setup_required', enabled: false, checked_at: new Date().toISOString(), runner_checked_at: Date.now(), issue });
}

export async function dispatchGithubBuild(client: ProviderClient, config: EngineConfiguration, key: string, nonce: string) {
  if (!/^[a-f0-9]{64}$/.test(key) || !/^[a-f0-9-]{36}$/.test(nonce)) throw new ConnectionError('Invalid build dispatch.', 400);
  const root = githubBuildRoot(config);
  let ref, workflow, missing: GithubRunnerIssue | null = null;
  try {
    ref = await client(`${root}/git/ref/heads/main`, { missing: true });
    workflow = await client(`${root}/actions/workflows/${config.github!.workflow_id}`, { missing: true });
    // GitHub answers 404 for every route of a deleted repository: say which part is gone.
    if (!ref || !workflow || workflow.state === 'deleted') missing = await githubRunnerIssue(client, config);
  } catch (error) {
    throw new ConnectionError(`GitHub build setup could not be read${error instanceof ProviderError ? ` (HTTP ${error.status})` : ''}. Check repository Actions access in Publishing → Builds.`, 502, 'github_runner_unavailable');
  }
  if (missing && (GITHUB_RUNNER_MISSING_CODES as readonly string[]).includes(missing.code)) throw new ConnectionError(missing.message, 409, missing.code);
  if (ref?.object?.sha !== config.runner_commit) throw new ConnectionError('The generated GitHub runner was changed. Update it in Publishing → Builds.', 409, 'github_runner_changed');
  if (!workflow || workflow.state !== 'active' || workflow.path !== BUILD_WORKFLOW) throw new ConnectionError('Enable Actions for the generated build repository, then retry.', 409, 'github_workflow_disabled');
  let response;
  try {
    response = await client(`${root}/actions/workflows/${workflow.id}/dispatches`, {
      method: 'POST', body: { ref: 'main', inputs: { task_key: key, dispatch_nonce: nonce } },
    });
  } catch (error) {
    if (error instanceof ProviderError && error.status >= 400 && error.status < 500 && error.status !== 408)
      throw new ConnectionError(`GitHub rejected the build request (HTTP ${error.status}). Check Actions access and build allowances in the connected GitHub account, then retry.`, 502, 'github_dispatch_rejected');
    throw error;
  }
  if (!Number.isSafeInteger(response?.workflow_run_id)) throw new ConnectionError('GitHub did not return the build identity. Typeroll will check its history before retrying.', 502, 'github_dispatch_uncertain');
  return String(response.workflow_run_id);
}

export async function readGithubDispatch(client: ProviderClient, config: EngineConfiguration, input: BuildInput) {
  const root = githubBuildRoot(config);
  if (input.dispatch_id) {
    const run = await client(`${root}/actions/runs/${input.dispatch_id}`);
    // GitHub initially returns the workflow's fallback title before evaluating
    // run-name. This is only a pending observation, never a claim or cancel grant.
    if (run.status === 'queued' && run.display_title !== `Typeroll build ${input.dispatch_nonce}`) {
      assertGithubRunIdentity(run, config, input.dispatch_nonce!, input.dispatch_id);
      return null;
    }
    assertGithubRun(run, config, input.dispatch_nonce!, input.dispatch_id); return run;
  }
  const history = await client(`${root}/actions/workflows/${config.github!.workflow_id}/runs?event=workflow_dispatch&per_page=100`);
  const runs = history.workflow_runs.filter((run: any) => run.display_title === `Typeroll build ${input.dispatch_nonce}`);
  if (runs.length !== 1) return null; // Missing or ambiguous history cannot authorize another dispatch.
  const run = await client(`${root}/actions/runs/${runs[0].id}`);
  assertGithubRun(run, config, input.dispatch_nonce!); return run;
}

export async function configureGithubEngine(org: string, input: Record<string, unknown>) {
  const current = await readGithubEngine(org), previous = await readEngineConfiguration(org, 'github');
  if (input.revision !== current.revision) throw buildSettingsChanged(current);
  if (input.action && !['check', 'setup'].includes(String(input.action))) throw new ConnectionError('Unknown GitHub build action.', 400);
  if (previous?.status === 'qualifying') {
    try { await (await import('./jobs')).completedBuild(org, previous.qualification_key!); }
    catch (error) {
      if (!(error instanceof ConnectionError)) throw error;
      await getStore().compareAndUpdateDoc<EngineConfiguration>(engineConfigurationPath(org, 'github'), value => value.revision === previous.revision && value.status === 'qualifying', { status: 'disabled' });
      const issue = { code: error.code ?? 'github_qualification_failed', message: error.message };
      if (!await (await import('./engine-restore')).restorePreviousEngine(org, previous, issue))
        await getStore().updateDoc(enginePath(org, 'github'), { revision: randomUUID(), state: 'error', enabled: false, issue });
    }
    return readGithubEngine(org);
  }
  const connection = await getConnection(org, 'github');
  if (connection.status !== 'connected' || !connection.github) throw new ConnectionError('Connect GitHub in Publishing first.', 409, 'github_connection_required');
  const permissions = await checkGithubPermissions(org).catch(error => { throw githubNotFound(error); });
  const next: BuildEngine = { ...current, revision: randomUUID(), account_id: connection.github.account_id, account_name: connection.github.owner,
    checked_at: new Date().toISOString(), state: permissions.state === 'up_to_date' ? 'setup_required' : 'approval_required', enabled: false,
    issue: permissions.state === 'up_to_date' ? null : { code: 'github_build_permissions_required', message: permissions.message } };
  const store = getStore(), path = engineConfigurationPath(org, 'github');
  if (permissions.state !== 'up_to_date' || input.action !== 'setup') {
    if (permissions.state === 'up_to_date' && previous?.status === 'ready') {
      await assertEngineConnections(org, previous);
      try {
        const issue = await githubRunnerIssue(await githubBuildClient(previous), previous);
        if (issue) next.issue = issue; else { next.state = 'ready'; next.enabled = true; }
      } catch (error) { throw githubNotFound(error); }
      next.runner_checked_at = Date.now();
    }
    await store.createDocIfMissing(enginePath(org, 'github'), current);
    if (!await store.compareAndUpdateDoc<BuildEngine>(enginePath(org, 'github'), value => value.revision === current.revision, next)) throw buildSettingsChanged(await readGithubEngine(org));
    return next;
  }
  const cf = await getConnection(org, 'cloudflare');
  if (cf.status !== 'connected' || !cf.cloudflare) throw new ConnectionError('Connect the organization Cloudflare account and prepare Media storage first.', 409);
  const origin = new URL(process.env.PORTAL_PUBLIC_URL ?? '');
  if (origin.protocol !== 'https:' || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash) throw new ConnectionError('GitHub builds require this Typeroll server’s public HTTPS address.', 409);
  if ((previous?.setup_lease_until ?? 0) > Date.now()) throw new ConnectionError('GitHub setup is already running.', 409);
  const pending = await store.listDocs<BuildTask>(buildTasksPath(org), { filters: [{ field: 'status', op: 'in', value: ['queued', 'running'] }], limit: 100 });
  if (previous && pending.some(task => task.engine_revision === previous.revision)) throw new ConnectionError('Wait for current GitHub builds to finish before updating this engine.', 409);
  const revision = randomUUID();
  const { previous: _older, ...replaced } = previous ?? { previous: null };
  let config: EngineConfiguration = { previous: previous?.status === 'ready' ? replaced as Omit<EngineConfiguration, 'previous'> : null, media_preparation: true, static_verification: true, source_bytes: MAX_LARGE_SOURCE_BYTES, source_parts: true, publication_validation: 1, engine_source_sha256: GITHUB_ENGINE_SOURCE, node_version: BUILD_RUNTIME, provider: 'github', revision, owner: connection.github.owner, installation_id: connection.github.installation_id,
    account_id: cf.cloudflare.account_id, worker_tag: '', trigger_uuid: '', runner_commit: '', token_hash: '', encrypted_token: '', status: 'preparing', setup_lease_until: Date.now() + 180000 };
  if (previous) {
    if (!await store.compareAndUpdateDoc<EngineConfiguration>(path, value => value.revision === previous.revision && value.setup_lease_until <= Date.now(), config)) throw new ConnectionError('GitHub build settings changed.', 409);
  } else if (!await store.createDocIfMissing(path, config)) throw new ConnectionError('GitHub setup already started.', 409);
  try {
    await store.createDocIfMissing(enginePath(org, 'github'), current);
    await store.updateDoc(enginePath(org, 'github'), { ...next, state: 'setup_required', issue: { code: 'build_preparing', message: 'Preparing the GitHub build engine…' } });
    await prepareBuildRetention(org);
    const app = await githubAppClient(githubConfiguration())('/app');
    if (!/^[a-z0-9-]+$/.test(app.slug)) throw new ConnectionError('The publisher App identity is invalid.', 409);
    const client = await githubBuildClient(config), root = `/repos/${config.owner}/${current.runner_repo}`;
    const description = `Generated Typeroll GitHub build engine ${digest(org).slice(0, 16)}`;
    let repo = await prepareGithubRepository(client, { owner: config.owner, name: current.runner_repo,
      create: () => createGithubRepository(org, client, connection.github!, { name: current.runner_repo, private: true, auto_init: true, description, has_issues: false, has_projects: false, has_wiki: false }) });
    if (!repo) throw githubRepositoryPending();
    if (!repo.private || repo.archived || String(repo.owner?.id) !== connection.github.account_id || repo.description !== description) throw new ConnectionError('The generated GitHub build repository belongs to another integration.', 409);
    repo = await ensureGithubMainBranch(client, { owner: config.owner, repo: current.runner_repo, repository: repo });
    const published = await publishTree(client, { owner: config.owner, repo: current.runner_repo, files: githubBuildFiles(origin.origin, org, revision), message: 'Update the organization GitHub build executor' });
    let workflow;
    for (let attempt = 0; attempt < 6; attempt++) {
      workflow = await client(`${root}/actions/workflows/build.yml`, { missing: true });
      if (workflow) break;
      if (attempt < 5) await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 1000));
    }
    if (!workflow || workflow.state !== 'active' || workflow.path !== '.github/workflows/build.yml' || !Number.isSafeInteger(workflow.id)) throw new ConnectionError('GitHub has not enabled the generated workflow yet. Check Actions access and retry setup.', 409, 'github_workflow_pending');
    config.runner_commit = published.commit;
    config.github = { repository_id: String(repo.id), owner_id: String(repo.owner.id), repo: current.runner_repo, app_bot: `${app.slug}[bot]`, workflow_id: workflow.id };
    await assertEngineConnections(org, config);
    const publicationId = sha256(`github-qualification:${org}:${revision}`), source = qualificationSource(publicationId);
    const identity = { org_id: org, site_id: 'engine-qualification', version_id: 'main', job_id: revision, publication_id: publicationId, commit: config.runner_commit, branch: 'main' };
    config = { ...config, status: 'qualifying', setup_lease_until: 0, qualification_key: buildTaskKey({ ...identity, protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME, source_sha256: sha256(encodeSource(source)) }) };
    await store.updateDoc(path, config);
    await store.updateDoc(enginePath(org, 'github'), { revision: randomUUID(), state: 'qualification_required', enabled: false, issue: { code: 'build_verification_running', message: 'Verifying GitHub identity, isolated execution and media-storage transfer. This page updates automatically.' } });
    await (await import('./jobs')).enqueueBuild(config, identity, source, 'qualification');
    return readGithubEngine(org);
  } catch (error) {
    if (config.qualification_key) await new (await import('./queue')).OrganizationBuildQueue().cancel(org, config.qualification_key);
    await store.compareAndUpdateDoc<EngineConfiguration>(path, value => value.revision === revision, { status: 'disabled', setup_lease_until: 0 });
    const issue = { code: 'github_build_setup_failed', message: error instanceof ConnectionError ? error.message : 'GitHub setup could not finish. Check the organization connections and retry.' };
    if (await (await import('./engine-restore')).restorePreviousEngine(org, config, issue)) return readGithubEngine(org);
    await store.updateDoc(enginePath(org, 'github'), { revision: randomUUID(), state: 'error', enabled: false, issue });
    throw githubNotFound(error);
  }
}
