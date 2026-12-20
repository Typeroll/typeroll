import { logSkipped } from '../runtime/error-log';
import { getStore } from '../datastore';
import { renderCachePath, type RenderCachePointer } from '../builds/state';
import { matchesRenderCacheStorage } from '../builds/storage';
import { MAX_RENDER_CACHE_BYTES } from '../builds/contract.mjs';
import { currentPublicationRendererDigest } from './source-tree';
import type { PublicationImpact } from './impact';

export interface BuildForecast {
  mode: 'full' | 'automatic' | 'unknown';
  reasons: string[];
  cache: 'available' | 'missing' | 'expired' | 'unavailable' | 'too_large' | 'not_checked';
  stored_bytes?: number;
  /** Uses completed-build metadata; object integrity and route dependencies are checked by the build. */
  reuse_verified: false;
}
const GLOBAL_KINDS = new Set(['partial', 'menu', 'template', 'block_type', 'content_type', 'form']);
const GLOBAL_CONFIGURATION = new Set(['site', 'settings', 'apps', 'runtime_dependencies', 'extensions', 'impact_origins']);
type ForecastImpact = Pick<PublicationImpact, 'changes' | 'changes_known' | 'total'>;
const globalInputsChanged = (impact: ForecastImpact) => impact.changes.some(change => GLOBAL_KINDS.has(change.kind) || change.kind === 'configuration' && GLOBAL_CONFIGURATION.has(change.id));

/** Apply source comparison after optional metadata reads have already finished. */
export function completePublicationBuildForecast(prepared: BuildForecast, impact: ForecastImpact): BuildForecast {
  if (globalInputsChanged(impact)) return { mode: 'full', cache: 'not_checked', reasons: ['global_inputs_changed'], reuse_verified: false };
  if (prepared.mode === 'automatic' && (!impact.changes_known || impact.total > impact.changes.length))
    return { ...prepared, mode: 'unknown', reasons: ['source_changes_not_fully_compared'] };
  return prepared;
}

/** Start bounded metadata I/O before projecting and fingerprinting large source bodies. */
export function preparePublicationBuildForecast(orgId: string, siteId: string, versionId: string): Promise<BuildForecast> {
  return forecastPublicationBuild(orgId, siteId, versionId, { changes: [], changes_known: true, total: 0 });
}

/** A scoped read-only prediction. No rendered HTML is downloaded or trusted here. */
async function readForecast(orgId: string, siteId: string, versionId: string, impact: ForecastImpact, signal: AbortSignal, stage: (value: string) => void): Promise<BuildForecast> {
  const result = (mode: BuildForecast['mode'], cache: BuildForecast['cache'], reasons: string[], stored_bytes?: number): BuildForecast =>
    ({ mode, cache, reasons, reuse_verified: false, ...(stored_bytes !== undefined ? { stored_bytes } : {}) });
  try {
    const pointer = await getStore().getDoc<RenderCachePointer>(renderCachePath({ org_id: orgId, site_id: siteId, version_id: versionId }));
    signal.throwIfAborted();
    if (!pointer) return result('full', 'missing', ['cache_missing']);
    if (!Number.isSafeInteger(pointer.created_at) || pointer.created_at <= 0 || !/^[a-f0-9]{64}$/.test(pointer.key) || !/^[a-f0-9-]{36}$/.test(pointer.lease) || !/^[a-f0-9]{64}$/.test(pointer.sha256))
      return result('unknown', 'unavailable', ['cache_pointer_invalid']);
    if (!pointer.kept && Date.now() - pointer.created_at >= 7 * 24 * 60 * 60_000) return result('full', 'expired', ['cache_expired']);
    // Known invalidations already prove a full build; no storage scope read is needed.
    if (globalInputsChanged(impact))
      return result('full', 'not_checked', ['global_inputs_changed']);
    if (pointer.diagnostics?.inputs?.renderer) {
      stage('renderer_identity');
      if (pointer.diagnostics.inputs.renderer !== await currentPublicationRendererDigest()) return result('full', 'not_checked', ['renderer_changed']);
    }
    signal.throwIfAborted();
    stage('storage_scope');
    if (!await matchesRenderCacheStorage(orgId, pointer, signal)) return result('full', 'unavailable', ['cache_account_changed']);
    stage('completion_receipt');
    const receipt = pointer.diagnostics, bytes = receipt?.stored_bytes;
    // The coordinator saves this receipt only for a completed attempt. Planning
    // must not wait on external storage or claim the object still exists: the
    // executor downloads/hash-checks it and falls back safely if unavailable.
    if (receipt?.storage !== 'uploaded' || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0 || !receipt.inputs?.renderer || typeof receipt.retained_routes !== 'number' || !Number.isSafeInteger(receipt.retained_routes) || receipt.retained_routes < 0)
      return result('unknown', 'not_checked', ['cache_metadata_unavailable']);
    if (bytes === 0 || receipt.retained_routes === 0) return result('full', 'not_checked', ['cache_empty'], bytes);
    if (bytes > MAX_RENDER_CACHE_BYTES) return result('full', 'too_large', ['cache_too_large'], bytes);
    return completePublicationBuildForecast(result('automatic', 'not_checked', ['cache_receipt_available', 'route_dependencies_checked_during_build'], bytes), impact);
  } catch (error) {
    logSkipped('build-forecast/readForecast/getDoc', error);
    return result('unknown', 'unavailable', ['cache_check_unavailable']);
  }
}

/** Provider outages must not hold the source-impact screen indefinitely. */
export async function forecastPublicationBuild(orgId: string, siteId: string, versionId: string, impact: ForecastImpact): Promise<BuildForecast> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stage = 'cache_pointer';
  const controller = new AbortController();
  try {
    return await Promise.race([
      readForecast(orgId, siteId, versionId, impact, controller.signal, value => { stage = value; }),
      new Promise<BuildForecast>(resolve => { timer = setTimeout(() => {
        console.warn(JSON.stringify({ event: 'publication_forecast_timeout', org_id: orgId, site_id: siteId, version_id: versionId, stage, budget_ms: 4000 }));
        resolve({ mode: 'unknown', cache: 'unavailable', reasons: ['cache_check_timeout'], reuse_verified: false });
        controller.abort();
      }, 4000); }),
    ]);
  } finally { if (timer !== undefined) clearTimeout(timer); }
}
