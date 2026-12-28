// The settings form of an app, from its manifest's `config_schema`. Pure, so
// what is shown and what is sent can be tested without a browser.

import type { ExtensionJsonSchemaProperty, ExtensionObjectSchema } from '@typeroll/shared';
import english from '../i18n/catalogs/en/site.json' with { type: 'json' };
import { clientTranslator, type ClientTranslator } from '../i18n/client';

export type ConfigControl = 'secret' | 'text' | 'url' | 'email' | 'number' | 'checkbox' | 'select' | 'lines' | 'json';
export interface ConfigField {
  name: string; label: string; hint: string; control: ConfigControl; required: boolean;
  /** Read by pages, so a change shows when the site is published. */
  published: boolean;
  /** Secrets: one is stored. Its value never reaches the browser. */
  stored: boolean;
  options: Array<{ value: string; label: string }>;
  schema: ExtensionJsonSchemaProperty;
}
export type ConfigValues = Record<string, string | boolean>;

const words = (name: string) => { const text = name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' '); return text.charAt(0).toUpperCase() + text.slice(1); };
function controlOf(schema: ExtensionJsonSchemaProperty): ConfigControl {
  if (schema.format === 'secret') return 'secret';
  if (schema.enum) return 'select';
  switch (schema.type ?? 'string') {
    case 'string': return schema.format === 'url' ? 'url' : schema.format === 'email' ? 'email' : 'text';
    case 'number': case 'integer': return 'number';
    case 'boolean': return 'checkbox';
    case 'array': return !schema.items || (schema.items.type ?? 'string') === 'string' ? 'lines' : 'json';
    default: return 'json';
  }
}

/** `config` is the masked configuration: a stored secret is any non-empty text. */
export function configFields(schema: ExtensionObjectSchema | undefined, config: Record<string, unknown> = {}): ConfigField[] {
  const required = new Set(schema?.required ?? []);
  return Object.entries(schema?.properties ?? {}).map(([name, property]) => ({
    name, label: property.title?.trim() || words(name), hint: property.description ?? '', control: controlOf(property), required: required.has(name),
    published: property.public === true, stored: property.format === 'secret' && Boolean(config[name]), schema: property,
    options: (property.enum ?? []).map((value, index) => ({ value: String(value), label: property.enum_labels?.[index] ?? String(value) })),
  }));
}

export function configValues(fields: readonly ConfigField[], config: Record<string, unknown> = {}): ConfigValues {
  return Object.fromEntries(fields.map(({ name, control, schema }) => {
    const value = config[name] ?? schema.default;
    if (control === 'secret') return [name, ''];
    if (control === 'checkbox') return [name, value === true];
    if (value === undefined || value === null) return [name, ''];
    return [name, control === 'lines' && Array.isArray(value) ? value.join('\n') : control === 'json' ? JSON.stringify(value, null, 2) : String(value)];
  }));
}

/**
 * What to send, or what is wrong per field. Only changed fields are sent; an
 * emptied one as null, which clears it. An empty secret is left out, so the
 * stored one stays. The messages are in the language of `t`, English when
 * left out.
 */
export function configPatch(fields: readonly ConfigField[], values: ConfigValues, before: ConfigValues, t: ClientTranslator = clientTranslator(english)): { config: Record<string, unknown>; errors: Record<string, string> } {
  const config: Record<string, unknown> = {}, errors: Record<string, string> = {};
  for (const field of fields) {
    const value = values[field.name];
    if (field.control === 'secret') {
      // `false` stands for taking the stored one away.
      if (value === false && field.stored && !field.required) config[field.name] = null;
      else if (typeof value === 'string' && value.trim()) config[field.name] = value.trim();
      else if (field.required && !field.stored) errors[field.name] = t('site.extensions.config.error_value');
      continue;
    }
    const text = typeof value === 'string' ? value.trim() : '';
    if (field.control !== 'checkbox' && field.required && !text) { errors[field.name] = t('site.extensions.config.error_value'); continue; }
    if (value === before[field.name]) continue;
    if (field.control === 'checkbox') config[field.name] = value === true;
    else if (!text) config[field.name] = null;
    else if (field.control === 'number') {
      const number = Number(text);
      if (!Number.isFinite(number) || (field.schema.type === 'integer' && !Number.isInteger(number))) errors[field.name] = t(field.schema.type === 'integer' ? 'site.extensions.config.error_whole_number' : 'site.extensions.config.error_number');
      else config[field.name] = number;
    } else if (field.control === 'lines') config[field.name] = text.split('\n').map(line => line.trim()).filter(Boolean);
    else if (field.control === 'select') config[field.name] = field.schema.enum!.find(option => String(option) === text);
    else if (field.control === 'json') { try { config[field.name] = JSON.parse(text); } catch { errors[field.name] = t('site.extensions.config.error_json'); } }
    else config[field.name] = text;
  }
  return { config, errors };
}
