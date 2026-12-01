// Fixed-window rate limiter in the document store.
//
// Workers run many isolates, so a counter in memory would limit nothing. Each
// key is one document, consumed with compare-and-replace: concurrent requests
// cannot both take the last slot. Only a hash of the key is stored. Pass
// `scope` (an organization or site path) to keep the counter in that object
// instead of the global one. A counter carries its window end as `delete_at`,
// so its store object removes it once the window is over. Storage failure
// fails closed.

import { createHash } from 'node:crypto';
import { getStore } from './datastore';
import { authClientAddress } from './auth-request';

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

export interface RateLimitOptions {
  /** Document path the counters live under, e.g. `organizations/<org>`. Default: the global object. */
  scope?: string;
}

const COLLECTION = 'rate_limits';
const ATTEMPTS = 8;
const FAILED_RETRY_MS = 5_000;

export function rateLimitPath(key: string, options: RateLimitOptions = {}): string {
  const scope = options.scope?.replace(/\/+$/, '');
  return `${scope ? `${scope}/` : ''}${COLLECTION}/${createHash('sha256').update(key).digest('hex')}`;
}

export async function rateLimit(key: string, limit: number, windowMs: number, options: RateLimitOptions = {}): Promise<RateLimitResult> {
  const path = rateLimitPath(key, options);
  try {
    const store = getStore();
    for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
      const now = Date.now();
      const current = await store.getDoc<{ count: number; reset_at: number }>(path);
      const active = !!current && current.reset_at > now;
      if (active && current!.count >= limit) return { allowed: false, remaining: 0, resetAt: current!.reset_at };
      const resetAt = active ? current!.reset_at : now + windowMs;
      const next = { count: active ? current!.count + 1 : 1, reset_at: resetAt, delete_at: resetAt };
      if (await store.compareAndReplaceDoc(path, current, next)) {
        return { allowed: true, remaining: Math.max(0, limit - next.count), resetAt: next.reset_at };
      }
    }
    throw new Error('Rate limit storage is contended');
  } catch (error) {
    console.warn(JSON.stringify({ event: 'rate_limit_unavailable', error: error instanceof Error ? error.message : 'unknown' }));
    return { allowed: false, remaining: 0, resetAt: Date.now() + FAILED_RETRY_MS };
  }
}

/**
 * The caller's address.
 *
 * The leftmost X-Forwarded-For entry (and X-Real-IP) is whatever the client
 * sent, so trusting it lets every request pick a fresh rate-limit bucket.
 * This uses the deployment's trusted proxy hop count (AUTH_TRUST_PROXY_HOPS,
 * see authClientAddress): the address the outermost trusted proxy appended.
 * Without configured hops it falls back to the adapter's socket address,
 * which behind an unconfigured proxy is shared by all visitors.
 */
export function clientAddress(headers: Headers, socketAddress?: string): string {
  return authClientAddress({ headers } as Request, socketAddress || 'unknown');
}

/**
 * The caller's rate-limit identity: clientAddress with IPv6 grouped by /64.
 * One subscriber usually holds a whole /64, so per-address IPv6 keys would
 * give a single client billions of buckets. Use clientAddress where the
 * actual address is needed.
 */
export function clientIp(headers: Headers, socketAddress?: string): string {
  return rateLimitAddress(clientAddress(headers, socketAddress));
}

/**
 * IPv4 unchanged, IPv4-mapped IPv6 as IPv4, other IPv6 as its /64 prefix
 * (`2001:db8:1:2::/64`). Anything unparseable is returned as given.
 */
export function rateLimitAddress(address: string): string {
  const hextets = parseIpv6(address);
  if (!hextets) return address;
  if (hextets.slice(0, 5).every((h) => h === 0) && hextets[5] === 0xffff)
    return [hextets[6]! >> 8, hextets[6]! & 0xff, hextets[7]! >> 8, hextets[7]! & 0xff].join('.');
  return `${hextets.slice(0, 4).map((h) => h.toString(16)).join(':')}::/64`;
}

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

/** Eight 16-bit groups, or null when `value` is not an IPv6 address. Accepts brackets, a zone and a dotted IPv4 tail. */
function parseIpv6(value: string): number[] | null {
  let text = value.trim();
  if (text.startsWith('[') && text.endsWith(']')) text = text.slice(1, -1);
  text = text.replace(/%[^%]*$/, '');
  if (!text.includes(':') || text.length > 45) return null;
  let tail: number[] = [];
  const lastColon = text.lastIndexOf(':');
  const last = text.slice(lastColon + 1);
  if (last.includes('.')) {
    if (!IPV4.test(last)) return null;
    const octets = last.split('.').map(Number);
    tail = [(octets[0]! << 8) | octets[1]!, (octets[2]! << 8) | octets[3]!];
    // Keep a `::` that ends right before the dotted part ("::ffff:" → "::ffff", "64:ff9b::" stays).
    text = text[lastColon - 1] === ':' ? text.slice(0, lastColon + 1) : text.slice(0, lastColon);
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const groups = (part: string) => (part === '' ? [] : part.split(':'));
  const head = groups(halves[0]!);
  const rest = halves.length === 2 ? groups(halves[1]!) : [];
  if ([...head, ...rest].some((g) => !/^[0-9a-fA-F]{1,4}$/.test(g))) return null;
  const known = head.length + rest.length + tail.length;
  if (halves.length === 1 ? known !== 8 : known > 7) return null;
  const hex = (g: string) => parseInt(g, 16);
  return [...head.map(hex), ...new Array(8 - known).fill(0), ...rest.map(hex), ...tail];
}
