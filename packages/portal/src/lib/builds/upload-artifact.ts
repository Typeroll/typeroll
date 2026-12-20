// Retained upload artifacts (P37): the validated output an engine keeps in the
// Organization's private build storage before its upload, so a failed upload is
// retried without building (direct-upload.mjs, queue.ts uploadRetry).
//
// Lifecycle: one retained artifact per Site version. It is deleted when its step
// completes (the upload succeeded and the receipt holds what the deployment
// needs) or when a newer publication of the same Site version keeps its own or
// queues its build. Deletion uses the platform's DeleteObjects batching
// (net/s3-batch.ts). Objects live under the attempt's task prefix, so the
// seven-day lifecycle of temporary build objects removes anything missed.

import { logSkipped } from '../runtime/error-log';
import { getStore } from '../datastore';
import { sha256, type BuildIdentity } from './contract.mjs';
import { buildStorage } from './storage';
import { buildTasksPath, uploadArtifactKeys, type BuildTask, type UploadArtifactRecord } from './queue';

export const uploadArtifactPointerPath = (identity: Pick<BuildIdentity, 'org_id' | 'site_id' | 'version_id'>) =>
  `organizations/${identity.org_id}/build_upload_artifacts/${sha256(`${identity.site_id}\0${identity.version_id}`)}`;
export interface UploadArtifactPointer { key: string; lease: string; recorded_at: number }

/** Delete a retained artifact's objects. Never throws: the storage lifecycle is the backstop. */
export async function deleteUploadArtifact(org: string, key: string, record: UploadArtifactRecord): Promise<boolean> {
  try {
    const result = await buildStorage(org, storage => storage.remove(uploadArtifactKeys(org, key, record)));
    const failed = result.failed.length;
    console.info(JSON.stringify({ event: 'build_upload_artifact_deleted', org_id: org, task: key, objects: uploadArtifactKeys(org, key, record).length, failed }));
    return failed === 0;
  } catch (error) {
    console.warn(JSON.stringify({ event: 'build_upload_artifact_not_deleted', org_id: org, task: key, error: error instanceof Error ? error.message : String(error) }));
    return false;
  }
}

/** Delete the artifact a pointer names when its step no longer needs it, and forget it on that step. */
async function releasePointed(org: string, pointer: UploadArtifactPointer) {
  const store = getStore(), path = `${buildTasksPath(org)}/${pointer.key}`;
  const task = await store.getDoc<BuildTask>(path);
  // A step still queued or running keeps its artifact; the lifecycle removes it if nothing else does.
  if (!task?.upload_artifact || task.upload_artifact.lease !== pointer.lease || ['queued', 'running'].includes(task.status)) return;
  await deleteUploadArtifact(org, pointer.key, task.upload_artifact);
  await store.compareAndUpdateDoc<BuildTask>(path, current => !['queued', 'running'].includes(current.status) && current.upload_artifact?.lease === pointer.lease,
    { upload_artifact: null, upload_retry_pending: false });
}

/** This step now keeps its Site version's retained artifact; the one it replaces is deleted. */
export async function recordUploadArtifactPointer(identity: BuildIdentity, key: string, record: UploadArtifactRecord) {
  try {
    const store = getStore(), path = uploadArtifactPointerPath(identity);
    const previous = await store.getDoc<UploadArtifactPointer>(path);
    await store.setDoc(path, { key, lease: record.lease, recorded_at: record.recorded_at } satisfies UploadArtifactPointer);
    if (previous && previous.key !== key) await releasePointed(identity.org_id, previous);
  } catch { console.warn('[upload-artifact] optional pointer could not be saved; the storage lifecycle removes the artifact'); }
}

/** A newer publication of the Site version queued its build: the older retained artifact is no longer retried. */
export async function releaseReplacedUploadArtifact(identity: Pick<BuildIdentity, 'org_id' | 'site_id' | 'version_id'>, key: string) {
  try {
    const store = getStore(), path = uploadArtifactPointerPath(identity);
    const previous = await store.getDoc<UploadArtifactPointer>(path);
    if (!previous || previous.key === key) return;
    await releasePointed(identity.org_id, previous);
    await store.deleteDoc(path);
  } catch { console.warn('[upload-artifact] replaced artifact not released; the storage lifecycle removes it'); }
}

/** The step completed: its upload succeeded, so its retained artifact is deleted. */
export async function releaseCompletedUploadArtifact(org: string, key: string, task: BuildTask) {
  const record = task.upload_artifact;
  if (!record) return;
  await deleteUploadArtifact(org, key, record);
  try {
    const store = getStore();
    await store.compareAndUpdateDoc<BuildTask>(`${buildTasksPath(org)}/${key}`, current => current.status === 'completed' && current.upload_artifact?.lease === record.lease,
      { upload_artifact: null, upload_retry_pending: false });
    const path = uploadArtifactPointerPath(task.identity);
    const pointer = await store.getDoc<UploadArtifactPointer>(path);
    if (pointer?.key === key) await store.deleteDoc(path);
  } catch (error) { logSkipped('upload-artifact/releaseCompletedUploadArtifact/getStore', error); /* The objects are gone; a stale record only names them. */ }
}
