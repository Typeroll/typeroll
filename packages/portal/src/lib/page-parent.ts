// Moving a page in the site tree: the `parent` field of a page write.
//
// A page's parent is its place in the hierarchy (breadcrumb ancestry and the
// "children" menu items). It is not part of the address: the content type's
// route and an explicit `path` decide that, so a move changes no URL and
// needs no redirect. The move is drafted and saved like other content.

import type { Page } from '@typeroll/shared';
import { vstore } from './version-store';
import { overlayWorkingCopy, readWorkingCopy, refuseLockedStructure, WorkingCopyError } from './working-copy';

interface Ctx { orgId: string; siteId: string; versionId: string }

/** The page as its draft has it: a parent that is drafted but not saved counts. */
async function drafted(ctx: Ctx, pageId: string): Promise<Page | null> {
  const page = await vstore.page(ctx.orgId, ctx.siteId, ctx.versionId, pageId);
  return page ? overlayWorkingCopy(page, await readWorkingCopy(ctx, { kind: 'page', id: pageId })) : null;
}

/**
 * The parent a write may store for `pageId`: a page id of this version, or
 * null for the top level. Throws WorkingCopyError for a value that is not a
 * page id or null (400 invalid_parent), a page that does not exist here
 * (400 parent_not_found), the page itself or one of its descendants
 * (409 parent_cycle), and a change on a site whose structure is locked for
 * the writer (403 structure_locked). With `onMissing` (batch writes) a page
 * that does not exist here is accepted and reported instead of refused.
 */
export async function movedPageParent(ctx: Ctx, pageId: string, value: unknown, options: { onMissing?: (parent: string) => void } = {}): Promise<string | null> {
  if (value !== null && typeof value !== 'string') throw new WorkingCopyError('parent must be a page id, or null for the top level', 400, 'invalid_parent');
  const parent = value === null || value.trim() === '' ? null : value;
  const current = await drafted(ctx, pageId);
  if (!current) throw new WorkingCopyError('Page not found', 404);
  if ((current.parent || null) === parent) return parent;
  if (parent !== null) {
    if (parent === pageId) throw new WorkingCopyError('A page cannot be its own parent.', 409, 'parent_cycle', { page_id: pageId });
    const seen = new Set<string>();
    for (let id: string | null = parent; id; ) {
      // A loop that was already there among the ancestors is not this page's doing.
      if (seen.has(id)) break;
      seen.add(id);
      const ancestor: Page | null = await drafted(ctx, id);
      if (!ancestor) {
        // A batch write keeps what it always accepted: a parent that is not here yet is stored, with a warning.
        if (id === parent && options.onMissing) { options.onMissing(parent); break; }
        if (id === parent) throw new WorkingCopyError(`Parent page ${parent} was not found in this version. list_pages shows the page ids.`, 400, 'parent_not_found', { parent });
        break;
      }
      const next: string | null = ancestor.parent || null;
      if (next === pageId) throw new WorkingCopyError(`Page ${parent} is below page ${pageId} in the tree, so it cannot be its parent. Move ${parent} elsewhere first.`, 409, 'parent_cycle', { page_id: pageId, parent });
      id = next;
    }
  }
  await refuseLockedStructure(ctx);
  return parent;
}

/** Returned by a create or a batch write that stored a parent which is not a page of this version (yet). */
export interface ParentNotFoundWarning {
  code: 'parent_not_found';
  message: string;
  parent: string;
}

export const parentNotFoundWarning = (parent: string): ParentNotFoundWarning => ({
  code: 'parent_not_found', parent,
  message: `Parent page ${parent} is not a page of this version. It was stored as written: breadcrumbs and child lists show the page under it once a page with that id exists. list_pages shows the page ids.`,
});

/**
 * The parent a new page is created with: a page id, or null for the top
 * level. Throws WorkingCopyError for a value that is not a page id or null
 * (400 invalid_parent) and for the new page's own id (409 parent_cycle). A
 * page id that is not in this version is accepted, as it always was: imports
 * create pages in any order. `missing` then says so, for a warning.
 */
export async function newPageParent(ctx: Ctx, value: unknown, ownId?: string): Promise<{ parent: string | null; missing: boolean }> {
  if (value !== null && typeof value !== 'string') throw new WorkingCopyError('parent must be a page id, or null for the top level', 400, 'invalid_parent');
  const parent = value === null || value.trim() === '' ? null : value;
  if (parent !== null && parent === ownId) throw new WorkingCopyError('A page cannot be its own parent.', 409, 'parent_cycle', { page_id: ownId });
  return { parent, missing: parent !== null && !await drafted(ctx, parent) };
}
