import { vstore } from './version-store';

/** A content type as a person chooses or reads it. */
export interface ContentTypeOption { id: string; label: string }

/** The site's content types as they are chosen, pages first. */
export async function contentTypeOptions(ref: { orgId: string; siteId: string }, versionId = 'main'): Promise<ContentTypeOption[]> {
  const types = await vstore.contentTypes(ref.orgId, ref.siteId, versionId);
  return [{ id: 'page', label: 'Pages' }, ...types.filter(type => type.id !== 'page')
    .map(type => ({ id: type.id, label: type.label_plural || type.label_singular || type.name || type.id })).sort((a, b) => a.label.localeCompare(b.label))];
}
