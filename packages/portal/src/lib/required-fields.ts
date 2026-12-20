// Required content-type fields a page leaves empty.
//
// They are reported by the write that leaves them empty, not refused: a page
// may be saved before every answer is known, and pages from before a field
// became required must stay editable. Without the report nobody learns that a
// news item has no category until it is missing from its list.

import type { ContentType, FieldDefinition, Page } from '@typeroll/shared';
import { pageContentType } from './page-fields';

/** Choices listed per field; a longer list is read with the content type. */
const MAX_CHOICES = 30;

export interface RequiredFieldsWarning {
  code: 'required_fields_empty';
  message: string;
  fields: Array<{ name: string; label: string; type: string; options?: string[] }>;
}

const isEmpty = (value: unknown): boolean => value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);

export function emptyRequiredFields(type: Pick<ContentType, 'fields'>, page: Pick<Page, 'fields'>): FieldDefinition[] {
  return type.fields.filter(field => field.required && isEmpty(page.fields?.[field.name]));
}

function choices(field: FieldDefinition): string {
  const values = field.options ?? [];
  if (!values.length) return '';
  const shown = values.slice(0, MAX_CHOICES).map((value, index) => field.option_labels?.[index] && field.option_labels[index] !== value ? `${value} (${field.option_labels[index]})` : value);
  return `: ${shown.join(', ')}${values.length > MAX_CHOICES ? ` and ${values.length - MAX_CHOICES} more` : ''}`;
}

/** For the caller of the API: which fields to set, with their choices. */
export function requiredFieldsWarning(type: ContentType, page: Pick<Page, 'fields'>): RequiredFieldsWarning | null {
  // A value only someone else may set, such as the listed business itself, is not for the caller to fill in.
  const missing = emptyRequiredFields(type, page).filter(field => !field.writable_by || field.writable_by.includes('agent'));
  if (!missing.length) return null;
  return {
    code: 'required_fields_empty',
    message: `${type.label_singular} requires ${missing.map(field => `"${field.label}" (fields.${field.name})${choices(field)}`).join('; ')}. Set ${missing.length === 1 ? 'it' : 'them'} with update_page before publishing. Ask the person when the content does not make the value clear; do not guess.`,
    fields: missing.map(field => ({ name: field.name, label: field.label, type: field.type, ...(field.options?.length ? { options: field.options.slice(0, MAX_CHOICES) } : {}) })),
  };
}

export async function pageRequiredFieldsWarnings(ctx: { orgId: string; siteId: string; versionId: string }, page: Page | null | undefined): Promise<RequiredFieldsWarning[]> {
  const type = page ? await pageContentType(ctx, page) : null;
  const warning = type ? requiredFieldsWarning(type, page!) : null;
  return warning ? [warning] : [];
}

/** For a person in the editor. */
export function requiredFieldNotices(type: ContentType, page: Pick<Page, 'fields'>): string[] {
  return emptyRequiredFields(type, page).map(field => `${field.label} is empty. Fill it in under Details.`);
}
