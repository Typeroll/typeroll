// Connectors: one JSON description per external tool (connectors/<id>.json).
//
// A description is data, never code. It says which values the owner supplies,
// which tag the tool adds to pages and which requests a form sends to it. One
// engine runs all of them, so a new tool needs a file and no new code, and an
// organization can install a file without a release. Tools that need code of
// their own (OAuth, incoming calls, their own screens) are Extensions.
//
// This module holds what both sides need: the checks of a description and the
// tag renderer. The portal's engine sends the form requests
// (packages/portal/src/lib/connectors).

import type { ConsentCategory } from './integrations.js';

export const CONNECTOR_GROUPS = ['analytics', 'advertising', 'marketing', 'sales', 'support', 'content', 'other'] as const;
export type ConnectorGroup = typeof CONNECTOR_GROUPS[number];

/** A value the site owner supplies once per site. */
export interface ConnectorField {
  key: string;
  label: string;
  /** Secrets are encrypted at rest and never reach a page. */
  secret?: boolean;
  placeholder?: string;
  help?: string;
  /** Anchored. A value that does not match is never used. */
  pattern: string;
}

export interface ConnectorTag {
  consent: ConsentCategory;
  placement: 'head' | 'body_end';
  html: string;
}

/**
 * A setting of one form's action.
 * - `text`: fixed text, checked against `pattern`.
 * - `form_field`: the name of a form field; its submitted value is used.
 * - `field_map`: `KEY=form_field` pairs; a map of submitted values.
 * - `list`: comma-separated fixed texts.
 * - `select`, `boolean`: a fixed choice.
 */
export interface ConnectorActionField {
  key: string;
  label: string;
  type: 'text' | 'form_field' | 'field_map' | 'list' | 'boolean' | 'select';
  required?: boolean;
  default?: string | boolean;
  help?: string;
  placeholder?: string;
  /** `text`: the whole value. `field_map`: each key. `list`: each entry. */
  pattern?: string;
  options?: string[];
  /** `form_field`: the submitted value must be an email address. */
  format?: 'email';
  /** `field_map`: keys are stored in upper case. */
  upper?: boolean;
  /** `list` and `field_map`: most entries accepted. */
  max?: number;
}

export interface ConnectorRequest {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url: string;
  /** Sent only when this value is not empty. */
  when?: string;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  /** Response codes outside 2xx that also count as done, e.g. 409 "already there". */
  accept?: number[];
  /** Short response values for later requests: name → dotted path. */
  save?: Record<string, string>;
}

export interface ConnectorFormAction {
  label: string;
  description?: string;
  /** The only hosts requests may go to: `api.example.com` or `*.example.com` (one label). */
  hosts: string[];
  basic?: { username: string; password: string };
  headers?: Record<string, string>;
  fields: ConnectorActionField[];
  requests: ConnectorRequest[];
  /** Dotted path of a short error title in the response. */
  error?: string;
}

export interface Connector {
  schema: 1;
  id: string;
  name: string;
  group: ConnectorGroup;
  description?: string;
  /** Where the owner finds the values. */
  docs?: string;
  order?: number;
  connection: ConnectorField[];
  tag?: ConnectorTag;
  form_action?: ConnectorFormAction;
}

export const CONNECTOR_MAX_BYTES = 32 * 1024;
export const CONNECTOR_VALUE_MAX = 4000;
/** Values the engine supplies to form requests. */
export const CONNECTOR_BUILTINS = ['form_id', 'submission_id', 'submitted_at'] as const;
export const CONNECTOR_FILTERS = ['lower', 'upper', 'trim', 'md5', 'sha256', 'digits', 'number', 'path', 'no_trailing_slash', 'after', 'before'] as const;

const TAG_FILTERS = new Set(['lower', 'upper', 'no_trailing_slash']);
const ID_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const HOST_RE = /^(?:\*\.)?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const HEADER_RE = /^[A-Za-z][A-Za-z0-9-]{0,60}$/;
const FORBIDDEN_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection', 'cookie', 'upgrade', 'te', 'trailer', 'expect', 'content-type']);
const PATH_RE = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+){0,6}$/;
/** Characters that could end a quoted string or an attribute in a tag. */
const TAG_UNSAFE_RE = /[<>"'`\\\s]/;

export interface ConnectorPlaceholder { name: string; filters: Array<{ name: string; arg?: string }> }

const PLACEHOLDER_RE = /\{\{\s*([a-z][a-z0-9_]*(?:\s*\|[^{}|]*)*)\}\}/g;

/** Parse the inside of `{{name|filter:arg}}`; null when it is not valid. */
export function parsePlaceholder(inner: string): ConnectorPlaceholder | null {
  const [name = '', ...filters] = inner.split('|').map((part) => part.trim());
  if (!ID_RE.test(name)) return null;
  const parsed: ConnectorPlaceholder['filters'] = [];
  for (const filter of filters) {
    const [filterName = '', ...rest] = filter.split(':');
    if (!(CONNECTOR_FILTERS as readonly string[]).includes(filterName)) return null;
    const arg = rest.length ? rest.join(':') : undefined;
    if ((filterName === 'after' || filterName === 'before') !== Boolean(arg)) return null;
    parsed.push({ name: filterName, ...(arg ? { arg } : {}) });
  }
  return { name, filters: parsed };
}

/** `loose` leaves other braces alone: a tag holds JavaScript. */
function placeholders(template: string, loose = false): ConnectorPlaceholder[] {
  const out: ConnectorPlaceholder[] = [];
  for (const match of template.matchAll(PLACEHOLDER_RE)) {
    const parsed = parsePlaceholder(match[1]!);
    if (!parsed) throw new Error(`"${match[0]}" is not a valid placeholder`);
    out.push(parsed);
  }
  const rest = template.replace(PLACEHOLDER_RE, '');
  if (!loose && (rest.includes('{{') || rest.includes('}}'))) throw new Error('A placeholder is written {{name}} or {{name|filter}}');
  return out;
}

/** Replace every placeholder of a (checked) template. */
export function fillTemplate(template: string, value: (placeholder: ConnectorPlaceholder) => string): string {
  return template.replace(PLACEHOLDER_RE, (_all, inner: string) => {
    const parsed = parsePlaceholder(inner);
    if (!parsed) throw new Error('The description has an invalid placeholder');
    return value(parsed);
  });
}

/** The placeholder names a template, or a JSON body, reads. */
export function templateNames(node: unknown, local: ReadonlySet<string> = new Set()): Set<string> {
  const names = new Set<string>();
  const add = (values: Iterable<string>) => { for (const name of values) if (!local.has(name)) names.add(name); };
  if (typeof node === 'string') add(placeholders(node).map((p) => p.name));
  else if (Array.isArray(node)) node.forEach((entry) => add(templateNames(entry, local)));
  else if (node && typeof node === 'object') {
    const object = node as Record<string, unknown>;
    if ('$if' in object) { add([String(object.$if)]); add(templateNames(object.then, local)); add(templateNames(object.else, local)); }
    else if ('$each' in object) { add([String(object.$each)]); add(templateNames(object.as, new Set([...local, 'item', 'key', 'value']))); }
    else if ('$merge' in object) add(templateNames(object.$merge, local));
    else Object.values(object).forEach((entry) => add(templateNames(entry, local)));
  }
  return names;
}

/** The connection values a tool's tag needs. */
export function connectorTagFields(connector: Connector): ConnectorField[] {
  if (!connector.tag) return [];
  const names = new Set(placeholders(connector.tag.html, true).map((p) => p.name));
  return connector.connection.filter((field) => names.has(field.key));
}

/** The connection values a tool's form action needs. */
export function connectorFormFields(connector: Connector): ConnectorField[] {
  const action = connector.form_action;
  if (!action) return [];
  const names = new Set<string>();
  for (const part of [action.basic ?? {}, action.headers ?? {}, ...action.requests.flatMap((r) => [r.url, r.headers ?? {}, r.json ?? null, r.form ?? {}, r.when ? `{{${r.when}}}` : ''])]) {
    for (const name of templateNames(part)) names.add(name);
  }
  return connector.connection.filter((field) => names.has(field.key));
}

/** Whether a host is one the description allows. */
export function connectorHostAllowed(hosts: readonly string[], host: string): boolean {
  return hosts.some((allowed) => allowed.startsWith('*.')
    ? host.endsWith(allowed.slice(1)) && /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(host.slice(0, -(allowed.length - 1)))
    : host === allowed);
}

class Invalid extends Error {}
const fail = (message: string): never => { throw new Invalid(message); };

function record(value: unknown, where: string, allowed: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(`${where} must be an object`);
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`${where} has an unknown setting "${key}"`);
  return value as Record<string, unknown>;
}
function text(value: unknown, where: string, max = 200): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max) return fail(`${where} must be text of at most ${max} characters`);
  return value;
}
const optionalText = (value: unknown, where: string, max = 500) => value === undefined ? undefined : text(value, where, max);
function array(value: unknown, where: string, max: number): unknown[] {
  if (!Array.isArray(value) || value.length > max) return fail(`${where} must be a list of at most ${max}`);
  return value;
}
function oneOf<T extends string>(value: unknown, where: string, options: readonly T[]): T {
  return options.includes(value as T) ? value as T : fail(`${where} must be one of: ${options.join(', ')}`);
}
function identifier(value: unknown, where: string): string {
  return typeof value === 'string' && value.length <= 40 && ID_RE.test(value) && !value.endsWith('_enc') ? value : fail(`${where} must be lower-case letters, digits and single underscores`);
}
function stringMap(value: unknown, where: string, checkKey: (key: string) => boolean): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return fail(`${where} must be an object`);
  const entries = Object.entries(value);
  if (entries.length > 20) fail(`${where} takes at most 20 entries`);
  for (const [key, entry] of entries) {
    if (!checkKey(key)) fail(`${where} may not set "${key}"`);
    if (typeof entry !== 'string' || entry.length > 1000) fail(`${where}.${key} must be text`);
  }
  return value as Record<string, string>;
}
function https(value: unknown, where: string): string {
  const url = text(value, where, 500);
  try { if (new URL(url).protocol === 'https:') return url; } catch { /* below */ }
  return fail(`${where} must be an https address`);
}

/** How a pattern is compiled; the portal passes one that also bounds its work. */
export type PatternCompiler = (source: string) => RegExp;
const plainCompiler: PatternCompiler = (source) => new RegExp(source);

function pattern(value: unknown, where: string, compile: PatternCompiler): string {
  const source = text(value, where, 200);
  if (!source.startsWith('^') || !source.endsWith('$') || source.endsWith('\\$')) fail(`${where} must start with ^ and end with $`);
  // `^a|b$` is anchored on one side of each branch only.
  if (/(?:^|[^\\])\|/.test(source.replace(/\\./g, '').replace(/\[[^\]]*\]/g, '').replace(/\([^()]*\)/g, '').replace(/\([^()]*\)/g, ''))) fail(`${where} may use | only inside parentheses`);
  try { compile(source); } catch (error) { fail(`${where}: ${error instanceof Error ? error.message : 'invalid'}`); }
  return source;
}

function checkJson(node: unknown, where: string, depth = 0): void {
  if (depth > 8) fail(`${where} is nested too deeply`);
  if (Array.isArray(node)) { node.forEach((entry) => checkJson(entry, where, depth + 1)); return; }
  if (!node || typeof node !== 'object') return;
  const object = node as Record<string, unknown>;
  const operators = Object.keys(object).filter((key) => key.startsWith('$'));
  if (operators.length) {
    if ('$if' in object) { record(object, where, ['$if', 'then', 'else']); identifier(object.$if, `${where}.$if`); }
    else if ('$each' in object) { record(object, where, ['$each', 'as']); identifier(object.$each, `${where}.$each`); }
    else if ('$merge' in object) { record(object, where, ['$merge']); array(object.$merge, `${where}.$merge`, 10); }
    else fail(`${where} has an unknown operator "${operators[0]}"`);
  }
  Object.values(object).forEach((entry) => checkJson(entry, where, depth + 1));
}

function parseActionField(raw: unknown, where: string, compile: PatternCompiler): ConnectorActionField {
  const f = record(raw, where, ['key', 'label', 'type', 'required', 'default', 'help', 'placeholder', 'pattern', 'options', 'format', 'upper', 'max']);
  const type = oneOf(f.type, `${where}.type`, ['text', 'form_field', 'field_map', 'list', 'boolean', 'select'] as const);
  const key = identifier(f.key, `${where}.key`);
  if (key === 'consent_field') fail(`${where}.key: consent_field is always available and is not declared`);
  if (type === 'text' && f.pattern === undefined) fail(`${where} needs a pattern`);
  if (type === 'select') array(f.options, `${where}.options`, 50).forEach((option) => text(option, `${where}.options`, 100));
  if (f.format !== undefined && (type !== 'form_field' || f.format !== 'email')) fail(`${where}.format can only be "email", on a form_field`);
  if (f.max !== undefined && (!Number.isInteger(f.max) || (f.max as number) < 1 || (f.max as number) > 100)) fail(`${where}.max must be a number from 1 to 100`);
  return {
    key, type, label: text(f.label, `${where}.label`, 100),
    ...(f.required === true ? { required: true } : {}),
    ...(typeof f.default === 'string' || typeof f.default === 'boolean' ? { default: f.default } : {}),
    ...(f.help !== undefined ? { help: optionalText(f.help, `${where}.help`) } : {}),
    ...(f.placeholder !== undefined ? { placeholder: optionalText(f.placeholder, `${where}.placeholder`, 200) } : {}),
    ...(f.pattern !== undefined ? { pattern: pattern(f.pattern, `${where}.pattern`, compile) } : {}),
    ...(type === 'select' ? { options: f.options as string[] } : {}),
    ...(f.format === 'email' ? { format: 'email' as const } : {}),
    ...(f.upper === true ? { upper: true } : {}),
    ...(f.max !== undefined ? { max: f.max as number } : {}),
  };
}

function parseFormAction(raw: unknown, connection: ConnectorField[], compile: PatternCompiler): ConnectorFormAction {
  const a = record(raw, 'form_action', ['label', 'description', 'hosts', 'basic', 'headers', 'fields', 'requests', 'error']);
  const hosts = array(a.hosts, 'form_action.hosts', 10).map((host) => typeof host === 'string' && host.length <= 253 && HOST_RE.test(host) && host.replace('*.', '').split('.').length >= 2 ? host : fail('form_action.hosts lists host names such as api.example.com or *.example.com'));
  if (!hosts.length) fail('form_action.hosts needs at least one host');
  const fields = array(a.fields ?? [], 'form_action.fields', 30).map((field, i) => parseActionField(field, `form_action.fields[${i}]`, compile));
  const known = new Set<string>(CONNECTOR_BUILTINS);
  for (const { key } of [...connection, ...fields]) {
    if (known.has(key)) fail(`"${key}" is used twice`);
    known.add(key);
  }
  const check = (node: unknown, where: string) => {
    let names: Set<string>;
    try { names = templateNames(node); } catch (error) { return fail(`${where}: ${(error as Error).message}`); }
    for (const name of names) if (!known.has(name)) fail(`${where} uses {{${name}}}, which is not declared`);
  };
  const headerKey = (key: string) => HEADER_RE.test(key) && !FORBIDDEN_HEADERS.has(key.toLowerCase());
  const headers = a.headers === undefined ? undefined : stringMap(a.headers, 'form_action.headers', headerKey);
  check(headers ?? {}, 'form_action.headers');
  let basic: ConnectorFormAction['basic'];
  if (a.basic !== undefined) {
    const b = record(a.basic, 'form_action.basic', ['username', 'password']);
    if (typeof b.username !== 'string' || typeof b.password !== 'string') fail('form_action.basic needs username and password');
    basic = { username: b.username as string, password: b.password as string };
    check(basic, 'form_action.basic');
  }
  const requests = array(a.requests, 'form_action.requests', 5).map((rawRequest, i): ConnectorRequest => {
    const where = `form_action.requests[${i}]`;
    const r = record(rawRequest, where, ['method', 'url', 'when', 'headers', 'json', 'form', 'accept', 'save']);
    const url = text(r.url, `${where}.url`, 1000);
    const host = /^https:\/\/([^/?#]+)(?:[/?]|$)/.exec(url)?.[1] ?? fail(`${where}.url must start with https:// and a host`);
    if (url.includes('#') || host.includes('@')) fail(`${where}.url may not contain # or a login`);
    if (!host.includes('{{') && !connectorHostAllowed(hosts, host)) fail(`${where}.url goes to ${host}, which is not in form_action.hosts`);
    check(url, `${where}.url`);
    if (r.when !== undefined && !known.has(identifier(r.when, `${where}.when`))) fail(`${where}.when is not declared`);
    if (r.json !== undefined && r.form !== undefined) fail(`${where} has either json or form`);
    if (r.json !== undefined) { checkJson(r.json, `${where}.json`); check(r.json, `${where}.json`); }
    const form = r.form === undefined ? undefined : stringMap(r.form, `${where}.form`, (key) => key.length <= 100);
    check(form ?? {}, `${where}.form`);
    const requestHeaders = r.headers === undefined ? undefined : stringMap(r.headers, `${where}.headers`, headerKey);
    check(requestHeaders ?? {}, `${where}.headers`);
    const accept = r.accept === undefined ? undefined : array(r.accept, `${where}.accept`, 10).map((code) => Number.isInteger(code) && (code as number) >= 400 && (code as number) < 500 ? code as number : fail(`${where}.accept lists response codes from 400 to 499`));
    const save = r.save === undefined ? undefined : stringMap(r.save, `${where}.save`, (key) => ID_RE.test(key) && !known.has(key));
    for (const [key, path] of Object.entries(save ?? {})) {
      if (!PATH_RE.test(path)) fail(`${where}.save.${key} must be a path such as data.id`);
      known.add(key);
    }
    return { method: oneOf(r.method, `${where}.method`, ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const), url,
      ...(r.when !== undefined ? { when: r.when as string } : {}), ...(requestHeaders ? { headers: requestHeaders } : {}),
      ...(r.json !== undefined ? { json: r.json } : {}), ...(form ? { form } : {}), ...(accept ? { accept } : {}), ...(save ? { save } : {}) };
  });
  if (!requests.length) fail('form_action.requests needs at least one request');
  if (a.error !== undefined && (typeof a.error !== 'string' || !PATH_RE.test(a.error))) fail('form_action.error must be a path such as error.title');
  return { label: text(a.label, 'form_action.label', 100), ...(a.description !== undefined ? { description: optionalText(a.description, 'form_action.description') } : {}),
    hosts, ...(basic ? { basic } : {}), ...(headers ? { headers } : {}), fields, requests, ...(a.error !== undefined ? { error: a.error as string } : {}) };
}

/** Check a description. Returns it with only known settings, or the reason it was refused. */
export function parseConnector(input: unknown, compile: PatternCompiler = plainCompiler): Connector | string {
  try {
    if (JSON.stringify(input)?.length > CONNECTOR_MAX_BYTES) fail(`A description is at most ${CONNECTOR_MAX_BYTES / 1024} KB`);
    const c = record(input, 'The description', ['schema', 'id', 'name', 'group', 'description', 'docs', 'order', 'connection', 'tag', 'form_action']);
    if (c.schema !== 1) fail('schema must be 1');
    const connection = array(c.connection ?? [], 'connection', 10).map((raw, i): ConnectorField => {
      const where = `connection[${i}]`;
      const f = record(raw, where, ['key', 'label', 'secret', 'placeholder', 'help', 'pattern']);
      return { key: identifier(f.key, `${where}.key`), label: text(f.label, `${where}.label`, 100), ...(f.secret === true ? { secret: true } : {}),
        ...(f.placeholder !== undefined ? { placeholder: optionalText(f.placeholder, `${where}.placeholder`, 200) } : {}),
        ...(f.help !== undefined ? { help: optionalText(f.help, `${where}.help`) } : {}),
        pattern: pattern(f.pattern, `${where}.pattern`, compile) };
    });
    if (connection.some((f) => f.key === 'bound_hosts')) fail('connection may not use the key bound_hosts');
    if (new Set(connection.map((f) => f.key)).size !== connection.length) fail('connection uses the same key twice');
    if (!connection.length) fail('connection needs at least one value');
    let tag: ConnectorTag | undefined;
    if (c.tag !== undefined) {
      const t = record(c.tag, 'tag', ['consent', 'placement', 'html']);
      const html = text(t.html, 'tag.html', 8000);
      let used: ConnectorPlaceholder[] = [];
      try { used = placeholders(html, true); } catch (error) { fail(`tag.html: ${(error as Error).message}`); }
      for (const p of used) {
        const field = connection.find((f) => f.key === p.name);
        if (!field) fail(`tag.html uses {{${p.name}}}, which is not in connection`);
        if (field!.secret) fail(`tag.html may not use the secret {{${p.name}}}: everyone can read the page`);
        if (p.filters.some((f) => !TAG_FILTERS.has(f.name))) fail(`tag.html can only use the filters ${[...TAG_FILTERS].join(', ')}`);
      }
      if (!used.length) fail('tag.html must use at least one connection value');
      tag = { consent: oneOf(t.consent, 'tag.consent', ['functional', 'analytics', 'marketing'] as const), placement: oneOf(t.placement, 'tag.placement', ['head', 'body_end'] as const), html };
    }
    const form_action = c.form_action === undefined ? undefined : parseFormAction(c.form_action, connection, compile);
    if (!tag && !form_action) fail('A tool needs a tag, a form_action or both');
    const connector: Connector = { schema: 1, id: identifier(c.id, 'id'), name: text(c.name, 'name', 60), group: oneOf(c.group, 'group', CONNECTOR_GROUPS),
      ...(c.description !== undefined ? { description: optionalText(c.description, 'description') } : {}),
      ...(c.docs !== undefined ? { docs: https(c.docs, 'docs') } : {}),
      ...(c.order !== undefined ? { order: Number.isInteger(c.order) ? c.order as number : fail('order must be a whole number') } : {}),
      connection, ...(tag ? { tag } : {}), ...(form_action ? { form_action } : {}) };
    if (form_action && form_action.basic === undefined && connectorFormFields(connector).length === 0 && connection.some((f) => f.secret)) fail('form_action does not use any connection value');
    return connector;
  } catch (error) {
    if (error instanceof Invalid) return error.message;
    throw error;
  }
}

/** The stored value of a connection field when it is usable, otherwise undefined. */
export function connectorValue(field: ConnectorField, raw: unknown): string | undefined {
  const value = typeof raw === 'string' ? raw.trim() : '';
  return value && value.length <= CONNECTOR_VALUE_MAX && new RegExp(field.pattern).test(value) ? value : undefined;
}

/** The tag with values filled in, or '' when a value is missing or could leave its place in the markup. */
export function renderConnectorTag(connector: Connector, config: Record<string, unknown>): string {
  if (!connector.tag) return '';
  const values: Record<string, string> = {};
  for (const field of connectorTagFields(connector)) {
    const value = connectorValue(field, config[`${connector.id}__${field.key}`]);
    if (value === undefined || value.length > 300 || TAG_UNSAFE_RE.test(value)) return '';
    values[field.key] = value;
  }
  return fillTemplate(connector.tag.html, ({ name, filters }) => filters.reduce((value, filter) => filter.name === 'lower' ? value.toLowerCase()
    : filter.name === 'upper' ? value.toUpperCase() : filter.name === 'no_trailing_slash' ? value.replace(/\/$/, '') : value, values[name]!));
}
