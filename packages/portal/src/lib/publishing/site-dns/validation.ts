// Server-side validation of DNS record input, mirroring Cloudflare's rules so
// people get a precise message before the provider is asked. Pure: no store,
// no network. The result is the exact Cloudflare request body.

import { domainToASCII } from 'node:url';
import {
  isSiteDnsRecordType, parseIpv4, parseIpv6, isPublicIpAddress, SITE_DNS_PROXIABLE_TYPES,
  type SiteDnsCaaData, type SiteDnsRecordType, type SiteDnsSrvData,
} from '@typeroll/shared';
import { SiteDnsError } from './errors';

/** The body sent to Cloudflare's dns_records API. */
export interface CloudflareRecordBody {
  type: SiteDnsRecordType;
  name: string;
  content?: string;
  ttl: number;
  proxied?: boolean;
  priority?: number;
  data?: SiteDnsSrvData | SiteDnsCaaData;
  comment?: string;
}

const INPUT_KEYS = new Set(['type', 'name', 'content', 'priority', 'data', 'ttl', 'proxied', 'comment']);
/** The addresses Typeroll writes as redirect placeholders. Never created by hand. */
export const REDIRECT_PLACEHOLDER_A = '192.0.2.1';
const PLACEHOLDER_AAAA = parseIpv6('100::')!.join(',');
export const TXT_MAX = 2048;
export const COMMENT_MAX = 100;
export const TTL_MIN = 60;
export const TTL_MAX = 86400;

function invalid(message: string, field: string): never {
  throw new SiteDnsError(message, 400, 'dns_record_invalid', { field });
}

const LABEL = /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9_])?)$/;

function asciiName(value: string): string {
  // Only labels with non-ASCII characters go through IDNA; underscores and
  // wildcards are not host code points and must stay as they are.
  return value.split('.').map(label => /^[\x00-\x7f]*$/.test(label) ? label : domainToASCII(label) || label).join('.');
}

/**
 * The fully qualified record name for `input` inside `zone`. Accepts `@`,
 * a relative name or a name ending in the zone. A name outside the zone is
 * refused.
 */
export function recordFqdn(input: unknown, zone: string): string {
  if (typeof input !== 'string') invalid('Enter a name, for example @ for the domain itself or mail for mail.example.com.', 'name');
  let name = input.trim().toLowerCase().replace(/\.$/, '');
  if (name === '' || name === '@') return zone;
  name = asciiName(name);
  const fqdn = name === zone || name.endsWith(`.${zone}`) ? name : `${name}.${zone}`;
  if (fqdn.length > 253) invalid('The name is too long (at most 253 characters).', 'name');
  const labels = fqdn.split('.');
  labels.forEach((label, index) => {
    if (label === '*' && index === 0) return;
    if (!LABEL.test(label)) invalid(`“${label}” is not a valid part of a DNS name. Use letters, digits, hyphens and underscores; a * may only stand first.`, 'name');
  });
  return fqdn;
}

/** The name relative to the zone, `@` for the apex. */
export function relativeName(fqdn: string, zone: string): string {
  if (fqdn === zone) return '@';
  return fqdn.endsWith(`.${zone}`) ? fqdn.slice(0, -(zone.length + 1)) : fqdn;
}

function hostTarget(value: unknown, field: string, options: { allowRoot?: boolean } = {}): string {
  if (typeof value !== 'string' || !value.trim()) invalid('Enter a host name, for example mail.example.com.', field);
  const host = asciiName(value.trim().toLowerCase().replace(/\.$/, ''));
  if (options.allowRoot && (host === '' || value.trim() === '.')) return '.';
  const labels = host.split('.');
  if (host.length > 253 || labels.length < 2 || labels.some(label => !LABEL.test(label))) {
    invalid('Enter a valid host name, for example mail.example.com, without https:// or a path.', field);
  }
  return host;
}

function integer(value: unknown, field: string, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) invalid(`${label} must be a whole number from ${min} to ${max}.`, field);
  return value;
}

/**
 * Validate input for one record. `zone` is the zone name; `existing`, for a
 * change, keeps the record type (Cloudflare keeps it too).
 */
export function validateRecordInput(body: unknown, zone: string, existing?: { type: string }): CloudflareRecordBody {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid('Send the record as a JSON object.', 'body');
  const input = body as Record<string, unknown>;
  for (const key of Object.keys(input)) {
    if (key === 'record_version') continue;
    if (!INPUT_KEYS.has(key)) invalid(`Unknown field “${key}”. Zones and accounts are never chosen by the request.`, key);
  }
  if (!isSiteDnsRecordType(input.type)) invalid('Choose a record type: A, AAAA, CNAME, TXT, MX, SRV or CAA.', 'type');
  const type = input.type;
  if (existing && existing.type !== type) invalid('A record keeps its type. Delete it and add a new one instead.', 'type');
  const name = recordFqdn(input.name, zone);
  const proxiable = SITE_DNS_PROXIABLE_TYPES.includes(type);
  if (input.proxied !== undefined && typeof input.proxied !== 'boolean') invalid('Proxied is either on or off.', 'proxied');
  const proxied = proxiable ? input.proxied === true : false;
  if (!proxiable && input.proxied === true) invalid(`${type} records cannot be proxied through Cloudflare.`, 'proxied');
  if (name.startsWith('*.') && type === 'SRV') invalid('SRV records cannot use a wildcard name.', 'name');

  let ttl = 1;
  if (input.ttl !== undefined && input.ttl !== 1) ttl = integer(input.ttl, 'ttl', TTL_MIN, TTL_MAX, 'TTL (seconds)');
  // Cloudflare answers proxied names itself, so their TTL is always automatic.
  if (proxied) ttl = 1;

  let comment: string | undefined;
  if (input.comment !== undefined && input.comment !== null && input.comment !== '') {
    if (typeof input.comment !== 'string' || input.comment.length > COMMENT_MAX || /[\x00-\x1f\x7f]/.test(input.comment)) invalid(`A note is plain text of at most ${COMMENT_MAX} characters.`, 'comment');
    if (/^\s*typeroll/i.test(input.comment)) invalid('Notes starting with “Typeroll” are reserved for records Typeroll manages.', 'comment');
    comment = input.comment.trim();
  }

  const out: CloudflareRecordBody = { type, name, ttl, ...(proxiable ? { proxied } : {}), ...(comment ? { comment } : {}) };
  const content = typeof input.content === 'string' ? input.content.trim() : input.content;
  switch (type) {
    case 'A': {
      const parts = typeof content === 'string' ? parseIpv4(content) : null;
      if (!parts) invalid('Enter an IPv4 address such as 203.0.113.10.', 'content');
      const address = parts.join('.');
      if (address === REDIRECT_PLACEHOLDER_A) invalid('192.0.2.1 is reserved for Typeroll’s redirect records.', 'content');
      if (proxied && !isPublicIpAddress(address)) invalid('Only public addresses can be proxied through Cloudflare. Turn proxying off or use a public address.', 'proxied');
      out.content = address;
      break;
    }
    case 'AAAA': {
      const address = typeof content === 'string' ? content.toLowerCase() : '';
      const parts = parseIpv6(address);
      if (!parts) invalid('Enter an IPv6 address such as 2001:db8::10.', 'content');
      if (parts.join(',') === PLACEHOLDER_AAAA) invalid('100:: is reserved for Typeroll’s redirect records.', 'content');
      if (proxied && !isPublicIpAddress(address)) invalid('Only public addresses can be proxied through Cloudflare. Turn proxying off or use a public address.', 'proxied');
      out.content = address;
      break;
    }
    case 'CNAME': {
      const target = hostTarget(content, 'content');
      if (target === name) invalid('A CNAME cannot point at its own name.', 'content');
      out.content = target;
      break;
    }
    case 'MX': {
      out.content = hostTarget(content, 'content', { allowRoot: true });
      out.priority = integer(input.priority, 'priority', 0, 65535, 'Priority');
      break;
    }
    case 'TXT': {
      if (typeof content !== 'string' || !content) invalid('Enter the text value, for example v=spf1 include:_spf.example.net ~all.', 'content');
      if (content.length > TXT_MAX) invalid(`A TXT value can have at most ${TXT_MAX} characters.`, 'content');
      if (/[\x00-\x08\x0a-\x1f\x7f]/.test(content)) invalid('A TXT value cannot contain line breaks or control characters.', 'content');
      out.content = content;
      break;
    }
    case 'SRV': {
      const labels = name.split('.');
      if (labels.length < 3 || !/^_[a-z0-9-]+$/.test(labels[0]) || !/^_(?:tcp|udp|tls|sctp)$/.test(labels[1])) {
        invalid('An SRV name starts with the service and protocol, for example _sip._tcp or _sip._tcp.office.', 'name');
      }
      const data = (input.data ?? {}) as Record<string, unknown>;
      if (typeof data !== 'object' || Array.isArray(data)) invalid('Enter priority, weight, port and target.', 'data');
      out.data = {
        priority: integer(data.priority, 'data.priority', 0, 65535, 'Priority'),
        weight: integer(data.weight, 'data.weight', 0, 65535, 'Weight'),
        port: integer(data.port, 'data.port', 0, 65535, 'Port'),
        target: hostTarget(data.target, 'data.target', { allowRoot: true }),
      };
      break;
    }
    case 'CAA': {
      const data = (input.data ?? {}) as Record<string, unknown>;
      if (typeof data !== 'object' || Array.isArray(data)) invalid('Enter flags, tag and value.', 'data');
      const flags = data.flags === undefined ? 0 : integer(data.flags, 'data.flags', 0, 255, 'Flags');
      if (data.tag !== 'issue' && data.tag !== 'issuewild' && data.tag !== 'iodef') invalid('The CAA tag is issue, issuewild or iodef.', 'data.tag');
      if (typeof data.value !== 'string' || !data.value.trim() || data.value.length > 255 || /[\x00-\x1f\x7f"]/.test(data.value)) invalid('Enter the CAA value, for example letsencrypt.org.', 'data.value');
      const value = data.value.trim();
      if (data.tag === 'iodef' && !/^(?:mailto:[^\s@]+@[^\s@]+|https?:\/\/\S+)$/i.test(value)) invalid('An iodef value is a mailto: or https: address.', 'data.value');
      out.data = { flags, tag: data.tag, value };
      break;
    }
  }
  return out;
}
