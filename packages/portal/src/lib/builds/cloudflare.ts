import { randomUUID } from 'node:crypto';
import { getStore } from '../datastore';
import { cloudflareClient } from '../publishing/cloudflare-oauth';
import { getConnection, ConnectionError } from '../publishing/connections';
import { generatedCloudflareNames, isSharedCloudflareAccount } from '../publishing/cloudflare-account-claims';
import { ProviderError, type ProviderClient } from '../publishing/providers.mjs';
import { BUILD_PROTOCOL, BUILD_RUNTIME } from './contract.mjs';
import { ACCOUNT_OWNED_TOKEN_STEP, approvesInCloudflare, isAccountOwnedTokenRefusal, recordWorkersScriptsDenied, workersScriptsStep } from '../publishing/cloudflare-permission-issue';
import type { Connection } from '../publishing/connections';

export const enginePath = (org: string, provider: 'cloudflare' | 'github' = 'cloudflare') => `organizations/${org}/publishing/${provider === 'github' ? 'github_build_engine' : 'build_engine'}`;
export interface BuildEngine {
  revision: string;
  provider: 'cloudflare' | 'github';
  enabled: boolean;
  account_id: string | null;
  account_name: string | null;
  state: 'not_configured' | 'approval_required' | 'build_token_required' | 'setup_required' | 'qualification_required' | 'ready' | 'error';
  checked_at: string | null;
  /** GitHub engines: when a check or status read last confirmed the generated runner repository and workflow exist (ms). */
  runner_checked_at?: number;
  issue: {
    code: string; message: string; http_status?: number; provider_codes?: number[]; cause_code?: string;
    /** build_engine_update_failed: when the update failed. A status check keeps the failure while the update is still available. */
    failed_at?: string;
    /** What resolves a Cloudflare permission denial: rotate the API token, or approve permissions in Cloudflare (OAuth). */
    next_action?: 'rotate_api_token' | 'approve_permissions';
  } | null;
  worker_name: string;
  worker_found?: boolean;
  runner_repo: string;
  /** The GitHub account that holds runner_repo, from the engine configuration; null before setup. */
  runner_owner?: string | null;
  protocol: number;
  /** The Node.js version builds run on. Build settings reads take it from the engine configuration. */
  node_version: string;
  /** The Node.js version this Typeroll builds with (BUILD_RUNTIME); set by the build settings read. */
  required_node_version?: string;
  /** A ready engine should be updated (see engineUpdateReason). Set by the build settings read. */
  update_available?: boolean;
  /** capability_missing blocks publishing until the update; engine_source_changed only means older code. */
  update_reason?: 'capability_missing' | 'engine_source_changed' | null;
}
/**
 * The 409 for a stale engine revision. The revision rotates on every check,
 * setup, verification and restore, including those a publication runs on its
 * own, so the refusal carries the current one to retry with.
 */
export function buildSettingsChanged(current: Pick<BuildEngine, 'revision' | 'state'>, message = 'Build settings changed.') {
  return new ConnectionError(`${message} Retry with current_revision.`, 409, 'build_settings_changed', { current_revision: current.revision, state: current.state });
}

export async function readBuildEngine(org: string): Promise<BuildEngine> {
  const name = generatedCloudflareNames(org).build_worker;
  return await getStore().getDoc<BuildEngine>(enginePath(org)) ?? {
    revision: 'initial', provider: 'cloudflare', enabled: false, account_id: null, account_name: null,
    state: 'not_configured', checked_at: null, issue: null, worker_name: name, runner_repo: name,
    protocol: BUILD_PROTOCOL, node_version: BUILD_RUNTIME,
  };
}

/** Read provider capabilities without creating a Worker, Git repository or deployment. */
export async function inspectCloudflareBuildAccess(client: ProviderClient, account: string, workerName?: string) {
  const issues: Array<{ resource: 'workers' | 'builds'; http_status: number; provider_codes: number[] }> = [];
  const results = await Promise.allSettled([
    client(`/accounts/${account}/workers/scripts`), client(`/accounts/${account}/builds/tokens`),
  ]);
  const counts: number[] = [];
  results.forEach((result, index) => {
    if (result.status === 'fulfilled') {
      if (!Array.isArray(result.value)) throw new ConnectionError('Cloudflare returned an invalid build setup response.', 502, 'build_provider_response_invalid');
      counts.push(result.value.length);
    } else if (result.reason instanceof ProviderError) {
      issues.push({ resource: index ? 'builds' : 'workers', http_status: result.reason.status, provider_codes: result.reason.codes });
      counts.push(0);
    } else throw result.reason;
  });
  // Never return build tokens or provider credential metadata through the API.
  const workers = results[0];
  const workerFound = workers.status === 'fulfilled' && workers.value.some((worker: { id?: string }) => workerName !== undefined && worker?.id === workerName);
  const worker = workers.status === 'fulfilled' ? workers.value.find((entry: { id?: string }) => entry.id === workerName) : null;
  return { issues, workers: counts[0], build_tokens: counts[1], worker_found: workerFound, worker_tag: typeof worker?.tag === 'string' ? worker.tag : null };
}

/**
 * The message for a Cloudflare denial at Workers Scripts or Workers Builds: approved with one Cloudflare sign-in, which
 * replaces an API token too, or, where this installation has no sign-in, with a new token (Rotate API and R2 keys).
 */
export function buildPermissionDenial(connection: Pick<Connection, 'auth_method' | 'cloudflare'>, resource: 'Workers Scripts' | 'Workers Builds', denial: { http_status: number; provider_codes: number[] }, kind: 'access to' | 'changes to' = 'access to') {
  const detail = `HTTP ${denial.http_status}${denial.provider_codes.length ? `, code ${denial.provider_codes.join(', ')}` : ''}`;
  const account = connection.cloudflare?.account_name ?? 'the Cloudflare account';
  if (approvesInCloudflare(connection.auth_method)) return { next_action: 'approve_permissions' as const,
    message: `Cloudflare denied ${kind} ${resource} in ${account} (${detail}). Click Approve build permissions, approve access in Cloudflare, then return and finish build setup. Your hosting and media connections stay connected.` };
  if (resource === 'Workers Builds' && isAccountOwnedTokenRefusal('api_token', denial.http_status, denial.provider_codes)) return { next_action: 'rotate_api_token' as const,
    message: `Cloudflare refused the API token at Workers Builds in ${account} (${detail}). ${ACCOUNT_OWNED_TOKEN_STEP} Then return and finish build setup.` };
  return { next_action: 'rotate_api_token' as const, message: `Cloudflare denied ${kind} ${resource} in ${account} (${detail}). ${resource === 'Workers Scripts' ? workersScriptsStep('api_token')
    : 'The Cloudflare API token of this connection needs Workers CI: Edit and must be a user API token (My Profile → API Tokens). Replace it in Publishing → Cloudflare account → Rotate API and R2 keys. Your hosting and media stay connected.'} Then return and finish build setup.` };
}

/**
 * keepUpdateFailure: the caller found that an engine update is still available, so a build_engine_update_failed
 * issue stays on a ready engine (with its failed_at) until an update succeeds or the check finds another cause.
 */
export async function checkBuildEngine(org: string, input: Record<string, unknown>, fetchImpl: typeof fetch = fetch, options: { keepUpdateFailure?: boolean } = {}) {
  const previous = await readBuildEngine(org);
  if (input.revision !== previous.revision) throw buildSettingsChanged(previous);
  const connection = await getConnection(org, 'cloudflare');
  if (connection.status !== 'connected' || !connection.cloudflare) throw new ConnectionError('Connect the organization Cloudflare account in Publishing first.', 409, 'build_account_required');
  let next: BuildEngine = { ...previous, revision: randomUUID(), enabled: false,
    account_id: connection.cloudflare.account_id, account_name: connection.cloudflare.account_name,
    checked_at: new Date().toISOString(), worker_found: false, state: 'qualification_required', issue: null };
  try {
    const client = await cloudflareClient(org, fetchImpl);
    const access = await inspectCloudflareBuildAccess(client, connection.cloudflare.account_id, previous.worker_name);
    next.worker_found = access.worker_found;
    if (access.issues.length) {
      const denied = access.issues.find(issue => [401, 403].includes(issue.http_status));
      const issue = denied ?? access.issues[0];
      const permission = denied ? buildPermissionDenial(connection, issue.resource === 'workers' ? 'Workers Scripts' : 'Workers Builds', issue) : null;
      next = { ...next, state: denied ? 'approval_required' : 'error', issue: {
        code: denied ? 'build_permission_required' : 'build_provider_unavailable', http_status: issue.http_status, provider_codes: issue.provider_codes,
        message: permission ? permission.message : `Cloudflare could not check ${issue.resource} (HTTP ${issue.http_status}). Try checking again.`,
        ...(permission ? { next_action: permission.next_action } : {}),
      } };
      if (denied?.resource === 'workers') await recordWorkersScriptsDenied(org, 'build_engine', denied.http_status, connection);
    } else if (!access.build_tokens) next = { ...next, state: 'build_token_required', issue: { code: 'build_token_required',
      message: 'Build permissions are approved. Cloudflare has not reported a build token for this account yet. Complete the one-time setup in Cloudflare, then check again. Reconnecting your account will not create the token.' } };
    else next = { ...next, state: 'qualification_required', issue: { code: 'build_qualification_required',
      message: 'Build access is approved. Start build setup to prepare the environment and run a test build. No live site will be published.' } };
    // Several tokens, or one in an account other Organizations use: the token selected on this Organization's own trigger decides.
    if (!access.issues.length && access.worker_tag && (access.build_tokens > 1 || (access.build_tokens === 1 && await isSharedCloudflareAccount(org, connection.cloudflare.account_id)))) {
      const triggers = await client(`/accounts/${connection.cloudflare.account_id}/builds/workers/${access.worker_tag}/triggers`);
      const selected = triggers.some((trigger: any) => trigger.branch_includes?.includes('main') && !trigger.branch_excludes?.includes('main') && trigger.build_token_uuid);
      if (!selected) next = { ...next, state: 'build_token_required', issue: { code: 'build_token_selection_required',
        message: 'Choose a build token for this project in Cloudflare. Open Cloudflare setup, connect the generated GitHub repository on branch main and select its API token. Then return and finish build setup.' } };
    }
    if (!access.issues.length && access.worker_found && access.build_tokens) {
      const installed = await getStore().getDoc<{ status: string; account_id: string }>(`organizations/${org}/publishing_private/build_engine`);
      if (installed?.status === 'ready' && installed.account_id === connection.cloudflare.account_id) {
        // A check is not an update: a failed update stays reported while the update is still available.
        const failure = options.keepUpdateFailure && previous.issue?.code === 'build_engine_update_failed' ? previous.issue : null;
        next = { ...next, state: 'ready', enabled: true, issue: failure };
      }
    }
  } catch (error) {
    if (!(error instanceof ConnectionError)) throw error;
    next = { ...next, state: 'error', issue: { code: error.code ?? 'build_connection_failed', message: error.message } };
  }
  await getStore().createDocIfMissing(enginePath(org), previous);
  if (!await getStore().compareAndUpdateDoc<BuildEngine>(enginePath(org), current => current.revision === previous.revision, next))
    throw buildSettingsChanged(await readBuildEngine(org));
  return next;
}

/** Both manual dispatch and cancellation target the single organization engine. */
export async function dispatchCloudflareBuild(client: ProviderClient, target: { account_id: string; trigger_uuid: string; runner_commit: string }) {
  if (!/^[a-f0-9]{32}$/.test(target.account_id) || !/^[a-f0-9-]{36}$/.test(target.trigger_uuid) || !/^[a-f0-9]{40}$/.test(target.runner_commit)) throw new Error('Invalid organization build target');
  const result = await client(`/accounts/${target.account_id}/builds/triggers/${target.trigger_uuid}/builds`, {
    method: 'POST', body: { branch: 'main', commit_hash: target.runner_commit },
  });
  if (!/^[a-f0-9-]{36}$/.test(result?.build_uuid ?? '')) throw new ConnectionError('Cloudflare did not return a build identity. Check the running builds before retrying.', 502, 'build_dispatch_uncertain');
  return result.build_uuid as string;
}
