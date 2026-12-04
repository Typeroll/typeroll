// Runs the form action of any tool from its description: checks the action's
// settings, picks the submitted values it needs and sends the requests.
//
// Delivery bookkeeping (one short attempt in the request, then background
// retries) is shared with form webhooks, see ../forms/webhook. Every attempt
// repeats all requests, so a description must use requests that can be
// repeated. The description decides the hosts; a substituted value can never
// change them.

import crypto from 'node:crypto';
import { connectorHostAllowed, fillTemplate, parsePlaceholder, type Connector, type ConnectorActionField, type ConnectorPlaceholder, type ConnectorRequest, type FormAction } from '@typeroll/shared';
import type { AppConfigField } from '../apps/types';
import { safeFetch, type OutboundPolicy } from '../net/safe-fetch';
import type { ActionContext } from '../forms/actions';
import type { AttemptOutcome } from '../forms/webhook';

const FIELD_RE = /^[a-z][a-z0-9_-]{0,62}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ENTRY_MAX = 200;

/** Available in every tool's action without being declared. */
export const CONSENT_FIELD: ConnectorActionField = { key: 'consent_field', label: 'Consent field', type: 'form_field', help: 'Optional. Nothing is sent unless the person ticked this field.' };

export const connectorActionFields = (connector: Connector): ConnectorActionField[] => [...connector.form_action!.fields, CONSENT_FIELD];

/** The same fields for the form editor and get_form_capabilities. */
export function connectorConfigFields(connector: Connector): AppConfigField[] {
  return connectorActionFields(connector).map((field) => ({
    key: field.key, label: field.label,
    type: field.type === 'boolean' || field.type === 'select' || field.type === 'form_field' ? field.type : 'text',
    ...(field.required ? { required: true } : {}), ...(field.default !== undefined ? { default: field.default } : {}),
    ...(field.placeholder ? { placeholder: field.placeholder } : {}), ...(field.options ? { options: field.options } : {}),
    ...(field.help ? { help: field.help } : field.type === 'field_map' ? { help: 'KEY=form_field, separated by commas.' } : field.type === 'list' ? { help: 'Separated by commas.' } : {}),
  }));
}

const entries = (value: unknown) => (Array.isArray(value) ? value : String(value ?? '').split(',')).map((entry) => String(entry).trim()).filter(Boolean);

function pairs(field: ConnectorActionField, value: unknown): Array<[string, string]> | string {
  const out = new Map<string, string>();
  const source = value && typeof value === 'object' && !Array.isArray(value) ? Object.entries(value).map(([key, name]) => `${key}=${String(name)}`) : entries(value);
  for (const entry of source) {
    const at = entry.indexOf('=');
    const rawKey = entry.slice(0, at).trim(); const name = entry.slice(at + 1).trim();
    const key = field.upper ? rawKey.toUpperCase() : rawKey;
    if (at < 1 || key.length > 100 || (field.pattern && !new RegExp(field.pattern).test(key)) || !FIELD_RE.test(name)) return `${field.label}: write KEY=form_field, separated by commas`;
    out.set(key, name);
  }
  return out.size > (field.max ?? 50) ? `${field.label} takes at most ${field.max ?? 50} entries` : [...out];
}

/** The action's settings, checked and normalized; a string is the reason they were refused. */
export function parseConnectorAction(connector: Connector, input: Record<string, unknown>, formFields?: string[]): Record<string, unknown> | string {
  const out: Record<string, unknown> = {};
  const reject = (reason: string) => `${connector.name}: ${reason}`;
  for (const field of connectorActionFields(connector)) {
    const raw = input[field.key];
    if (field.type === 'boolean') { out[field.key] = raw === undefined || raw === '' ? field.default === true : raw === true || raw === 'true' || raw === 'on'; continue; }
    if (field.type === 'list') {
      const list = [...new Set(entries(raw))];
      if (list.length > (field.max ?? 50) || list.some((entry) => entry.length > ENTRY_MAX)) return reject(`${field.label} takes at most ${field.max ?? 50} entries of ${ENTRY_MAX} characters`);
      if (field.pattern && list.some((entry) => !new RegExp(field.pattern!).test(entry))) return reject(`${field.label} has a value that is not valid`);
      if (field.required && !list.length) return reject(`${field.label} is required`);
      if (list.length) out[field.key] = list.join(', ');
      continue;
    }
    if (field.type === 'field_map') {
      const map = pairs(field, raw);
      if (typeof map === 'string') return reject(map);
      const unknown = formFields && map.find(([, name]) => !formFields.includes(name));
      if (unknown) return reject(`"${unknown[1]}" is not a field of this form`);
      if (field.required && !map.length) return reject(`${field.label} is required`);
      if (map.length) out[field.key] = map.map((pair) => pair.join('=')).join(', ');
      continue;
    }
    const value = String(raw ?? '').trim();
    if (!value) { if (field.required) return reject(`${field.label} is required`); continue; }
    if (field.type === 'form_field') {
      if (!FIELD_RE.test(value)) return reject(`${field.label} must be the name of a form field`);
      if (formFields && !formFields.includes(value)) return reject(`"${value}" is not a field of this form`);
    } else if (field.type === 'select') {
      if (!field.options!.includes(value)) return reject(`${field.label} must be one of: ${field.options!.join(', ')}`);
    } else if (value.length > 1000 || !new RegExp(field.pattern!).test(value)) return reject(`${field.label} is not valid${field.help ? `. ${field.help}` : ''}`);
    out[field.key] = value;
  }
  return out;
}

const refused = (value: unknown) => value == null || value === false || value === 0 || ['', 'false', 'no', 'off', '0'].includes(String(value).trim().toLowerCase());

function scalar(value: unknown): string {
  if (Array.isArray(value)) return value.map(scalar).filter(Boolean).join(', ');
  return ['string', 'number', 'boolean'].includes(typeof value) ? String(value).trim() : '';
}

interface Payload { data: Record<string, string>; form_id: string; submission_id: string; submitted_at: string }

/** The submitted values to send, or null when the form's consent field was not ticked. */
export function connectorPayload(connector: Connector, config: Record<string, unknown>, ctx: Pick<ActionContext, 'data' | 'formId' | 'subject'>): ((createdAt: string) => string) | null {
  const consent = config[CONSENT_FIELD.key];
  if (typeof consent === 'string' && consent && refused(ctx.data[consent])) return null;
  const data: Record<string, string> = {};
  const take = (name: string) => { const value = scalar(ctx.data[name]); if (value) data[name] = value; return value; };
  for (const field of connector.form_action!.fields) {
    if (field.type === 'field_map') { const map = pairs(field, config[field.key]); if (typeof map !== 'string') map.forEach(([, name]) => take(name)); }
    if (field.type !== 'form_field') continue;
    const name = String(config[field.key] ?? '');
    const value = name ? take(name) : '';
    if (!value && !field.required) continue;
    if (!value) throw new Error(`${connector.name} needs ${field.label}, and the submission has none`);
    if (field.format === 'email' && (value.length > 254 || !EMAIL_RE.test(value))) throw new Error(`${connector.name} needs an email address, and the submission has none`);
  }
  return (createdAt) => JSON.stringify({ data, form_id: ctx.formId ?? '', submission_id: ctx.subject?.id ?? '', submitted_at: createdAt } satisfies Payload);
}

/** What the delivery record shows. It never holds a submitted value or a secret. */
export const connectorAddress = (connector: Connector) => `https://${connector.form_action!.hosts[0]!.replace('*.', '')}`;

type Values = Record<string, unknown>;
class Stop extends Error {}

function applyFilters(value: unknown, placeholder: ConnectorPlaceholder): unknown {
  return placeholder.filters.reduce<unknown>((current, filter) => {
    const text = typeof current === 'string' ? current : current == null ? '' : String(current);
    switch (filter.name) {
      case 'lower': return text.toLowerCase();
      case 'upper': return text.toUpperCase();
      case 'trim': return text.trim();
      case 'digits': return text.replace(/\D/g, '');
      case 'number': return text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : undefined;
      case 'md5': case 'sha256': return text ? crypto.createHash(filter.name).update(text).digest('hex') : '';
      case 'no_trailing_slash': return text.replace(/\/$/, '');
      case 'after': { const at = text.lastIndexOf(filter.arg!); return at < 0 ? '' : text.slice(at + filter.arg!.length); }
      case 'before': { const at = text.indexOf(filter.arg!); return at < 0 ? '' : text.slice(0, at); }
      default: return text;
    }
  }, value);
}

const asText = (value: unknown) => value == null || typeof value === 'object' ? '' : String(value);
const isEmpty = (value: unknown) => value === undefined || value === '' || (typeof value === 'object' && value !== null && Object.keys(value).length === 0);
const fill = (template: string, values: Values) => fillTemplate(template, (p) => asText(applyFilters(values[p.name], p)));

/** Build a JSON body. Empty values are left out. */
function build(node: unknown, values: Values): unknown {
  if (typeof node === 'string') {
    const whole = /^\{\{([^{}]*)\}\}$/.exec(node);
    const placeholder = whole && parsePlaceholder(whole[1]!);
    return placeholder ? applyFilters(values[placeholder.name], placeholder) : fill(node, values);
  }
  if (Array.isArray(node)) return node.map((entry) => build(entry, values)).filter((entry) => !isEmpty(entry));
  if (!node || typeof node !== 'object') return node;
  const object = node as Record<string, unknown>;
  if ('$if' in object) return build(isEmpty(values[String(object.$if)]) || values[String(object.$if)] === false ? object.else : object.then, values);
  if ('$merge' in object) return Object.assign({}, ...(object.$merge as unknown[]).map((entry) => build(entry, values)).filter((entry) => entry && typeof entry === 'object'));
  if ('$each' in object) {
    const source = values[String(object.$each)];
    const items: Values[] = Array.isArray(source) ? source.map((item) => ({ item }))
      : source && typeof source === 'object' ? Object.entries(source).map(([key, value]) => ({ key, value, item: value })) : [];
    return items.map((item) => build(object.as, { ...values, ...item })).filter((entry) => !isEmpty(entry));
  }
  return Object.fromEntries(Object.entries(object).map(([key, entry]) => [key, build(entry, values)] as const).filter(([, entry]) => !isEmpty(entry)));
}

function buildUrl(template: string, values: Values, hosts: readonly string[]): URL {
  const [, host = '', rest = ''] = /^https:\/\/([^/?]+)(.*)$/s.exec(template) ?? [];
  const filledHost = fillTemplate(host, (p) => {
    const part = asText(applyFilters(values[p.name], p)).toLowerCase();
    if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part)) throw new Stop('its address could not be built');
    return part;
  });
  const filledRest = fillTemplate(rest, (p) => {
    const part = asText(applyFilters(values[p.name], p));
    const segments = p.filters.some((filter) => filter.name === 'path') ? part.split('/') : [part];
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) throw new Stop('a value in its address is missing');
    return segments.map(encodeURIComponent).join('/');
  });
  const url = new URL(`https://${filledHost}${filledRest}`);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !connectorHostAllowed(hosts, url.hostname)) throw new Stop('its address is not allowed');
  return url;
}

function at(value: unknown, path: string): unknown {
  return path.split('.').reduce<unknown>((current, key) => current && typeof current === 'object' && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined, value);
}

/** A short error title without addresses or submitted values. */
function redact(text: unknown, payload: Payload, secrets: string[]): string {
  if (typeof text !== 'string') return '';
  let out = text.slice(0, 300);
  for (const hidden of [...Object.values(payload.data), ...secrets].filter((value) => value.length >= 4)) out = out.split(hidden).join('…');
  return out.replace(/[^\s@"'<>]+@[^\s@"'<>]+/g, '…').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function requestInit(request: ConnectorRequest, connector: Connector, values: Values): RequestInit {
  const action = connector.form_action!;
  const headers: Record<string, string> = { Accept: 'application/json' };
  for (const [key, template] of Object.entries({ ...action.headers, ...request.headers })) headers[key] = fill(template, values);
  if (action.basic) headers.Authorization = `Basic ${Buffer.from(`${fill(action.basic.username, values)}:${fill(action.basic.password, values)}`).toString('base64')}`;
  if (Object.values(headers).some((value) => /[^\t\x20-\x7e]/.test(value))) throw new Stop('a value cannot be sent as a header');
  let body: string | undefined;
  if (request.json !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(build(request.json, values)); }
  else if (request.form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(Object.entries(request.form).map(([key, template]) => [key, fill(template, values)]).filter(([, value]) => value !== '') as Array<[string, string]>).toString();
  }
  return { method: request.method, redirect: 'manual', headers, ...(body !== undefined && request.method !== 'GET' ? { body } : {}) };
}

/** Send every request of the action. Classifies the result; never throws. */
export async function attemptConnector(connector: Connector, connection: Record<string, string> | string, action: FormAction, stored: string, timeoutMs: number): Promise<AttemptOutcome> {
  const deadline = Date.now() + timeoutMs;
  if (typeof connection === 'string') return { kind: 'failed', error: connection };
  const payload = JSON.parse(stored) as Payload;
  const config = action.config ?? {};
  const values: Values = { ...connection, form_id: payload.form_id, submission_id: payload.submission_id, submitted_at: payload.submitted_at };
  for (const field of connector.form_action!.fields) {
    const raw = config[field.key];
    if (field.type === 'form_field') values[field.key] = payload.data[String(raw ?? '')] ?? '';
    else if (field.type === 'list') values[field.key] = entries(raw);
    else if (field.type === 'boolean') values[field.key] = raw === true;
    else if (field.type === 'field_map') {
      const map = pairs(field, raw);
      values[field.key] = Object.fromEntries((typeof map === 'string' ? [] : map).filter(([, name]) => payload.data[name]).map(([key, name]) => [key, payload.data[name]]));
    } else values[field.key] = typeof raw === 'string' ? raw : '';
  }
  const policy: OutboundPolicy = { label: connector.name, timeoutMs, maxBytes: 64 * 1024 };
  let status = 0;
  for (const request of connector.form_action!.requests) {
    if (request.when && (isEmpty(values[request.when]) || values[request.when] === false)) continue;
    let url: URL; let init: RequestInit;
    try {
      url = buildUrl(request.url, values, connector.form_action!.hosts);
      init = requestInit(request, connector, values);
    } catch (error) { return { kind: 'failed', error: `${connector.name} was not called: ${error instanceof Stop ? error.message : 'the description could not be used'}` }; }
    if (deadline - Date.now() <= 0) return { kind: 'retry', error: `${connector.name} did not answer in time` };
    try {
      const response = await safeFetch(url, init, { ...policy, timeoutMs: Math.max(1, deadline - Date.now()) });
      status = response.status;
      if (response.ok || request.accept?.includes(status)) {
        if (!request.save) { void response.body?.cancel().catch(() => {}); continue; }
        const body: unknown = await response.json().catch(() => null);
        for (const [key, path] of Object.entries(request.save)) {
          const found = at(body, path);
          if ((typeof found === 'string' && found.length <= 200) || typeof found === 'number') values[key] = found;
        }
        continue;
      }
      const title = connector.form_action!.error ? redact(await response.json().then((body: unknown) => at(body, connector.form_action!.error!)).catch(() => ''), payload, Object.values(connection)) : '';
      const retryable = status >= 500 || status === 408 || status === 429;
      return { kind: retryable ? 'retry' : 'failed', status, error: `${connector.name} responded with HTTP ${status}${title ? ` (${title})` : ''}` };
    } catch {
      return { kind: 'retry', error: `${connector.name} could not be reached` };
    }
  }
  return { kind: 'delivered', status: status || 200 };
}
