/**
 * Auto-snapshot helper. Every meaningful save (page / partial / menu PUT,
 * site fields) calls snapshot() with the *pre-edit* doc; we write that snapshot
 * to the active version's revisions subcollection and trim the history so
 * each doc keeps at most CAP entries.
 *
 * Revisions are version-local — they don't fall back through the chain. A
 * fresh branch has zero revisions until you edit something on it. Switch to
 * main to see main's history.
 */

import { ignoreError } from './runtime/error-log';
import { paths } from '@typeroll/shared';
import type { Menu, Page, Partial as PartialDoc, Revision, RevisionKind, SiteFields } from '@typeroll/shared';
import { getStore } from './datastore';
import { runMaintenance } from './runtime/background-tasks';

/** How many revisions to keep per doc per branch. Oldest get pruned. */
const CAP = 100;

interface SnapshotArgs {
  orgId: string;
  siteId: string;
  versionId: string;
  kind: RevisionKind;
  /** Page id, partial id or menu id; `default` for the site fields. */
  resourceIds: string[];
  doc: Record<string, unknown>;
  createdBy: string;
  note?: string;
}

function collectionPath(args: { orgId: string; siteId: string; versionId: string; kind: RevisionKind; resourceIds: string[] }): string {
  const { orgId, siteId, versionId, kind, resourceIds } = args;
  if (kind === 'page') return paths.revisions(orgId, siteId, resourceIds[0], versionId);
  if (kind === 'partial') return paths.partialRevisions(orgId, siteId, resourceIds[0], versionId);
  if (kind === 'menu') return paths.menuRevisions(orgId, siteId, resourceIds[0], versionId);
  if (kind === 'site_fields') return `${paths.siteFields(orgId, siteId, versionId)}/revisions`;
  throw new Error('Unknown revision kind');
}

export function revisionEffect(args: SnapshotArgs) {
  const collPath = collectionPath(args);
  // Drop the id off the snapshotted doc so restoring doesn't try to re-inject
  // it as a real field — id is encoded by the doc's path on disk/Firestore.
  const { id: _id, ...body } = args.doc;
  const revId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const rev: Omit<Revision, 'id'> = {
    kind: args.kind,
    created_at: new Date().toISOString(),
    created_by: args.createdBy,
    note: args.note,
    doc: body as Record<string, unknown>,
  };
  return { path: `${collPath}/${revId}`, data: rev as unknown as Record<string, unknown>, expected: null, replace: true };
}

export async function snapshotRevision(args: SnapshotArgs): Promise<string> {
  const effect = revisionEffect(args);
  await getStore().setDoc(effect.path, effect.data);
  await pruneRevisions(args);
  return effect.path.split('/').at(-1)!;
}

export async function pruneRevisions(args: SnapshotArgs): Promise<void> {
  const store = getStore(), collPath = collectionPath(args);

  // Prune anything beyond CAP. List, sort by created_at desc, delete the tail.
  await runMaintenance(async () => {
    const all = await store.listDocs<Revision>(collPath);
    if (all.length > CAP) {
      all.sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
      const toDelete = all.slice(CAP);
      for (const r of toDelete) {
        await store.deleteDoc(`${collPath}/${r.id}`).catch(ignoreError('revisions/pruneRevisions/deleteDoc'));
      }
    }
  });
}

export async function listRevisions(args: {
  orgId: string; siteId: string; versionId: string; kind: RevisionKind; resourceIds: string[];
}): Promise<Revision[]> {
  const list = await getStore().listDocs<Revision>(collectionPath(args));
  list.sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? ''));
  return list;
}

export async function getRevision(args: {
  orgId: string; siteId: string; versionId: string; kind: RevisionKind; resourceIds: string[]; revId: string;
}): Promise<Revision | null> {
  const doc = await getStore().getDoc<Revision>(`${collectionPath(args)}/${args.revId}`);
  return doc;
}

/** Type aliases for the common cases — keep call sites tight. */
export type PageRevision = Revision<Partial<Page>>;
export type PartialRevision = Revision<Partial<PartialDoc>>;
export type MenuRevision = Revision<Partial<Menu>>;
export type SiteFieldsRevision = Revision<Partial<SiteFields>>;
