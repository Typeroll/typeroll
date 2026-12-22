// Record types an app declares in its manifest (`record_types`): the app's
// own namespace of Site records, named by its extension id. Each entry has
// the shape Core's notebook types have (site-records.ts) without the
// namespace, which is always the app's id, and with defaults for the
// details most types leave alone.
//
// Within an app contract the declarations only grow: every release reads the
// records earlier releases wrote, so a type or field a running release reads
// is never removed or renamed (docs/plans/app-contracts-and-live-updates.md,
// section 7). `extensionRecordTypeChanges` names what a new release breaks.

import type { ExtensionManifest } from './extensions.js';
import {
  SITE_RECORD_LIMITS, siteRecordPermits, validateSiteRecordTypeDefinition,
  type SiteRecordAppSource, type SiteRecordFieldSchema, type SiteRecordTypeDefinition,
} from './site-records.js';

/** One record type in an app manifest. */
export type ExtensionRecordTypeDeclaration =
  Omit<SiteRecordTypeDefinition, 'namespace' | 'read_only' | 'app' | 'page_link' | 'permissions' | 'history' | 'max_chars' | 'max_records'>
  & Partial<Pick<SiteRecordTypeDefinition, 'page_link' | 'permissions' | 'history' | 'max_chars' | 'max_records'>>;

/** The keys a declaration may hold. */
export const EXTENSION_RECORD_TYPE_KEYS: readonly string[] = [
  'type', 'label', 'description', 'shape', 'schema', 'headings', 'filterable', 'sensitive', 'title_field',
  'page_link', 'permissions', 'history', 'supersede', 'max_chars', 'max_records', 'shareable', 'publishable',
];

/** What a declaration that leaves them out gets. */
export const EXTENSION_RECORD_TYPE_DEFAULTS = {
  page_link: 'none',
  history: 'editable',
  permissions: { read: 'read', write: 'write' },
  max_chars: 4_000,
  max_records: 10_000,
} as const satisfies Partial<SiteRecordTypeDefinition>;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

/** A declaration as the record type Core stores and checks, in the app's namespace. */
export function extensionRecordTypeDefinition(extensionId: string, declaration: ExtensionRecordTypeDeclaration, app?: SiteRecordAppSource): SiteRecordTypeDefinition {
  const { namespace: _ignored, read_only: _readOnly, app: _app, ...declared } = declaration as ExtensionRecordTypeDeclaration & Partial<Pick<SiteRecordTypeDefinition, 'namespace' | 'read_only' | 'app'>>;
  return {
    ...declared,
    namespace: extensionId,
    page_link: declaration.page_link ?? EXTENSION_RECORD_TYPE_DEFAULTS.page_link,
    history: declaration.history ?? EXTENSION_RECORD_TYPE_DEFAULTS.history,
    permissions: declaration.permissions ?? { ...EXTENSION_RECORD_TYPE_DEFAULTS.permissions },
    max_chars: declaration.max_chars ?? EXTENSION_RECORD_TYPE_DEFAULTS.max_chars,
    max_records: declaration.max_records ?? EXTENSION_RECORD_TYPE_DEFAULTS.max_records,
    ...(app ? { app } : {}),
  };
}

/** Every record type a manifest declares, in its namespace. */
export function extensionRecordTypeDefinitions(manifest: Pick<ExtensionManifest, 'id' | 'record_types'>, app?: SiteRecordAppSource): SiteRecordTypeDefinition[] {
  return (manifest.record_types ?? []).map(declaration => extensionRecordTypeDefinition(manifest.id, declaration, app));
}

/** Problems with a manifest's `record_types`, each with its path. */
export function validateExtensionRecordTypes(extensionId: string, input: unknown): string[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return ['record_types must be an array'];
  const errors: string[] = [];
  if (input.length > SITE_RECORD_LIMITS.max_types_per_namespace) errors.push(`record_types may declare at most ${SITE_RECORD_LIMITS.max_types_per_namespace} types`);
  const seen = new Set<string>();
  input.forEach((entry, index) => {
    const path = `record_types[${index}]`;
    if (!isRecord(entry)) { errors.push(`${path} must be an object`); return; }
    for (const key of Object.keys(entry)) {
      if (!EXTENSION_RECORD_TYPE_KEYS.includes(key)) errors.push(`${path}.${key} is not supported${key === 'namespace' ? ': the namespace is always the app id' : ''}`);
    }
    if (typeof entry.type === 'string') {
      if (seen.has(entry.type)) errors.push(`${path}.type ${entry.type} is declared twice`);
      seen.add(entry.type);
    }
    const definition = extensionRecordTypeDefinition(extensionId || 'app.example.invalid', entry as unknown as ExtensionRecordTypeDeclaration);
    for (const error of validateSiteRecordTypeDefinition(definition)) errors.push(`${path}: ${error}`);
  });
  return errors;
}

function fieldChanges(path: string, before: SiteRecordFieldSchema, after: SiteRecordFieldSchema | undefined, errors: string[]): void {
  if (!after) { errors.push(`${path} was removed or renamed`); return; }
  if (after.type !== before.type) { errors.push(`${path} changed from ${before.type} to ${after.type}`); return; }
  const removed = (before.enum ?? []).filter(value => after.enum && !after.enum.includes(value));
  if (removed.length) errors.push(`${path} no longer allows ${removed.join(', ')}`);
  if (!before.enum?.length && after.enum?.length) errors.push(`${path} now limits its values to ${after.enum.join(', ')}`);
  for (const key of ['maxLength', 'maxItems', 'maximum'] as const) {
    if (after[key] !== undefined && (before[key] === undefined || after[key]! < before[key]!)) errors.push(`${path}.${key} is lower than before`);
  }
  if (after.minimum !== undefined && (before.minimum === undefined || after.minimum > before.minimum)) errors.push(`${path}.minimum is higher than before`);
  // These two only choose the control of the form: every stored text stays valid.
  if (before.format !== after.format && after.format !== undefined && !['content_type', 'content_field'].includes(after.format)) errors.push(`${path}.format changed`);
  if (before.items) fieldChanges(`${path}.items`, before.items, after.items, errors);
  for (const [name, child] of Object.entries(before.properties ?? {})) fieldChanges(`${path}.${name}`, child, after.properties?.[name], errors);
  const required = new Set(before.required ?? []);
  for (const name of after.required ?? []) if (!required.has(name)) errors.push(`${path}.${name} became required`);
}

/**
 * What a release changes in the record types an earlier release of the same
 * contract declared, beyond adding: every earlier type and field stays, with
 * its type, and nothing existing records hold becomes invalid or visible.
 * Empty when the change is additive.
 */
export function extensionRecordTypeChanges(previous: Pick<ExtensionManifest, 'id' | 'record_types'>, next: Pick<ExtensionManifest, 'id' | 'record_types'>): string[] {
  const errors: string[] = [];
  const after = new Map(extensionRecordTypeDefinitions(next).map(definition => [definition.type, definition]));
  for (const before of extensionRecordTypeDefinitions(previous)) {
    const current = after.get(before.type);
    const at = `record type ${before.type}`;
    if (!current) { errors.push(`${at} was removed`); continue; }
    if (current.shape !== before.shape) errors.push(`${at} changed shape from ${before.shape} to ${current.shape}`);
    for (const [name, field] of Object.entries(before.schema.properties)) fieldChanges(`${at}: field ${name}`, field, current.schema.properties[name], errors);
    const required = new Set(before.schema.required ?? []);
    for (const name of current.schema.required ?? []) if (!required.has(name)) errors.push(`${at}: field ${name} became required, which records without it would fail`);
    if ((before.schema.anyOf?.length ?? 0) === 0 && (current.schema.anyOf?.length ?? 0) > 0) errors.push(`${at}: anyOf was added`);
    for (const name of before.sensitive ?? []) if (!(current.sensitive ?? []).includes(name)) errors.push(`${at}: field ${name} is no longer sensitive`);
    if (current.max_chars < before.max_chars) errors.push(`${at}: max_chars is lower than before`);
    if (current.max_records < before.max_records) errors.push(`${at}: max_records is lower than before`);
    if (current.page_link === 'none' && before.page_link !== 'none') errors.push(`${at}: page_link no longer allows a Page`);
    if (current.page_link === 'required' && before.page_link !== 'required') errors.push(`${at}: page_link became required`);
    if (!siteRecordPermits(current.permissions.sensitive_read ?? 'admin', before.permissions.sensitive_read ?? 'admin')) errors.push(`${at}: permissions.sensitive_read was lowered`);
  }
  return errors;
}
