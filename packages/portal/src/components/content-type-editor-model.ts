// Suggestions and labels for the content type form. The person names the
// type and its fields; the technical IDs and the URL pattern follow until
// they are edited by hand.

import { PAGE_BUILTIN_FIELDS, slugify } from '@typeroll/shared';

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

export function contentTypeIdError(id: string): string | null {
  if (!id) return 'Enter an ID.';
  if (!CONTENT_TYPE_ID_PATTERN.test(id)) return 'Use lowercase letters, digits, hyphens and underscores, starting with a letter (no spaces or å, ä, ö).';
  return null;
}

export function fieldIdError(id: string): string | null {
  if (!id) return 'Enter a field ID.';
  if (!FIELD_ID_PATTERN.test(id)) return 'Use lowercase letters, digits and underscores, starting with a letter.';
  if (PAGE_BUILTIN_FIELDS.has(id)) return `“${id}” is already a built-in Page field. Choose another ID.`;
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
