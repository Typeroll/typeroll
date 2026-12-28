// Suggestions and labels for the content type form. The person names the
// type and its fields; the technical IDs and the URL pattern follow until
// they are edited by hand.

import { PAGE_BUILTIN_FIELDS, slugify } from '@typeroll/shared';
import { englishContent, type ContentKey, type ContentT } from './content-i18n';

/** The content type ID rule the server enforces (lib/content-type-service.ts). */
export const CONTENT_TYPE_ID_PATTERN = /^[a-z][a-z0-9_-]{0,62}$/;
/** The same rule for the input's `pattern` attribute, valid with the `v` flag browsers use. */
export const CONTENT_TYPE_ID_INPUT_PATTERN = '[a-z][a-z0-9_\\-]{0,62}';
export const FIELD_ID_PATTERN = /^[a-z][a-z0-9_]*$/;
export const FIELD_ID_INPUT_PATTERN = '[a-z][a-z0-9_]*';

/** A content type ID from its name: "Nyhet ÅÄ" → "nyhet-aa". */
export function contentTypeIdFrom(name: string): string {
  const slug = slugify(name).slice(0, 63).replace(/-+$/, '');
  if (!slug) return '';
  return /^[a-z]/.test(slug) ? slug : `type-${slug}`.slice(0, 63);
}

/** A field ID from its label: "Cover image" → "cover_image". Built-in Page names get a suffix. */
export function fieldIdFrom(label: string): string {
  const id = slugify(label).replace(/-/g, '_');
  if (!id) return '';
  const named = /^[a-z]/.test(id) ? id : `field_${id}`;
  return PAGE_BUILTIN_FIELDS.has(named) ? `${named}_field` : named;
}

/** The URL pattern a new type suggests: "Nyheter" → "/nyheter/{slug}". */
export function suggestedRoute(pluralName: string): string {
  const base = slugify(pluralName);
  return base ? `/${base}/{slug}` : '/{slug}';
}

export function contentTypeIdError(id: string, t: ContentT = englishContent): string | null {
  if (!id) return t('content.content_types.id_error.empty');
  if (!CONTENT_TYPE_ID_PATTERN.test(id)) return t('content.content_types.id_error.pattern');
  return null;
}

export function fieldIdError(id: string, t: ContentT = englishContent): string | null {
  if (!id) return t('content.content_types.field_id_error.empty');
  if (!FIELD_ID_PATTERN.test(id)) return t('content.content_types.field_id_error.pattern');
  if (PAGE_BUILTIN_FIELDS.has(id)) return t('content.content_types.field_id_error.builtin', { id });
  return null;
}

/** Field types the form offers, with names people recognise. */
export const FIELD_TYPE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: 'text', label: 'Short text' },
  { value: 'textarea', label: 'Long text' },
  { value: 'richtext', label: 'Formatted text' },
  { value: 'image', label: 'Image' },
  { value: 'file', label: 'File' },
  { value: 'url', label: 'Link (URL)' },
  { value: 'email', label: 'Email address' },
  { value: 'number', label: 'Number' },
  { value: 'boolean', label: 'Yes / no' },
  { value: 'date', label: 'Date' },
  { value: 'datetime', label: 'Date and time' },
  { value: 'select', label: 'One choice from a list' },
  { value: 'multiselect', label: 'Several choices from a list' },
  { value: 'list_simple', label: 'List of short texts' },
  { value: 'page_ref', label: 'Link to a page' },
  { value: 'page_ref_list', label: 'Links to several pages' },
  { value: 'array', label: 'Repeating group (sub-fields via API)' },
  { value: 'object', label: 'Group (sub-fields via API)' },
];

const FIELD_TYPE_KEYS: Record<string, ContentKey> = {
  text: 'content.content_types.field_type.text', textarea: 'content.content_types.field_type.textarea', richtext: 'content.content_types.field_type.richtext',
  image: 'content.content_types.field_type.image', file: 'content.content_types.field_type.file', url: 'content.content_types.field_type.url',
  email: 'content.content_types.field_type.email', number: 'content.content_types.field_type.number', boolean: 'content.content_types.field_type.boolean',
  date: 'content.content_types.field_type.date', datetime: 'content.content_types.field_type.datetime', select: 'content.content_types.field_type.select',
  multiselect: 'content.content_types.field_type.multiselect', list_simple: 'content.content_types.field_type.list_simple', page_ref: 'content.content_types.field_type.page_ref',
  page_ref_list: 'content.content_types.field_type.page_ref_list', array: 'content.content_types.field_type.array', object: 'content.content_types.field_type.object',
};
/** A field type's name in the person's language; a type the form does not offer shows as stored. */
export const fieldTypeLabel = (value: string, t: ContentT = englishContent): string => (Object.hasOwn(FIELD_TYPE_KEYS, value) ? t(FIELD_TYPE_KEYS[value]!) : value);

/**
 * Which field a server error is about: `fields[2]: …` names its index,
 * `cover: …` its ID. -1 when the error is about the type itself.
 */
export function fieldIndexOfError(message: string, fieldNames: string[]): number {
  const indexed = /^fields\[(\d+)\]/.exec(message);
  if (indexed) return Number(indexed[1]);
  const named = /^([a-z][a-z0-9_]*)(?::| is )/.exec(message);
  return named ? fieldNames.indexOf(named[1]) : -1;
}
