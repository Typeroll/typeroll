import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { ExtensionObjectSchema, SiteRecordTypeDefinition } from '@typeroll/shared';
import AppConfigFields from '../../components/AppConfigFields';
import { configFields, configPatch, configValues } from '../../components/app-config-model';
import { contentChoices, formFields } from '../../components/site-records-model';
import { buildExtensionConfig, maskExtensionConfig } from '../../lib/extensions/config';

afterEach(() => vi.unstubAllEnvs());
const schema: ExtensionObjectSchema = { type: 'object', required: ['key'], properties: {
  key: { type: 'string', format: 'secret', title: 'API key', description: 'From the league.' }, heading: { type: 'string', public: true, title: 'Heading' }, limit: { type: 'integer' }, on: { type: 'boolean' },
  mode: { type: 'string', enum: ['a', 'b'], enum_labels: ['First', 'Second'] }, tags: { type: 'array', items: { type: 'string' } }, more: { type: 'object' } } };

describe('the settings form of an app', () => {
  it('has a control for every simple field and never the stored secret', () => {
    const fields = configFields(schema, { key: '••••', heading: 'Hi' });
    expect(fields.map(({ name, control }) => [name, control])).toEqual([['key', 'secret'], ['heading', 'text'], ['limit', 'number'], ['on', 'checkbox'], ['mode', 'select'], ['tags', 'lines'], ['more', 'json']]);
    const html = renderToStaticMarkup(createElement(AppConfigFields, { fields, values: configValues(fields, { key: '••••', heading: 'Hi' }), onChange: () => undefined }));
    expect(html).toMatch(/<input[^>]*type="password"[^>]*autoComplete="new-password"[^>]*placeholder="Stored"[^>]*value=""/i);
    expect(html).toContain('Leave it empty to keep the stored one.'); expect(html).not.toContain('••••');
  });

  it('sends only what changed, clears with null and keeps a stored secret that is left empty', () => {
    const stored = { key: '••••', heading: 'Hi', limit: 3, tags: ['x'] }, fields = configFields(schema, stored), before = configValues(fields, stored);
    expect(configPatch(fields, before, before)).toEqual({ config: {}, errors: {} });
    expect(configPatch(fields, { ...before, heading: '', limit: '4', on: true, mode: 'b', tags: 'a\n\nb', key: ' new ' }, before).config).toEqual({ key: 'new', heading: null, limit: 4, on: true, mode: 'b', tags: ['a', 'b'] });
    expect(configPatch(fields, { ...before, limit: '1.5', more: '{' }, before).errors).toEqual({ limit: 'Enter a whole number.', more: 'This is not valid JSON.' });
    expect(configPatch(configFields({ ...schema, required: [] }, stored), { ...before, key: false }, before).config).toEqual({ key: null });
    const fresh = configFields(schema);
    expect(configPatch(fresh, configValues(fresh), configValues(fresh)).errors).toEqual({ key: 'Enter a value.' });
  });

  it('replaces, keeps and removes a stored secret, and clears a value', () => {
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
    const open: ExtensionObjectSchema = { ...schema, required: [] };
    const first = buildExtensionConfig(open, { key: 'one', heading: 'Hi' }) as any, kept = buildExtensionConfig(open, {}, first) as any, replaced = buildExtensionConfig(open, { key: 'two' }, first) as any;
    expect(JSON.stringify([first, maskExtensionConfig(open, first)])).not.toContain('one');
    expect(kept).toMatchObject({ secret_config_enc: first.secret_config_enc, public_config: { heading: 'Hi' } });
    expect(replaced.secret_config_enc.key).not.toBe(first.secret_config_enc.key);
    expect(buildExtensionConfig(open, { key: null, heading: null }, first)).toEqual({ public_config: {}, private_config: {}, secret_config_enc: {} });
    expect(buildExtensionConfig(schema, { key: null }, first)).toBe('API key is required');
  });
});

describe('content types and fields in an app\'s record form', () => {
  const definition = { namespace: 'org.example.app', type: 'calendar', label: 'Calendar', schema: { type: 'object', properties: { type: { type: 'string', format: 'content_type', title: 'Content type' }, start: { type: 'string', format: 'content_field' } } } } as unknown as SiteRecordTypeDefinition;
  const types = [{ id: 'fixture', label: 'Fixtures', fields: [{ name: 'starts', label: 'Date' }, { name: 'city', label: 'city' }] }];
  it('are chosen by the site\'s own names, and a name that is gone says so', () => {
    expect(formFields(definition).map(field => field.control)).toEqual(['content', 'content']);
    expect(contentChoices(definition, types, 'type', {}).options).toEqual([{ value: 'fixture', label: 'Fixtures' }]);
    expect(contentChoices(definition, types, 'start', {})).toEqual({ options: [], hint: 'Choose Content type first.' });
    expect(contentChoices(definition, types, 'start', { type: 'fixture', start: 'old' }).options).toEqual([{ value: 'starts', label: 'Date (starts)' }, { value: 'city', label: 'city' }, { value: 'old', label: 'old (not a field of Fixtures)' }]);
    expect(contentChoices(definition, types, 'type', { type: 'gone' }).options.at(-1)).toEqual({ value: 'gone', label: 'gone (not on this site)' });
  });
});
