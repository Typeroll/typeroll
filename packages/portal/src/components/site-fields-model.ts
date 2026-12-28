// Pure helpers behind the portal's site fields page: editing the settings
// pages' definitions, mapping validator error paths to the controls they
// belong to, the opening-hours row model, and the request bodies. The
// component in SiteFieldsEditor.tsx only wires these to React state.

import {
  MAX_SITE_FIELDS, MAX_SITE_FIELD_GROUPS, SITE_FIELD_TYPES, WEEKDAYS, openingHoursField,
  type FieldDefinition, type FieldType, type OpeningHours, type SiteFieldError, type SiteFieldGroup, type Weekday,
} from '@typeroll/shared';
import { suggestFieldName } from '../lib/block-type-builder';
import { englishContent, type ContentKey, type ContentT } from './content-i18n';

/** Index path to a field: its index in the group, then in each nested `fields`. */
export type FieldPath = number[];

export const FIELD_NAME_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;
export const GROUP_ID_PATTERN = /^[a-z][a-z0-9_-]{0,63}$/;
/** Lists and groups nest at most three levels (the shared validator's limit). */
export const MAX_SITE_FIELD_DEPTH = 3;

const TYPE_KEYS: Record<string, ContentKey> = {
  text: 'content.site_fields.type.text', textarea: 'content.site_fields.type.textarea', richtext: 'content.site_fields.type.richtext',
  boolean: 'content.site_fields.type.boolean', number: 'content.site_fields.type.number', select: 'content.site_fields.type.select',
  multiselect: 'content.site_fields.type.multiselect', date: 'content.site_fields.type.date', datetime: 'content.site_fields.type.datetime',
  image: 'content.site_fields.type.image', url: 'content.site_fields.type.url', email: 'content.site_fields.type.email',
  page_ref: 'content.site_fields.type.page_ref', array: 'content.site_fields.type.array', object: 'content.site_fields.type.object',
};

const WEEKDAY_KEYS: Record<Weekday, ContentKey> = {
  monday: 'content.site_fields.weekday.monday', tuesday: 'content.site_fields.weekday.tuesday', wednesday: 'content.site_fields.weekday.wednesday',
  thursday: 'content.site_fields.weekday.thursday', friday: 'content.site_fields.weekday.friday', saturday: 'content.site_fields.weekday.saturday',
  sunday: 'content.site_fields.weekday.sunday',
};

/** What a field type is called in the person's language; an unknown type by its id. */
export const siteFieldTypeLabel = (type: string, t: ContentT = englishContent): string => (TYPE_KEYS[type] ? t(TYPE_KEYS[type]) : type);
export const weekdayLabel = (day: Weekday, t: ContentT = englishContent): string => t(WEEKDAY_KEYS[day]);

/** The English names; a screen in another language asks siteFieldTypeLabel() and weekdayLabel(). */
export const SITE_FIELD_TYPE_LABELS: Record<string, string> = Object.fromEntries(Object.keys(TYPE_KEYS).map((type) => [type, siteFieldTypeLabel(type)]));
export const WEEKDAY_LABELS = Object.fromEntries(Object.keys(WEEKDAY_KEYS).map((day) => [day, weekdayLabel(day as Weekday)])) as Record<Weekday, string>;

export const isOpeningHours = (field: FieldDefinition) => field.presentation === 'opening_hours' && field.type === 'object';

// ─── Names and ids ──────────────────────────────────────────────────────

/** Every top-level field name of the site: names are unique across settings pages. */
export function siteFieldNames(groups: SiteFieldGroup[]): string[] {
  return groups.flatMap((group) => group.fields.map((field) => field.name));
}

/** A settings page id from its title, unique among `taken`. */
export function suggestGroupId(label: string, taken: Iterable<string>): string {
  const used = new Set(taken);
  let base = label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
  if (!base || !/^[a-z]/.test(base)) base = `settings${base ? `-${base}` : ''}`;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  return id;
}

/** Why a field name cannot be used, or null. `taken` are the other names it must not repeat. */
export function fieldNameProblem(name: string, taken: Iterable<string>, t: ContentT = englishContent): string | null {
  if (!name) return t('content.site_fields.problem.name_missing');
  if (!FIELD_NAME_PATTERN.test(name)) return t('content.site_fields.problem.name_pattern');
  if (new Set(taken).has(name)) return t('content.site_fields.problem.name_taken', { name });
  return null;
}

export function groupIdProblem(id: string, taken: Iterable<string>, t: ContentT = englishContent): string | null {
  if (!GROUP_ID_PATTERN.test(id)) return t('content.site_fields.problem.id_pattern');
  if (new Set(taken).has(id)) return t('content.site_fields.problem.id_taken');
  return null;
}

// ─── Settings pages ─────────────────────────────────────────────────────

export function canAddGroup(groups: SiteFieldGroup[]): boolean {
  return groups.length < MAX_SITE_FIELD_GROUPS;
}

export function addGroup(groups: SiteFieldGroup[], label = 'Settings'): SiteFieldGroup[] {
  if (!canAddGroup(groups)) return groups;
  return [...groups, { id: suggestGroupId(label, groups.map((group) => group.id)), label, access: 'editor', fields: [] }];
}

export function updateGroup(groups: SiteFieldGroup[], index: number, patch: Partial<Omit<SiteFieldGroup, 'fields'>>): SiteFieldGroup[] {
  return groups.map((group, i) => {
    if (i !== index) return group;
    const next = { ...group, ...patch };
    if (patch.description !== undefined && !patch.description.trim()) delete next.description;
    return next;
  });
}

export function removeGroup(groups: SiteFieldGroup[], index: number): SiteFieldGroup[] {
  return groups.filter((_, i) => i !== index);
}

export function moveInList<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const next = list.slice();
  const [item] = next.splice(from, 1);
  next.splice(to, 0, item!);
  return next;
}

// ─── Fields inside a settings page ──────────────────────────────────────

/** The field at `path`, or undefined. */
export function fieldAt(fields: FieldDefinition[], path: FieldPath): FieldDefinition | undefined {
  let list = fields;
  let found: FieldDefinition | undefined;
  for (const index of path) {
    found = list[index];
    if (!found) return undefined;
    list = found.fields ?? [];
  }
  return found;
}

/** The sibling list holding `path`'s field (the list at `parent`). */
export function siblingsAt(fields: FieldDefinition[], parent: FieldPath): FieldDefinition[] {
  return parent.length ? fieldAt(fields, parent)?.fields ?? [] : fields;
}

/** Replace the list at `parent` (the top level when empty). */
function withList(fields: FieldDefinition[], parent: FieldPath, change: (list: FieldDefinition[]) => FieldDefinition[]): FieldDefinition[] {
  if (!parent.length) return change(fields);
  const [head, ...rest] = parent;
  return fields.map((field, i) => (i === head ? { ...field, fields: withList(field.fields ?? [], rest, change) } : field));
}

/** Merge `patch` into the field at `path`; `undefined` and empty optional strings remove a property. */
export function updateFieldAt(fields: FieldDefinition[], path: FieldPath, patch: Partial<FieldDefinition>): FieldDefinition[] {
  const parent = path.slice(0, -1);
  const index = path[path.length - 1]!;
  return withList(fields, parent, (list) => list.map((field, i) => {
    if (i !== index) return field;
    const next = { ...field, ...patch } as Record<string, unknown>;
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || (value === '' && key !== 'name' && key !== 'label')) delete next[key];
    }
    return next as unknown as FieldDefinition;
  }));
}

export function removeFieldAt(fields: FieldDefinition[], path: FieldPath): FieldDefinition[] {
  const index = path[path.length - 1]!;
  return withList(fields, path.slice(0, -1), (list) => list.filter((_, i) => i !== index));
}

export function moveFieldAt(fields: FieldDefinition[], path: FieldPath, delta: -1 | 1): FieldDefinition[] {
  const index = path[path.length - 1]!;
  return withList(fields, path.slice(0, -1), (list) => moveInList(list, index, index + delta));
}

export function canMoveField(fields: FieldDefinition[], path: FieldPath, delta: -1 | 1): boolean {
  const index = path[path.length - 1]! + delta;
  return index >= 0 && index < siblingsAt(fields, path.slice(0, -1)).length;
}

/**
 * Open-state keys after the list at `parent` of group `groupIndex` changed:
 * `map` gives each old index its new one, or null when the field is gone.
 * Keys of nested fields follow their parent.
 */
export function reindexKeys(keys: Set<string>, groupIndex: number, parent: FieldPath, map: (index: number) => number | null): Set<string> {
  const next = new Set<string>();
  for (const key of keys) {
    const [group, rest] = key.split(':');
    const path = rest ? rest.split('.').map(Number) : [];
    const inList = Number(group) === groupIndex && path.length > parent.length && parent.every((index, i) => path[i] === index);
    if (!inList) { next.add(key); continue; }
    const moved = map(path[parent.length]!);
    if (moved === null) continue;
    path[parent.length] = moved;
    next.add(definitionKey(groupIndex, path));
  }
  return next;
}

/** Choice options as editable lines: `value` or `value | Label`. */
export function optionsToText(field: Pick<FieldDefinition, 'options' | 'option_labels'>): string {
  return (field.options ?? []).map((option, index) => {
    const label = field.option_labels?.[index];
    return label && label !== option ? `${option} | ${label}` : option;
  }).join('\n');
}

export function optionsFromText(text: string): { options: string[]; labels: string[] | undefined } {
  const rows = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
    const at = line.indexOf('|');
    const value = (at >= 0 ? line.slice(0, at) : line).trim();
    const label = at >= 0 ? line.slice(at + 1).trim() : '';
    return { value, label: label || value };
  }).filter((row) => row.value);
  const options = rows.map((row) => row.value);
  return { options, labels: rows.some((row) => row.label !== row.value) ? rows.map((row) => row.label) : undefined };
}

/** Count of fields in every settings page, nested ones included. */
export function countSiteFields(groups: SiteFieldGroup[]): number {
  return siteFieldNames(groups).length;
}

export function canAddField(groups: SiteFieldGroup[], parent: FieldPath): boolean {
  return parent.length > 0 || countSiteFields(groups) < MAX_SITE_FIELDS;
}

/**
 * Add a new text field to the list at `parent` of group `groupIndex`. Its
 * name is unique site-wide at the top level and within its list when nested.
 * Returns the new groups and the new field's path.
 */
export function addFieldTo(groups: SiteFieldGroup[], groupIndex: number, parent: FieldPath, field?: Partial<FieldDefinition>): { groups: SiteFieldGroup[]; path: FieldPath } {
  const group = groups[groupIndex]!;
  const list = siblingsAt(group.fields, parent);
  const taken = parent.length ? list.map((other) => other.name) : siteFieldNames(groups);
  const label = field?.label ?? 'New field';
  const name = field?.name && !taken.includes(field.name) ? field.name : suggestFieldName(field?.name ?? label, taken);
  const created = { type: 'text' as FieldType, ...field, label, name } as FieldDefinition;
  const fields = withList(group.fields, parent, (current) => [...current, created]);
  return { groups: groups.map((g, i) => (i === groupIndex ? { ...g, fields } : g)), path: [...parent, list.length] };
}

/** Insert a ready opening-hours field (week plus exceptions) at the end of the group. */
export function addOpeningHours(groups: SiteFieldGroup[], groupIndex: number, t: ContentT = englishContent): { groups: SiteFieldGroup[]; path: FieldPath } {
  const taken = siteFieldNames(groups);
  const name = suggestFieldName('opening_hours', taken);
  const label = t('content.site_fields.opening_hours');
  const field = openingHoursField(name, taken.includes('opening_hours') ? `${label} ${name.replace(/^opening_hours_/, '')}` : label);
  const group = groups[groupIndex]!;
  return {
    groups: groups.map((g, i) => (i === groupIndex ? { ...g, fields: [...g.fields, field] } : g)),
    path: [group.fields.length],
  };
}

/** The patch that changes a field's type, dropping settings the new type has no use for. */
export function typeChange(field: FieldDefinition, type: FieldType, t: ContentT = englishContent): Partial<FieldDefinition> {
  const patch: Partial<FieldDefinition> = { type, default: undefined, presentation: undefined };
  const choice = type === 'select' || type === 'multiselect';
  if (choice && !field.options?.length) patch.options = ['option_1', 'option_2'];
  if (!choice) { patch.options = undefined; patch.option_labels = undefined; }
  if (type === 'array' || type === 'object') { if (!field.fields?.length) patch.fields = [{ name: 'title', type: 'text', label: t('content.common.title') }]; }
  else patch.fields = undefined;
  if (type !== 'array') { patch.item_label = undefined; patch.min_items = undefined; patch.max_items = undefined; }
  if (type !== 'number') { patch.min = undefined; patch.max = undefined; }
  if (!['text', 'textarea', 'url', 'email', 'number'].includes(type)) patch.placeholder = undefined;
  return patch;
}

/** Types a field at `depth` (1 = top level) may take. */
export function typesAtDepth(depth: number): FieldType[] {
  return SITE_FIELD_TYPES.filter((type) => depth < MAX_SITE_FIELD_DEPTH || (type !== 'array' && type !== 'object'));
}

/**
 * Top-level fields that exist in `before` but not in `after` (removed or
 * renamed) and hold a value: saving the definitions deletes those values.
 */
export function valuesLostBySave(before: SiteFieldGroup[], after: SiteFieldGroup[], values: Record<string, unknown>): Array<{ name: string; label: string }> {
  const kept = new Set(siteFieldNames(after));
  return before.flatMap((group) => group.fields)
    .filter((field) => !kept.has(field.name) && hasValue(values[field.name]))
    .map((field) => ({ name: field.name, label: field.label }));
}

export function hasValue(value: unknown): boolean {
  if (value === undefined || value === null || value === '') return false;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.values(value as Record<string, unknown>).some(hasValue);
  return true;
}

// ─── Error paths ────────────────────────────────────────────────────────

/** `groups[0].fields[1].fields[2].name` → segments `['groups', 0, 'fields', 1, 'fields', 2, 'name']`. */
export function parseErrorPath(path: string): Array<string | number> {
  const out: Array<string | number> = [];
  for (const match of path.matchAll(/([^.[\]]+)|\[(\d+)\]/g)) out.push(match[2] !== undefined ? Number(match[2]) : match[1]!);
  return out;
}

export interface DefinitionProblem { property: string; message: string }
export interface DefinitionErrors {
  /** Messages about the whole set of settings pages (limits). */
  general: string[];
  /** Key `group` or `group:path` (`0`, `0:1`, `0:1.2`) → problems. */
  byKey: Map<string, DefinitionProblem[]>;
}

export const definitionKey = (groupIndex: number, path: FieldPath = []) => (path.length ? `${groupIndex}:${path.join('.')}` : String(groupIndex));

/** Sort the PUT validator's errors onto the settings page or field they name. */
export function mapDefinitionErrors(errors: SiteFieldError[]): DefinitionErrors {
  const general: string[] = [];
  const byKey = new Map<string, DefinitionProblem[]>();
  for (const error of errors) {
    const segments = parseErrorPath(error.path);
    if (segments[0] !== 'groups' || typeof segments[1] !== 'number') { general.push(error.message); continue; }
    const groupIndex = segments[1];
    const path: FieldPath = [];
    let i = 2;
    while (segments[i] === 'fields' && typeof segments[i + 1] === 'number') { path.push(segments[i + 1] as number); i += 2; }
    const property = segments.slice(i).map(String).join('.');
    const key = definitionKey(groupIndex, path);
    byKey.set(key, [...(byKey.get(key) ?? []), { property, message: error.message }]);
  }
  return { general, byKey };
}

/** Does any problem sit in group `groupIndex` or one of its fields? */
export function groupHasDefinitionErrors(errors: DefinitionErrors, groupIndex: number): boolean {
  const prefix = `${groupIndex}:`;
  return [...errors.byKey.keys()].some((key) => key === String(groupIndex) || key.startsWith(prefix));
}

export interface ValueProblem {
  /** The path below the top-level field, e.g. `days[0].opens`; empty for the field itself. */
  path: string;
  message: string;
}

/** Sort the PATCH validator's errors by the top-level field they belong to (`''` when none). */
export function mapValueErrors(errors: SiteFieldError[]): Map<string, ValueProblem[]> {
  const out = new Map<string, ValueProblem[]>();
  for (const error of errors) {
    const match = /^([a-z][a-z0-9_]*)(.*)$/.exec(error.path);
    const name = match && error.path !== 'values' ? match[1]! : '';
    const rest = match ? match[2]!.replace(/^\./, '') : '';
    out.set(name, [...(out.get(name) ?? []), { path: name ? rest : error.path, message: error.message }]);
  }
  return out;
}

/** The problems below `prefix` (e.g. `days[2]`), with paths relative to it. */
export function problemsUnder(problems: ValueProblem[], prefix: string): ValueProblem[] {
  return problems.flatMap((problem) => {
    if (problem.path === prefix) return [{ path: '', message: problem.message }];
    if (problem.path.startsWith(`${prefix}.`)) return [{ path: problem.path.slice(prefix.length + 1), message: problem.message }];
    if (problem.path.startsWith(`${prefix}[`)) return [{ path: problem.path.slice(prefix.length), message: problem.message }];
    return [];
  });
}

/** A readable location for a nested problem: `Week › item 1 › Opens`. */
export function describeProblemPath(field: FieldDefinition, path: string, t: ContentT = englishContent): string {
  const parts: string[] = [];
  let current: FieldDefinition | undefined = field;
  for (const segment of parseErrorPath(path)) {
    if (typeof segment === 'number') { parts.push(t('content.site_fields.problem.item', { number: segment + 1 })); continue; }
    current = current?.fields?.find((child) => child.name === segment);
    parts.push(current?.label ?? segment);
  }
  return parts.join(' › ');
}

// ─── Values ─────────────────────────────────────────────────────────────

/** The values of a settings page's fields, from all of the site's values. */
export function groupValues(group: SiteFieldGroup, values: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of group.fields) if (values[field.name] !== undefined) out[field.name] = values[field.name];
  return out;
}

const emptyToNull = (value: unknown) => (value === undefined || value === '' || (Array.isArray(value) && value.length === 0) ? null : value);

/**
 * The body of a PATCH that saves one settings page: each of its fields, an
 * emptied one as `null` so the stored value is cleared.
 */
export function valuesPatchBody(group: SiteFieldGroup, draft: Record<string, unknown>, expectedUpdatedAt: string | undefined): { values: Record<string, unknown>; expected_updated_at?: string } {
  const values: Record<string, unknown> = {};
  for (const field of group.fields) values[field.name] = emptyToNull(draft[field.name]);
  return { values, ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}) };
}

export function definitionsPutBody(groups: SiteFieldGroup[], expectedUpdatedAt: string | undefined): { groups: SiteFieldGroup[]; expected_updated_at?: string } {
  return {
    groups: groups.map(({ description, ...group }) => ({ ...group, label: group.label.trim(), ...(description?.trim() ? { description: description.trim() } : {}) })),
    ...(expectedUpdatedAt ? { expected_updated_at: expectedUpdatedAt } : {}),
  };
}

/** Whether the person may change this settings page's values. */
export function canEditGroup(group: SiteFieldGroup, permission: 'read' | 'write' | 'admin'): boolean {
  if (permission === 'read') return false;
  return group.access !== 'admin' || permission === 'admin';
}

/** A short text of a stored value for read-only display. */
export function describeValue(field: FieldDefinition, value: unknown, t: ContentT = englishContent): string {
  if (!hasValue(value)) return '—';
  switch (field.type) {
    case 'boolean': return value ? t('content.common.yes') : t('content.common.no');
    case 'select': {
      const index = field.options?.indexOf(String(value)) ?? -1;
      return index >= 0 ? field.option_labels?.[index] ?? String(value) : String(value);
    }
    case 'multiselect': return Array.isArray(value) ? value.map((item) => describeValue({ ...field, type: 'select' }, item, t)).join(', ') : String(value);
    case 'richtext': return String(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
    case 'array': return t('content.site_fields.value.items', { count: Array.isArray(value) ? value.length : 0 });
    case 'object': return (field.fields ?? []).filter((child) => hasValue((value as Record<string, unknown>)[child.name]))
      .map((child) => `${child.label}: ${describeValue(child, (value as Record<string, unknown>)[child.name], t)}`).join('; ') || '—';
    default: return String(value);
  }
}

/** How a template uses a site field. */
export function fieldUsage(field: FieldDefinition, t: ContentT = englishContent): { placeholder: string; condition?: string; hint: string } {
  const placeholder = `{{site.fields.${field.name}}}`;
  if (isOpeningHours(field)) {
    return { placeholder, hint: t('content.site_fields.usage.hours', { label: field.label }) };
  }
  if (field.type === 'boolean') {
    return { placeholder, condition: `site.fields.${field.name}`, hint: t('content.site_fields.usage.boolean') };
  }
  if (field.type === 'array' || field.type === 'object') {
    return { placeholder, hint: t('content.site_fields.usage.nested', { path: `{{site.fields.${field.name}.<name>}}` }) };
  }
  return { placeholder, hint: t('content.site_fields.usage.text') };
}

// ─── Opening hours ──────────────────────────────────────────────────────

/** A closed period inside the day, such as lunch, and a comment shown to visitors. */
interface RowExtras { break_starts: string; break_ends: string; note: string }
export interface DayRow extends RowExtras { day: Weekday; closed: boolean; opens: string; closes: string }
export interface ExceptionRow extends RowExtras { date: string; closed: boolean; opens: string; closes: string }

const hoursOf = (value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {}) as OpeningHours;
const extrasOf = (entry: { break_starts?: string; break_ends?: string; note?: string } | undefined): RowExtras => ({
  break_starts: entry?.break_starts ?? '', break_ends: entry?.break_ends ?? '', note: entry?.note ?? '',
});

/** Seven rows, Monday first, whatever the stored value holds. */
export function openingHoursRows(value: unknown): DayRow[] {
  const hours = hoursOf(value);
  return WEEKDAYS.map((day) => {
    const stored = hours.days?.find((entry) => entry?.day === day);
    return { day, closed: stored?.closed === true, opens: stored?.opens ?? '', closes: stored?.closes ?? '', ...extrasOf(stored) };
  });
}

export function exceptionRows(value: unknown): ExceptionRow[] {
  return (hoursOf(value).exceptions ?? []).map((entry) => ({
    date: entry?.date ?? '', closed: entry?.closed === true, opens: entry?.opens ?? '', closes: entry?.closes ?? '', ...extrasOf(entry),
  }));
}

/** The comment shown under the whole opening hours. */
export const hoursNote = (value: unknown): string => hoursOf(value).note ?? '';

/**
 * The stored value for rows: closed days keep no times or break, empty
 * strings are left out, the comments are kept trimmed.
 */
export function openingHoursValue(days: DayRow[], exceptions: ExceptionRow[], note = ''): OpeningHours {
  const trimmed = (key: string, text: string) => (text.trim() ? { [key]: text.trim() } : {});
  const times = (row: DayRow | ExceptionRow) => (row.closed ? {} : {
    ...trimmed('opens', row.opens), ...trimmed('closes', row.closes),
    ...trimmed('break_starts', row.break_starts), ...trimmed('break_ends', row.break_ends),
  });
  return {
    days: days.map((row) => ({ day: row.day, closed: row.closed, ...times(row), ...trimmed('note', row.note) })),
    exceptions: exceptions.map((row) => ({ date: row.date, closed: row.closed, ...times(row), ...trimmed('note', row.note) })),
    ...trimmed('note', note),
  };
}

/** Rows written back with the value's own comment under the hours. */
const rebuild = (value: unknown, days: DayRow[], exceptions: ExceptionRow[]): OpeningHours => openingHoursValue(days, exceptions, hoursNote(value));

export function setHoursNote(value: unknown, note: string): OpeningHours {
  return openingHoursValue(openingHoursRows(value), exceptionRows(value), note);
}

/** Remove a row's break (the "Add break" control collapses again). */
export const withoutBreak = { break_starts: '', break_ends: '' } as const;

/** Whether a row shows its break inputs: it has a break or one was asked for. */
export const hasBreak = (row: { break_starts: string; break_ends: string }): boolean => !!(row.break_starts || row.break_ends);

export function setDay(value: unknown, day: Weekday, patch: Partial<Omit<DayRow, 'day'>>): OpeningHours {
  return rebuild(value, openingHoursRows(value).map((row) => (row.day === day ? { ...row, ...patch } : row)), exceptionRows(value));
}

/** Give `targets` the hours of `from`, with its break and comment (e.g. Monday to every weekday). */
export function copyDay(value: unknown, from: Weekday, targets: readonly Weekday[]): OpeningHours {
  const rows = openingHoursRows(value);
  const source = rows.find((row) => row.day === from)!;
  return rebuild(value, rows.map((row) => (targets.includes(row.day) ? { ...source, day: row.day } : row)), exceptionRows(value));
}

export const MAX_EXCEPTIONS = 60;

export function addException(value: unknown, date = ''): OpeningHours {
  const exceptions = exceptionRows(value);
  if (exceptions.length >= MAX_EXCEPTIONS) return rebuild(value, openingHoursRows(value), exceptions);
  return rebuild(value, openingHoursRows(value), [...exceptions, { date, closed: true, opens: '', closes: '', break_starts: '', break_ends: '', note: '' }]);
}

/** A calendar date `n` days later (YYYY-MM-DD, time-zone free). */
export function addCalendarDays(date: string, n: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y!, m! - 1, d! + n)).toISOString().slice(0, 10);
}

/** The first date from `from` on that has no exception yet. */
export function nextFreeExceptionDate(value: unknown, from: string): string {
  const taken = new Set(exceptionRows(value).map((row) => row.date));
  let date = from;
  for (let i = 0; i < 400 && taken.has(date); i++) date = addCalendarDays(date, 1);
  return date;
}

/** A closed day on the first free date after `today`: exceptions are entered in advance. */
export function addUpcomingException(value: unknown, today: string): OpeningHours {
  return addException(value, nextFreeExceptionDate(value, addCalendarDays(today, 1)));
}

/** The exceptions' indexes in date order; rows without a date last, as added. */
export function exceptionOrder(value: unknown): number[] {
  const rows = exceptionRows(value);
  return rows.map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.date && b.row.date ? a.row.date.localeCompare(b.row.date) : a.row.date ? -1 : b.row.date ? 1 : 0) || a.index - b.index)
    .map(({ index }) => index);
}

/** Dates that two or more exceptions use. */
export function duplicateExceptionDates(value: unknown): Set<string> {
  const seen = new Set<string>(), twice = new Set<string>();
  for (const { date } of exceptionRows(value)) if (date) (seen.has(date) ? twice : seen).add(date);
  return twice;
}

export const isPastDate = (date: string, today: string): boolean => !!date && date < today;

export function removePastExceptions(value: unknown, today: string): OpeningHours {
  return rebuild(value, openingHoursRows(value), exceptionRows(value).filter((row) => !isPastDate(row.date, today)));
}

export function updateException(value: unknown, index: number, patch: Partial<ExceptionRow>): OpeningHours {
  return rebuild(value, openingHoursRows(value), exceptionRows(value).map((row, i) => (i === index ? { ...row, ...patch } : row)));
}

export function removeException(value: unknown, index: number): OpeningHours {
  return rebuild(value, openingHoursRows(value), exceptionRows(value).filter((_, i) => i !== index));
}

const TIME = /^([01]?\d|2[0-3]):([0-5]\d)$/;

/** A problem with a row's times the editor can point out before saving. */
export function timeProblem(row: { closed: boolean; opens: string; closes: string }, t: ContentT = englishContent): string | null {
  if (row.closed) return null;
  const opens = row.opens.trim(), closes = row.closes.trim();
  if (!opens && !closes) return null;
  if (!opens || !closes) return t('content.site_fields.problem.time_both');
  if (!TIME.test(opens) || !TIME.test(closes)) return t('content.site_fields.problem.time_format', { example: '09:00' });
  const minutes = (time: string) => Number(time.split(':')[0]) * 60 + Number(time.split(':')[1]);
  if (minutes(closes) <= minutes(opens)) return t('content.site_fields.problem.time_order');
  return null;
}

const minutesOf = (time: string) => Number(time.split(':')[0]) * 60 + Number(time.split(':')[1]);

/** A problem with a row's break: both times, in order and inside the opening hours. */
export function breakProblem(row: { closed: boolean; opens: string; closes: string; break_starts: string; break_ends: string }, t: ContentT = englishContent): string | null {
  if (row.closed) return null;
  const starts = row.break_starts.trim(), ends = row.break_ends.trim();
  if (!starts && !ends) return null;
  if (!starts || !ends) return t('content.site_fields.problem.break_both');
  if (!TIME.test(starts) || !TIME.test(ends)) return t('content.site_fields.problem.time_format', { example: '12:00' });
  if (minutesOf(ends) <= minutesOf(starts)) return t('content.site_fields.problem.break_order');
  const opens = row.opens.trim(), closes = row.closes.trim();
  if (TIME.test(opens) && TIME.test(closes) && (minutesOf(starts) <= minutesOf(opens) || minutesOf(ends) >= minutesOf(closes))) {
    return t('content.site_fields.problem.break_inside', { opens, closes });
  }
  return null;
}

