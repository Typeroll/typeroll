// The ids of the pages a version's last publication holds, kept beside its
// live files. The frozen publication is read once for it, and only the part
// with its fingerprints, so a page that became a draft can be told apart from
// one that never reached the site without reading the publication each time.

import { paths } from '@typeroll/shared';
import { getStore } from './datastore';
import { versionPublication } from './publishing/site-preview';
import { readSnapshotFields, type SnapshotReference } from './publishing/publication-snapshot';
import { fallBack, ignoreError } from './runtime/error-log';

type Reference = SnapshotReference & { snapshot_job_id?: string; publication_id?: string };
interface PublishedPages { publication_id: string; ids: string[] }

/** About 1.2 MB of ids; a document holds 1.9 MB. */
const MAX_IDS = 40_000;

/**
 * Null when it is not known: no publication, one from before publications
 * recorded where their parts are, or (`stored`) one not looked at yet.
 */
export async function publishedPageIds(orgId: string, siteId: string, versionId: string, options: { stored?: boolean } = {}): Promise<Set<string> | null> {
  const store = getStore(), path = `${paths.site(orgId, siteId)}/live_files/published-${versionId}`;
  const [kept, reference] = await Promise.all([store.getDoc<PublishedPages>(path), versionPublication<Reference>(orgId, siteId, versionId)]);
  if (!reference?.publication_id) return null;
  if (kept?.publication_id === reference.publication_id) return new Set(kept.ids);
  if (options.stored || !reference.snapshot_job_id) return null;
  const fields = await readSnapshotFields({ orgId, siteId, jobId: reference.snapshot_job_id }, reference, ['source_impact_snapshot']).catch(fallBack('published-pages/readSnapshotFields', null));
  const entries: unknown = fields?.source_impact_snapshot?.entries;
  if (!Array.isArray(entries)) return null;
  const ids = entries.filter(entry => entry?.kind === 'page' && typeof entry.id === 'string').map(entry => entry.id as string);
  if (ids.length > MAX_IDS) return null;
  await store.setDoc(path, { publication_id: reference.publication_id, ids }).catch(ignoreError('published-pages/setDoc'));
  return new Set(ids);
}
