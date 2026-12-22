import { describe, expect, it } from 'vitest';
import { extensionRecordTypeChanges, validateExtensionManifest } from '../index.js';

const manifest = (change: Record<string, unknown> = {}) => ({
  schema_version: 3, id: 'org.example.app', name: 'Example', version: '1.0.0', runtime_compatibility: '>=0.50.0 <1.0.0', distribution: 'private',
  developer: { name: 'Example', support_url: 'https://example.com', privacy_url: 'https://example.com' },
  permissions: [{ scope: 'content:read', reason: 'x' }, { scope: 'content:write', reason: 'x' }],
  config_schema: { type: 'object', properties: { key: { type: 'string', format: 'secret' }, name: { type: 'string' } } },
  record_types: [{ type: 'settings', label: 'Settings', description: 'x', shape: 'entry', schema: { type: 'object', properties: { kind: { type: 'string', format: 'content_type' }, field: { type: 'string', format: 'content_field' }, count: { type: 'integer' } } } }],
  live_files: { input_format: 'saved_records_v1', path: '/live', extensions: ['ics'], record_types: ['settings'], content_types_from: [{ record_type: 'settings', field: 'kind' }] },
  content_sync: { input_format: 'content_sync_v1', path: '/sync', action_label: 'Fetch', record_types: ['settings'], content_types_from: [{ record_type: 'settings', field: 'kind' }], secrets: ['key'] },
  api: { base_url: 'https://app.example.com/v1', authentication: 'signed_installation', routes: [] }, ...change,
});
const errors = (change: Record<string, unknown>) => validateExtensionManifest(manifest(change)).errors;
const live = (change: object) => ({ live_files: { ...manifest().live_files, ...change } }), sync = (change: object) => ({ content_sync: { ...manifest().content_sync, ...change } });

describe('live_files and content_sync in a manifest', () => {
  it('are accepted when they are complete', () => { expect(errors({})).toEqual([]); });
  it.each([
    ['HTML', live({ extensions: ['html'] }), 'live_files.extensions'], ['SVG', live({ extensions: ['ics', 'svg'] }), 'live_files.extensions'], ['no type', live({ extensions: [] }), 'live_files.extensions'],
    ['a path outside the API', live({ path: '//evil.example' }), 'live_files.path'], ['an unknown key', live({ schedule: 1 }), 'live_files.schedule'],
    ['another type of record', live({ record_types: ['other'] }), 'which record_types does not declare'], ['a setting that is no text', live({ content_types_from: [{ record_type: 'settings', field: 'count' }] }), 'must be a text field'],
    ['a secret that is none', sync({ secrets: ['name'] }), 'content_sync.secrets'], ['no button', sync({ action_label: '' }), 'content_sync.action_label'], ['another format', sync({ input_format: 'v2' }), 'content_sync.input_format'],
    ['no write permission', { permissions: [{ scope: 'content:read', reason: 'x' }] }, 'content_sync requires content:write'], ['an unsigned API', { api: { base_url: 'https://app.example.com', authentication: 'none', routes: [] } }, 'live_files requires a signed installation API'],
  ])('are refused with %s', (_name, change, message) => { expect(errors(change).join('\n')).toContain(message); });
  it('a content field needs a content type to belong to', () => {
    const types = (properties: object) => ({ record_types: [{ ...manifest().record_types[0], schema: { type: 'object', properties } }], live_files: undefined, content_sync: undefined });
    expect(errors(types({ field: { type: 'string', format: 'content_field' } })).join()).toContain('needs a content_type field');
    expect(errors(types({ kind: { type: 'integer', format: 'content_type' } })).join()).toContain('is for text fields');
    expect(errors(types({ a: { type: 'string', format: 'content_type' }, b: { type: 'string', format: 'content_type' }, field: { type: 'string', format: 'content_field', content_type_from: 'b' } }))).toEqual([]);
  });
  it('choosing from the site\'s names can be added to a field that exists', () => {
    const before = manifest({ record_types: [{ ...manifest().record_types[0], schema: { type: 'object', properties: { kind: { type: 'string' }, field: { type: 'string' }, count: { type: 'integer' } } } }] });
    expect(extensionRecordTypeChanges(before as never, manifest() as never)).toEqual([]);
  });
});
