// Required and recommended fields of a content type.
//
// A required field holds for every page visitors can reach: no write, from the
// portal, the API or MCP, may publish or schedule a page without it, or empty
// it on a live page. A draft may be incomplete, and a live page from before
// the field became required stays editable.
//
// A recommended field never stops a write. Both kinds are reported by the
// write that leaves them empty; otherwise nobody learns that a news item has
// no category until it is missing from its list.

import type { ContentType, FieldDefinition, Page } from '@typeroll/shared';
import { writableBy, type WriteActor } from './field-authority';
import { pageContentType } from './page-fields';
import { isLivePageStatus } from './redirect-hygiene';

/** Choices listed per field; a longer list is read with the content type. */
const MAX_CHOICES = 30;

type Level = 'required' | 'recommended';
type PageFields = Pick<Page, 'fields'>;
type PageState = PageFields & Partial<Pick<Page, 'status' | 'publish_at'>>;

export interface EmptyFieldReport { name: string; label: string; type: string; options?: string[] }

export interface EmptyFieldsWarning {
  code: 'required_fields_empty' | 'recommended_fields_empty';
  message: string;
  fields: EmptyFieldReport[];
}

export interface RequiredFieldsRefusal {
  code: 'required_fields_empty';
  message: string;
  details: { fields: EmptyFieldReport[] };
}

/** A field inside a group or a list row is named by its path, such as `staff.name`. */
interface EmptyField { path: string; label: string; field: FieldDefinition }

const isEmpty = (value: unknown): boolean => value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length);
const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** A value only the listed owner, an app or an import may set is not for an editor to fill in. */
const editorial = (field: FieldDefinition): boolean => writableBy(field).some(actor => actor === 'portal' || actor === 'agent');

function collect(definitions: FieldDefinition[], values: Record<string, unknown>, level: Level, parent?: EmptyField): EmptyField[] {
  return definitions.filter(editorial).flatMap(field => {
    const value = Object.hasOwn(values, field.name) ? values[field.name] : field.default;
    const entry = { path: parent ? `${parent.path}.${field.name}` : field.name, label: parent ? `${parent.label}: ${field.label}` : field.label, field };
    if (isEmpty(value)) return (level === 'required' ? field.required : field.recommended && !field.required) ? [entry] : [];
    if (!field.fields?.length) return [];
    const rows = field.type === 'object' ? [value] : ['array', 'list'].includes(field.type) && Array.isArray(value) ? value : [];
    return rows.filter(isObject).flatMap(row => collect(field.fields!, row, level, entry));
  });
}

/** The empty fields, one entry per field also when several list rows leave it empty. */
function emptyFields(type: Pick<ContentType, 'fields'>, page: PageFields, level: Level): EmptyField[] {
  return [...new Map(collect(type.fields, page.fields ?? {}, level).map(entry => [entry.path, entry])).values()];
}

function choices(field: FieldDefinition): string {
  const values = field.options ?? [];
  if (!values.length) return '';
  const shown = values.slice(0, MAX_CHOICES).map((value, index) => field.option_labels?.[index] && field.option_labels[index] !== value ? `${value} (${field.option_labels[index]})` : value);
  return `: ${shown.join(', ')}${values.length > MAX_CHOICES ? ` and ${values.length - MAX_CHOICES} more` : ''}`;
}

const named = (entries: EmptyField[]): string => entries.map(({ path, label, field }) => `"${label}" (fields.${path})${choices(field)}`).join('; ');
const report = (entries: EmptyField[]): EmptyFieldReport[] => entries.map(({ path, label, field }) => ({
  name: path, label, type: field.type, ...(field.options?.length ? { options: field.options.slice(0, MAX_CHOICES) } : {}),
}));

/** Visitors can reach the page, or will at its scheduled time. */
const reachable = (page: PageState): boolean => isLivePageStatus(page.status) || !!page.publish_at;

/**
 * Why a page may not be stored as `next`, or null. `before` is the saved page:
 * one that was already live without the value is not refused for it again.
 */
export function requiredFieldsRefusal(
  type: ContentType, next: PageState, before: PageState | null,
  options: { actor?: WriteActor; /** The values are in the draft; the write does not save it. */ unsaved?: PageFields } = {},
): RequiredFieldsRefusal | null {
  if (!reachable(next)) return null;
  const counts = (page: PageFields) => {
    const count = new Map<string, number>();
    for (const { path } of collect(type.fields, page.fields ?? {}, 'required')) count.set(path, (count.get(path) ?? 0) + 1);
    return count;
  };
  const now = counts(next);
  const earlier = before && reachable(before) ? counts(before) : new Map<string, number>();
  const missing = emptyFields(type, next, 'required').filter(({ path }) => now.get(path)! > (earlier.get(path) ?? 0));
  if (!missing.length) return null;
  const one = missing.length === 1;
  const inDraft = !!options.unsaved && !emptyFields(type, options.unsaved, 'required').some(({ path }) => missing.some(entry => entry.path === path));
  const message = options.actor === 'portal'
    ? `${missing.map(({ label }) => label).join(', ')} ${one ? 'is' : 'are'} required on a published page. Fill ${one ? 'it' : 'them'} in under Details.`
    : `${type.label_singular} requires ${named(missing)} on a published or scheduled page. Nothing was changed. ${inDraft
      ? `The unsaved draft has ${one ? 'the value' : 'the values'}: send save: true in the same write, or save the draft first.`
      : `Set ${one ? 'it' : 'them'} in the same write with save: true. Ask the person when the content does not make the value clear; do not guess.`}`;
  return { code: 'required_fields_empty', message, details: { fields: report(missing) } };
}

/** For the caller of the API: which fields to set, with their choices. */
export function emptyFieldsWarnings(type: ContentType, page: PageFields): EmptyFieldsWarning[] {
  const required = emptyFields(type, page, 'required');
  const recommended = emptyFields(type, page, 'recommended');
  const ask = 'Ask the person when the content does not make the value clear; do not guess.';
  return [
    ...(required.length ? [{ code: 'required_fields_empty' as const, fields: report(required),
      message: `${type.label_singular} requires ${named(required)}. The page cannot be published without ${required.length === 1 ? 'it' : 'them'}. ${ask}` }] : []),
    ...(recommended.length ? [{ code: 'recommended_fields_empty' as const, fields: report(recommended),
      message: `${type.label_singular} should have ${named(recommended)}. The page can be published without ${recommended.length === 1 ? 'it' : 'them'}. ${ask}` }] : []),
  ];
}

export async function pageEmptyFieldsWarnings(ctx: { orgId: string; siteId: string; versionId: string }, page: Page | null | undefined): Promise<EmptyFieldsWarning[]> {
  const type = page ? await pageContentType(ctx, page) : null;
  return type ? emptyFieldsWarnings(type, page!) : [];
}

/** For a person in the editor. */
export function emptyFieldNotices(type: ContentType, page: PageFields): string[] {
  return [
    ...emptyFields(type, page, 'required').map(({ label }) => `${label} is empty. It is required before the page can be published. Fill it in under Details.`),
    ...emptyFields(type, page, 'recommended').map(({ label }) => `${label} is empty. Fill it in under Details if it applies.`),
  ];
}
