// Shared pieces of the taxonomy screens (TaxonomiesScreen, TaxonomyEditor,
// FieldTaxonomyLink): the response shapes of the portal taxonomy routes, one
// fetch helper that keeps the server's error code and details, the redirect
// sentence and the styles.
import type { Block } from '@typeroll/shared';
import { englishContent, type ContentT } from './content-i18n';

export interface TaxonomyTermView {
  id: string; label: string; slug: string; heading?: string; intro?: string; seo_title?: string; seo_description?: string;
  blocks_before?: Block[]; blocks_after?: Block[];
  /** Pages (saved or with unsaved changes) that have the term. */
  usage: number;
}
export interface TaxonomyFieldLink {
  content_type: string; field: string; multiple: boolean;
  /** The content type's plural name and the field's label, as people see them. */
  content_type_label?: string; field_label?: string;
}
export interface TaxonomyView { id: string; label: string; archive_path: string; fields: TaxonomyFieldLink[]; terms: TaxonomyTermView[] }
export interface TaxonomyRedirectView { from_path: string; to_path: string; action: string; reason?: string }
export interface UnmatchedValue { value: string; pages: number }
export interface LinkFieldPlan {
  taxonomy: TaxonomyView;
  dry_run: boolean;
  matches: Array<{ value: string; term_id: string; by: 'id' | 'label' | 'slug' | 'added'; pages: number }>;
  unmatched_values: UnmatchedValue[];
  added_terms: Array<{ id: string; label: string; slug: string }>;
  rewritten_pages: number;
}
export interface CreateTaxonomyPlan { taxonomy: TaxonomyView; dry_run: boolean; unmatched_values: UnmatchedValue[] }

/** An error from a taxonomy route, with the server's code and details. */
export class TaxonomyRequestError extends Error {
  constructor(message: string, public status: number, public code?: string, public details?: Record<string, unknown>) { super(message); }
}

export async function taxonomyRequest<T = any>(url: string, method: string, body?: unknown, t: ContentT = englishContent): Promise<T> {
  const response = await fetch(url, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new TaxonomyRequestError(result.error ?? t(method === 'GET' ? 'content.taxonomies.request.load_failed' : 'content.taxonomies.request.save_failed'), response.status, result.code, result.details);
  return result as T;
}

/** The portal route of the site's taxonomies, or of one of them. */
export const taxonomiesUrl = (siteId: string, taxonomyId?: string) =>
  `/api/sites/${encodeURIComponent(siteId)}/taxonomies${taxonomyId === undefined ? '' : `/${encodeURIComponent(taxonomyId)}`}`;
export const fieldLinkUrl = (siteId: string, taxonomyId: string, contentType: string, field: string) =>
  `${taxonomiesUrl(siteId, taxonomyId)}/fields/${encodeURIComponent(contentType)}/${encodeURIComponent(field)}`;
/** The site screen with one taxonomy open. */
export const taxonomyScreenHref = (siteId: string, taxonomyId?: string) =>
  `/app/sites/${encodeURIComponent(siteId)}/taxonomies${taxonomyId ? `?taxonomy=${encodeURIComponent(taxonomyId)}` : ''}`;

export const archiveAddress = (archivePath: string, slug: string) => archivePath.replace('{term}', slug);
export const countText = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;
/** The field's id, `articles.topics`: keys, and the muted detail next to its name. */
export const linkText = (link: Pick<TaxonomyFieldLink, 'content_type' | 'field'>) => `${link.content_type}.${link.field}`;
/** The field as people see it: "Articles › Topics". */
export const linkName = (link: Pick<TaxonomyFieldLink, 'content_type' | 'field' | 'content_type_label' | 'field_label'>) =>
  `${link.content_type_label || link.content_type} › ${link.field_label || link.field}`;

/** "Redirected /topics/sport/ → /news/." and the addresses that got no redirect, with why. */
export function redirectText(redirects: TaxonomyRedirectView[] | undefined, t: ContentT = englishContent): string {
  const made = (redirects ?? []).filter(redirect => redirect.action === 'created' || redirect.action === 'updated');
  const kept = (redirects ?? []).filter(redirect => redirect.action === 'kept' || redirect.action === 'skipped');
  return [made.length ? t('content.taxonomies.redirect.made', { list: made.filter(redirect => !redirect.from_path.endsWith('*')).map(redirect => `${redirect.from_path} → ${redirect.to_path}`).join(', ') }) : '',
    kept.length ? t('content.taxonomies.redirect.kept', { list: kept.map(redirect => `${redirect.from_path} (${redirect.reason ?? ''})`).join(', ') }) : ''].filter(Boolean).join(' ');
}

/** Styles of the taxonomy editors, set as HTML (React escapes `>` in server-rendered style text). */
export const TAXONOMY_EDITOR_CSS = `
  .taxonomy-editor { display:flex; flex-direction:column; gap:.6rem; min-width:0; padding:.75rem; border:1px dashed var(--color-border); border-radius:.5rem; }
  .taxonomy-editor h3 { margin:0; font-size:1rem; }
  .taxonomy-editor p { margin:0; }
  .taxonomy-editor label:not(.taxonomy-term-blocks__surface *) { display:flex; flex-direction:column; gap:.4rem; min-width:0; }
  .taxonomy-editor label:not(.taxonomy-term-blocks__surface *):has(input[type="checkbox"]), .taxonomy-editor label:not(.taxonomy-term-blocks__surface *):has(input[type="radio"]) { flex-direction:row; align-items:center; gap:.65rem; min-height:44px; }
  .taxonomy-editor :is(input:not([type="checkbox"]):not([type="radio"]), select, textarea):not(.taxonomy-term-blocks__surface *) { width:100%; box-sizing:border-box; min-width:0; min-height:44px; padding:.6rem .75rem; font:inherit; color:var(--color-text); background:var(--color-surface); border:1px solid var(--color-border); border-radius:.5rem; }
  .taxonomy-editor > button, .taxonomy-editor__add > button, .taxonomy-editor__address > button, .taxonomy-editor__choices > button { align-self:flex-start; min-height:44px; }
  .taxonomy-editor__terms { display:flex; flex-direction:column; gap:.4rem; margin:0; padding-inline-start:1.25rem; }
  .taxonomy-editor__row { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:.25rem .75rem; min-width:0; }
  .taxonomy-editor__actions { display:flex; flex-wrap:wrap; gap:.25rem; }
  .taxonomy-editor__actions button, .taxonomy-editor__actions a { min-height:44px; min-width:44px; }
  .taxonomy-editor__form, .taxonomy-editor__add, .taxonomy-editor__address, .taxonomy-editor__choices { display:flex; flex-direction:column; gap:.5rem; padding-block:.5rem; }
  .taxonomy-editor__fields { display:flex; flex-direction:column; gap:.25rem; margin:0; padding:0; list-style:none; }
  .taxonomy-editor .content-type-editor__error { color:var(--color-danger); font-size:.875rem; }
  .taxonomy-editor .content-type-editor__remove { color:var(--color-danger); }
  .taxonomy-editor__feedback { display:flex; flex-direction:column; gap:.25rem; padding-block:.25rem; }
  .taxonomy-editor__feedback ul { margin:0; padding-inline-start:1.25rem; }
  .taxonomy-editor__blocks { display:flex; flex-direction:column; gap:.5rem; min-width:0; }
  .block-builder.taxonomy-term-blocks__surface { display:block; min-height:0; padding:.75rem; border-radius:.5rem; }
`;
