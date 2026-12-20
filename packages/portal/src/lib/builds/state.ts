import { getStore } from '../datastore';
import { ConnectionError, getConnection } from '../publishing/connections';
import { equalToken } from './queue';
import { sha256, BUILD_RUNTIME, LEGACY_BUILD_RUNTIME, type BuildIdentity } from './contract.mjs';

export const renderCachePath = (identity: Pick<BuildIdentity, 'org_id' | 'site_id' | 'version_id'>) => `organizations/${identity.org_id}/build_render_caches/${sha256(`${identity.site_id}\0${identity.version_id}`)}`;
export interface RenderCachePointer { key: string; lease: string; sha256: string; account: string; created_at: number; diagnostics?: NonNullable<ReturnType<typeof import('./contract.mjs').renderReport>>['cache'];
  /**
   * Set when a local build agent wrote the pointer. Cloud engine claims ignore
   * such pointers (as if missing); agents may use any. `writer_agent_id`
   * repeats the id as a top-level field so revocation can find the pointers
   * with one equality query.
   */
  writer?: CachePointerWriter; writer_agent_id?: string;
  /** The file has a copy that does not expire (render-cache.ts). Absent or false: it goes with its build after seven days. */
  kept?: boolean;
  /** Finds a deleted site's pointers. Absent before Core 0.3.146. */
  site_id?: string }
export interface CachePointerWriter { type: 'agent'; agent_id: string }
/** Whether a claim may use this render or asset cache pointer: engines never use one an agent wrote. */
export const cachePointerUsable = (pointer: Pick<RenderCachePointer, 'writer' | 'writer_agent_id'>, claimedByAgent: boolean) =>
  claimedByAgent || (!pointer.writer && !pointer.writer_agent_id);
/** The collections whose pointers a build agent may write. */
export const agentWrittenCachePaths = (org: string) => [`organizations/${org}/build_render_caches`, `organizations/${org}/build_asset_caches`];

export const assetCachePath = (identity: BuildIdentity) => `organizations/${identity.org_id}/build_asset_caches/${sha256(`${identity.site_id}\0${identity.version_id}`)}`;
export interface AssetCachePointer extends RenderCachePointer { identity: BuildIdentity }

export const dependencyCachePath = (org: string, scope: string) => `organizations/${org}/build_dependency_caches/${scope}`;
export interface DependencyCachePointer extends RenderCachePointer { scope: string }
/** Bound atomically to the queue's current authenticated lease, never inherited by its retry. */
export interface DependencyCacheLease { dependency_cache_lease?: { lease_id: string; format: 3; scope: string } }

export type BuildProvider = 'cloudflare' | 'github';
export const selectionPath = (org: string) => `organizations/${org}/publishing/build_selection`;
/**
 * auto_update: update an outdated build engine as a step of the next
 * publication. On for organizations whose engine was first set up from Core
 * 0.2.156; off (absent) for existing ones until an admin turns it on.
 */
export interface BuildSelection { provider: BuildProvider; revision: string; auto_update?: boolean;
  /** Local build agents: see local-builds.ts (normalizeLocalBuilds). */
  local_builds?: import('./local-builds').LocalBuildSettings }
export interface EngineConfiguration { publication_validation?: number; media_preparation?: boolean; static_verification?: boolean;
  /** Its runner keeps claiming while the coordinator prepares a step, so the coordinator may start it early (prewarmBuildRunner). Optional: older runners exit idle at once. */
  claim_wait?: boolean;
  /**
   * The largest build source its executor reads (its `source_bytes` claim capability,
   * MAX_LARGE_SOURCE_BYTES). Absent: an engine from before Core 0.3.134, which reads
   * MAX_SOURCE_BYTES and MAX_SOURCE_FILES. See source-size.ts.
   */
  source_bytes?: number;
  /**
   * Its executor reads a build source in content-addressed parts (its `source_parts`
   * claim capability, Core 0.3.134). A source over the limits every engine reads is
   * then written as parts; without it, such a source is refused. See source-size.ts.
   */
  source_parts?: boolean;
  /** Digest of the generated engine source installed by the last setup; see engine-source.ts. */
  engine_source_sha256?: string;
  /** The Node.js version the engine runs (BUILD_RUNTIME at its last setup); absent means LEGACY_BUILD_RUNTIME. */
  node_version?: string;
  provider?: BuildProvider;
  github?: { repository_id: string; owner_id: string; repo: string; app_bot: string; workflow_id: number };
  revision: string; account_id: string; owner: string; installation_id: string;
  worker_tag: string; trigger_uuid: string; runner_commit: string;
  token_hash: string; encrypted_token: string; status: 'preparing' | 'qualifying' | 'ready' | 'disabled';
  qualification_key?: string; provider_build_id?: string; setup_lease_until: number;
  /** The ready engine an update replaced, restored if the update does not pass verification. */
  previous?: Omit<EngineConfiguration, 'previous'> | null;
}
export const engineConfigurationPath = (org: string, provider: BuildProvider = 'cloudflare') => `organizations/${org}/publishing_private/${provider === 'github' ? 'github_build_engine' : 'build_engine'}`;
export const buildInputPath = (org: string, key: string) => `organizations/${org}/build_inputs/${key}`;
export interface BuildInput {
  /** Exact frozen media subset, under sources/<digest>.media.json. Older jobs read their full source. */
  dependency_cache_scope?: string;
  dependency_cache_install_scope?: string;
  warm_parent?: string;
  media_source_sha256?: string;
  media_batched?: boolean;
  /** The prepared-entry key format the frozen scripts/media.mjs declares. Read when the build is queued, so a claim never opens the whole source. */
  media_key_format?: number;
  /** The media scope this step prepares (publication and media preparation): a step that finishes its media stage proves it. */
  media_scope?: { scope: string; recipe: string; total: number };
  validation_source_sha256?: string;
  validation_configuration_sha256?: string;
  /** The encoded source's size and file count: a claim checks that the runner reads it (claimReadsSource). Absent on steps queued before Core 0.3.134. */
  source_bytes?: number; source_files?: number;
  /** `parts`: `source_key` is the index of a parts source (contract.mjs); only a runner that claims with `source_parts` reads it. Absent: one encoded file. */
  source_format?: 'parts';
  provider?: BuildProvider; dispatch_nonce?: string; source_key: string; kind: 'qualification' | 'publication' | 'media_preparation' | 'static_verification';
  /** False when the publication is not hosted on Pages (hosted sites): the engine returns the whole site. */
  direct_upload?: boolean; dispatch_id?: string; dispatch_uncertain?: boolean; dispatch_started_at?: number; dispatch_attempt?: number; dispatch_lease_until?: number; storage_account_id: string;
  /** The provider's status of the current dispatch, as the coordinator last read it (Cloudflare: queued, initializing, running, stopped; GitHub: queued, in_progress, completed…). */
  provider_status?: string | null; provider_status_at?: number | null;
  /** Set when the dispatch is a runner the coordinator started ahead of this step (prewarmBuildRunner): when that runner was started. */
  dispatch_prewarmed_at?: number;
  /**
   * Until when the step is kept for a local build agent (dispatchPendingBuild):
   * the cloud engine is not dispatched and its runners do not claim the step
   * before then. 0 or absent: not held.
   */
  agent_hold_until?: number }
/**
 * The organization's one runner started ahead of a publication (see
 * prewarmBuildRunner). `dispatching` records the intent before the provider
 * call, so a lost response is never followed by a blind second start.
 */
export interface BuildRunnerPrewarm {
  engine_revision: string; nonce: string; started_at: number;
  status: 'dispatching' | 'dispatched' | 'consumed';
  build_uuid: string | null;
  consumed_by?: string; consumed_at?: number;
}
export const buildRunnerPrewarmPath = (org: string) => `organizations/${org}/publishing_private/build_runner_prewarm`;
export async function readEngineConfiguration(org: string, provider: BuildProvider = 'cloudflare') { return getStore().getDoc<EngineConfiguration>(engineConfigurationPath(org, provider)); }
export async function authorizeEngine(org: string, token: string, revision: string) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(org)) throw new ConnectionError('Build engine authentication failed.', 401);
  const config = await readEngineConfiguration(org);
  if (!config || !['ready', 'qualifying'].includes(config.status) || config.revision !== revision || !equalToken(token, config.token_hash)) throw new ConnectionError('Build engine authentication failed.', 401);
  await assertEngineConnections(org, config);
  return config;
}
export async function assertEngineConnections(org: string, config: EngineConfiguration) {
  const [cf, github] = await Promise.all([getConnection(org, 'cloudflare'), getConnection(org, 'github')]);
  if (cf.status !== 'connected' || cf.cloudflare?.account_id !== config.account_id || github.status !== 'connected' || github.github?.installation_id !== config.installation_id ||
      (config.provider === 'github' && (github.github?.owner !== config.owner || github.github?.account_id !== config.github?.owner_id)))
    throw new ConnectionError('The organization publishing connection changed.', 409, 'build_connection_changed');
  return config;
}
/** Whether the engine runs BUILD_RUNTIME, the Node.js version every build step is bound to. */
export function engineRunsCurrentRuntime(config: Pick<EngineConfiguration, 'node_version'>): boolean {
  return engineRuntime(config) === BUILD_RUNTIME;
}
/** The Node.js version an engine configuration runs. */
export function engineRuntime(config: Pick<EngineConfiguration, 'node_version'>): string {
  return config.node_version ?? LEGACY_BUILD_RUNTIME;
}
