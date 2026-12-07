// The cutover import inside the portal Worker (runbook steps 5–6), one bounded
// step per call. The operator drives it through the operator API; the export,
// its manifest, the identity export and every checkpoint live in the
// EU-jurisdiction migration bucket under `<run>/`:
//   store.ndjson, store.manifest.json, users.json      (uploaded by the operator)
//   verify.json, import-checkpoint.json, identity-report.json,
//   compare-checkpoint.json                            (written here)
// Checkpoints and reports hold paths and counts, never document values.

import { readLines, verifyExport, type ExportManifest, type VerifyResult } from './format';
import { compareStep, importStep, newCompareCheckpoint, newImportCheckpoint, r2ByteSource, type ByteSource, type CompareCheckpoint, type ImportCheckpoint, type R2BucketLike } from './steps';
import { shardedReader } from './compare';
import { importIdentityExport, type IdentityImportReport } from './identity';
import type { MigrationTarget } from './import';
import type { PortalAuth } from '../identity/portal-auth';

export interface MigrationBucket extends R2BucketLike {
  get(key: string, options?: { range: { offset: number; length: number } }): ReturnType<R2BucketLike['get']>;
  put(key: string, value: string): Promise<unknown>;
}

export interface MigrationRunDeps {
  bucket: MigrationBucket;
  target: MigrationTarget;
  auth: () => PortalAuth | null;
  /** Only `TYPEROLL_MIGRATION=allow` (set for the cutover window) enables the steps. */
  enabled: boolean;
}

export type MigrationAction = 'verify' | 'import' | 'identity' | 'compare' | 'status';

export interface MigrationStepRequest { run: string; action: MigrationAction; force?: boolean; maxBytes?: number; expected_sha256?: string }

interface VerificationReceipt extends VerifyResult {
  export_sha256: string;
  object_version?: string;
}

export interface MigrationStatus {
  run: string;
  export_sha256: string;
  verify: VerificationReceipt | null;
  import: Pick<ImportCheckpoint, 'cursor' | 'done' | 'report'> | null;
  identity: IdentityImportReport | null;
  compare: Pick<CompareCheckpoint, 'cursor' | 'done' | 'report'> | null;
}

const RUN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export class MigrationRunError extends Error {}

async function readJson<T>(bucket: MigrationBucket, key: string): Promise<T | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  return JSON.parse(new TextDecoder().decode(await object.arrayBuffer())) as T;
}

async function* bodyChunks(source: ByteSource): AsyncGenerator<Uint8Array> {
  // Range reads keep memory bounded whatever the export size.
  const chunk = 8 * 1024 * 1024;
  for (let offset = 0; offset < source.size; offset += chunk) {
    yield await source.read(offset, Math.min(chunk, source.size - offset));
  }
}

export async function runMigrationStep(deps: MigrationRunDeps, request: MigrationStepRequest): Promise<MigrationStatus> {
  if (!deps.enabled) throw new MigrationRunError('Migration steps are not enabled on this deployment');
  if (!RUN.test(request.run ?? '')) throw new MigrationRunError('Invalid run name');
  const { bucket } = deps, run = request.run;
  const key = (name: string) => `${run}/${name}`;
  const manifest = await readJson<ExportManifest>(bucket, key('store.manifest.json'));
  if (!manifest) throw new MigrationRunError('The run has no store.manifest.json');
  if (request.expected_sha256 !== undefined && request.expected_sha256 !== manifest.sha256) {
    throw new MigrationRunError('This migration run belongs to another export; use a new run name');
  }

  let [verified, imported, identity, compared] = await Promise.all([
    readJson<VerificationReceipt>(bucket, key('verify.json')),
    readJson<ImportCheckpoint>(bucket, key('import-checkpoint.json')),
    readJson<IdentityImportReport>(bucket, key('identity-report.json')),
    readJson<CompareCheckpoint>(bucket, key('compare-checkpoint.json')),
  ]);
  if ([verified, imported, compared].some(receipt => receipt && receipt.export_sha256 !== manifest.sha256)) {
    throw new MigrationRunError('This migration run belongs to another export; use a new run name');
  }

  const file = key('store.ndjson');
  const head = await bucket.head(file);
  if (verified?.ok && (!head || verified.object_version !== head.version)) verified = null;
  const verifiedSource = () => {
    if (!verified?.ok || !verified.object_version) throw new MigrationRunError('Verify the export before importing or comparing it');
    return r2ByteSource(bucket, file, verified.object_version);
  };

  if (request.action === 'verify') {
    if (!head) throw new MigrationRunError('The run has no store.ndjson');
    const source = await r2ByteSource(bucket, file, head.version);
    const result = await verifyExport(readLines(bodyChunks(source)), manifest);
    // The line verifier accepts a missing final newline or a UTF-8 BOM.
    // A restore cursor needs the canonical byte positions from the export.
    const problems = [...result.problems];
    if (result.ok && result.manifest?.bytes !== source.size) problems.push('file size differs from the canonical export');
    verified = { ok: problems.length === 0, problems, manifest: null, export_sha256: manifest.sha256, object_version: head.version };
    await bucket.put(key('verify.json'), JSON.stringify(verified));
  } else if (request.action === 'import') {
    const source = await verifiedSource();
    const options = { force: request.force === true };
    imported = await importStep(deps.target, source, manifest, imported ?? newImportCheckpoint(manifest, options), { ...options, maxBytes: request.maxBytes });
    await bucket.put(key('import-checkpoint.json'), JSON.stringify(imported));
  } else if (request.action === 'identity') {
    const auth = deps.auth();
    if (!auth) throw new MigrationRunError('Sign-in is not configured (AUTH_SECRET)');
    const users = await bucket.get(key('users.json'));
    if (!users) throw new MigrationRunError('The run has no users.json');
    identity = await importIdentityExport(auth, new TextDecoder().decode(await users.arrayBuffer()));
    await bucket.put(key('identity-report.json'), JSON.stringify(identity));
  } else if (request.action === 'compare') {
    if (!imported?.done) throw new MigrationRunError('Finish the import before comparing');
    const source = await verifiedSource();
    compared = await compareStep(shardedReader(deps.target), source, manifest, compared ?? newCompareCheckpoint(manifest), { maxBytes: request.maxBytes });
    await bucket.put(key('compare-checkpoint.json'), JSON.stringify(compared));
  } else if (request.action !== 'status') {
    throw new MigrationRunError('Unknown migration action');
  }
  const pick = <T extends { cursor: unknown; done: boolean; report: unknown }>(value: T | null) =>
    value && { cursor: value.cursor, done: value.done, report: value.report } as Pick<T, 'cursor' | 'done' | 'report'>;
  return {
    run,
    export_sha256: manifest.sha256,
    verify: verified,
    import: pick(imported),
    identity,
    compare: pick(compared),
  };
}
