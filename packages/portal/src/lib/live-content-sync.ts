// Republishes every live file of an organization's sites: each snippet and
// the live site fields. Run once when the organization's media storage
// becomes ready, so content saved before then (when it could only reach
// pages at publication) is live too. Failures are logged, never thrown.

import { ignoreError } from './runtime/error-log';
import { MAIN_VERSION_ID, paths, type Site } from '@typeroll/shared';
import { liveStatePath, type MovedLiveContent } from './publishing/live-files';
import { snapshotChunkPath } from './publishing/publication-snapshot';
import { getStore } from './datastore';
import { listSnippets, publishSnippetLive } from './snippet-write';
import { publishLiveSiteFields } from './live-site-fields';
import { appFilesSiteChanged } from './app-files/service';
import { refreshLiveLists } from './live-lists';
import { vstore } from './version-store';

export async function republishSiteLiveFiles(orgId: string, siteId: string): Promise<{ published: number; failed: number }> {
  let published = 0, failed = 0;
  const count = (result: { published: boolean } | undefined) => { if (result) result.published ? published++ : failed++; };
  for (const snippet of await listSnippets({ orgId, siteId })) count(await publishSnippetLive({ orgId, siteId }, snippet));
  const fields = await vstore.siteFields(orgId, siteId, MAIN_VERSION_ID);
  const live = await publishLiveSiteFields({ orgId, siteId, versionId: MAIN_VERSION_ID }, fields, null);
  if (live && !('removed' in live)) count(live);
  await refreshLiveLists(orgId, siteId, { rewrite: true });
  await appFilesSiteChanged(orgId, siteId, { installation: true });
  return { published, failed };
}

/**
 * The first publication of a site that arrived with its domain: its pages read
 * live files from the Organization's own media host now. What was saved since
 * the hand-over is written there, and the record of the sender's publication
 * (live-files.ts MovedLiveContent) is no longer needed.
 */
export async function settleMovedLiveContent(orgId: string, siteId: string): Promise<void> {
  const store = getStore(), path = liveStatePath(orgId, siteId, 'moved');
  const moved = await store.getDoc<MovedLiveContent>(path);
  if (!moved) return;
  const { failed } = await republishSiteLiveFiles(orgId, siteId);
  if (failed) throw new Error(`${failed} live file(s) could not be written`);
  await store.deleteDoc(path);
  if (!moved.publication) return;
  for (let index = 0; index < moved.publication.snapshot_chunks; index++) {
    await store.deleteDoc(snapshotChunkPath({ orgId, siteId, jobId: moved.publication.snapshot_job_id }, moved.publication, index)).catch(ignoreError('live-content-sync/settleMovedLiveContent/deleteDoc'));
  }
}

export async function republishOrganizationLiveFiles(orgId: string): Promise<void> {
  for (const site of await getStore().listDocs<Site>(paths.sites(orgId))) {
    try { await republishSiteLiveFiles(orgId, site.id); }
    catch (error) { console.warn(`[live-files] site ${site.id}: live files not republished`, error instanceof Error ? error.message : error); }
  }
}
