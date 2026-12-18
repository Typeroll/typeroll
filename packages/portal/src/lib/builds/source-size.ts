import { encodeSource, legacySource, MAX_SOURCE_BYTES, MAX_SOURCE_FILES, MAX_LARGE_SOURCE_BYTES, MAX_LARGE_SOURCE_FILES } from './contract.mjs';
import { ConnectionError } from '../publishing/connections';
import { getStore } from '../datastore';
import { buildTasksPath, type BuildClaim, type BuildTask } from './queue';
import { selectionPath, type BuildInput, type BuildSelection, type EngineConfiguration } from './state';

const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(1);

/**
 * Encode a build source up to the hard cap of current engines
 * (MAX_LARGE_SOURCE_BYTES, MAX_LARGE_SOURCE_FILES). A source over it is a named,
 * actionable failure instead of an internal error. A dry run checks it too.
 * Whether the selected engine can read a source above the limits every engine
 * reads (MAX_SOURCE_BYTES, MAX_SOURCE_FILES) is checked when it is queued
 * (assertEngineReadsSource).
 */
export function encodeBuildSource(files: Record<string, string>, limits?: { maxBytes?: number; maxFiles?: number }) {
  try { return encodeSource(files, limits); }
  catch (error: any) {
    if (error?.code !== 'build_source_too_large') throw error;
    const largest = Object.entries(files).map(([name, text]) => [name, Buffer.byteLength(text)] as const).sort((a, b) => b[1] - a[1]).slice(0, 3);
    const details = { largest_files: largest.map(([name, bytes]) => ({ name, bytes })) };
    if (error.file_limit) throw new ConnectionError(`The publication source has ${error.files.toLocaleString('en-US')} files, over the build limit of ${error.file_limit.toLocaleString('en-US')} files. Remove unused pages, media or variants and publish again.`, 409, 'build_source_too_large',
      { source_files: error.files, limit_files: error.file_limit, ...details });
    throw new ConnectionError(`The publication source is ${mib(error.bytes)} MiB, over the ${mib(error.limit)} MiB build limit. Largest files: ${largest.map(([name, bytes]) => `${name} (${mib(bytes)} MiB)`).join(', ')}. Remove unused media or variants and publish again.`, 409, 'build_source_too_large',
      { source_bytes: error.bytes, limit_bytes: error.limit, ...details });
  }
}

/** The largest source an engine reads: what its last setup installed, or the limit of engines from before Core 0.3.134. */
export function engineSourceBytes(config: Pick<EngineConfiguration, 'source_bytes'> | null | undefined): number {
  const value = config?.source_bytes;
  return typeof value === 'number' && Number.isSafeInteger(value) && value > MAX_SOURCE_BYTES ? Math.min(value, MAX_LARGE_SOURCE_BYTES) : MAX_SOURCE_BYTES;
}

/** Only an engine that advertises more than MAX_SOURCE_BYTES reads more than MAX_SOURCE_FILES files. */
const readsLargeSource = (capacity: number, bytes: number, files: number) => capacity > MAX_SOURCE_BYTES && capacity >= bytes && files <= MAX_LARGE_SOURCE_FILES;

/**
 * Whether a runner that claimed with `capabilities` reads this source; sources every engine reads need nothing.
 * A parts source (`source_format: 'parts'`) needs `source_parts`, whatever its size.
 */
export function claimReadsSource(capabilities: Record<string, unknown>, source: Pick<BuildInput, 'source_bytes' | 'source_files' | 'source_format'>): boolean {
  const bytes = source.source_bytes ?? 0, files = source.source_files ?? 0;
  if (source.source_format !== undefined) return source.source_format === 'parts' && capabilities.source_parts === true;
  if (legacySource(bytes, files)) return true;
  return readsLargeSource(engineSourceBytes({ source_bytes: capabilities.source_bytes as number }), bytes, files);
}

/** Why this engine cannot build a source of this size, and what to do. */
export function engineSourceMessage(bytes: number, files: number, autoUpdate: boolean): string {
  return `The publication source is ${mib(bytes)} MiB in ${files.toLocaleString('en-US')} files. Build engines installed before Core 0.3.134 build sources up to ${mib(MAX_SOURCE_BYTES)} MiB and ${MAX_SOURCE_FILES.toLocaleString('en-US')} files; `
    + `a current engine builds up to ${mib(MAX_LARGE_SOURCE_BYTES)} MiB and ${MAX_LARGE_SOURCE_FILES.toLocaleString('en-US')} files. `
    + (autoUpdate ? 'Automatic engine updates are on: when no other build is running, the next publication updates the engine before it builds. Publish again then.'
      : 'Update the build engine in Publishing → Builds (setup_organization_build_engine), or turn on automatic engine updates, then publish again.')
    + ' The live site is unchanged.';
}

/**
 * Refuse to queue a source the engine cannot read: an engine from before Core
 * 0.3.134 would fail it minutes later while it downloads the source. For a
 * frozen publication the size is measured before the source is built
 * (measurePublicationSource), so a source that only an engine reading parts
 * builds is refused without being held in memory.
 */
export function assertEngineReadsSource(config: Pick<EngineConfiguration, 'source_bytes'>, bytes: number, files: number, autoUpdate: boolean) {
  if (legacySource(bytes, files) || readsLargeSource(engineSourceBytes(config), bytes, files)) return;
  throw new ConnectionError(engineSourceMessage(bytes, files, autoUpdate), 409, 'build_engine_update_required',
    { source_bytes: bytes, source_files: files, engine_source_bytes: engineSourceBytes(config), auto_update: autoUpdate });
}

/**
 * A claim from a runner that does not read the step's source (an engine or a
 * local build agent from before Core 0.3.134, see claimReadsSource). An engine's
 * claim fails the step with `source_build_engine_update_required`, which a
 * publication with automatic engine updates retries once on the updated engine
 * (engineUpdateFixes); the engine is answered with `build_engine_update_required`
 * instead of downloading a source it cannot decode. A local build agent gives the
 * step back to the cloud engine. Returns the message for the refusal.
 */
export async function refuseUnreadableSource(org: string, claim: BuildClaim, source: Pick<BuildInput, 'source_bytes' | 'source_files' | 'source_format'>, agent: boolean): Promise<string> {
  const store = getStore(), path = `${buildTasksPath(org)}/${claim.key}`, now = Date.now();
  const autoUpdate = (await store.getDoc<BuildSelection>(selectionPath(org)))?.auto_update === true;
  const message = engineSourceMessage(source.source_bytes ?? 0, source.source_files ?? 0, autoUpdate);
  const held = (task: BuildTask) => task.status === 'running' && task.lease_id === claim.lease_id;
  const task = await store.getDoc<BuildTask>(path);
  if (!task || !held(task)) return message;
  if (agent) {
    // As queue.release: the attempt and the waiting time are given back, and only the cloud engine claims it next.
    const since = task.queued_at ?? task.created_at;
    await store.compareAndUpdateDoc<BuildTask>(path, held, { status: 'queued', attempt: Math.max(0, task.attempt - 1),
      ...(Number.isFinite(since) ? { deadline: task.deadline - Math.max(0, now - since) } : {}),
      token_hash: null, lease_id: null, lease_until: 0, runner: null, cloud_only: true } as Partial<BuildTask>);
    console.warn(JSON.stringify({ event: 'build_source_unreadable', org_id: org, task: claim.key, runner: 'agent', source_bytes: source.source_bytes ?? null, source_files: source.source_files ?? null, source_format: source.source_format ?? null }));
    return message;
  }
  await store.compareAndUpdateDoc<BuildTask>(path, held, { status: 'failed', token_hash: null, lease_until: 0, completed_at: now,
    error_code: 'source_build_engine_update_required', error_detail: { cause: message, lines: [] } });
  console.warn(JSON.stringify({ event: 'build_source_unreadable', org_id: org, task: claim.key, runner: 'engine', source_bytes: source.source_bytes ?? null, source_files: source.source_files ?? null, source_format: source.source_format ?? null }));
  return message;
}
