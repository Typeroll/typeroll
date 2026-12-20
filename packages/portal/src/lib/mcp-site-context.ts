import { createHmac, timingSafeEqual } from 'node:crypto';

// The site_context an assistant gets from select_site and sends with every
// call. A language model copies it, so it is short and made of words it has
// already seen: `organization/site/version/expiry-check`. The long encoded
// form that older Cores issued was sometimes copied wrongly, and then every
// call of that conversation was refused.

export interface SelectedSite { organizationId: string; siteId: string; version: string }
type Refusal = 'malformed' | 'signature' | 'expired';

const TTL_SECONDS = 24 * 60 * 60;
const same = (given: string, expected: string) => {
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
};
/** Guards against mistakes and mixed-up conversations. Short is enough: the context grants nothing. */
const check = (body: string, credential: string) => createHmac('sha256', credential).update(`typeroll-site-context-v2:${body}`).digest('hex').slice(0, 12);
const legacySignature = (body: string, credential: string) => createHmac('sha256', credential).update(`typeroll-site-context-v1:${body}`).digest('base64url');

/** Not an authorization grant: live access is checked again on every request. */
export function issueSiteContext(site: SelectedSite, credential: string): string {
  const expires = (Math.floor(Date.now() / 1000) + TTL_SECONDS).toString(36);
  const body = `${[site.organizationId, site.siteId, site.version].map(encodeURIComponent).join('/')}/${expires}`;
  return `${body}-${check(body, credential)}`;
}

export function verifySiteContext(given: string, credential: string): SelectedSite | null {
  // Quotes, backticks and spaces around a copied value are not part of it.
  const token = given.slice(0, 2048).replace(/^[\s"'`]+|[\s"'`]+$/g, '');
  const result = token.includes('/') ? read(token, credential) : readLegacy(token, credential);
  if (typeof result !== 'string') return result;
  // Why, never what: this is the only trace of an assistant that cannot get past select_site.
  if (token) console.warn(JSON.stringify({ event: 'site_context_refused', reason: result, length: given.length }));
  return null;
}

function read(token: string, credential: string): SelectedSite | Refusal {
  const match = /^([^/]+)\/([^/]+)\/([^/]+)\/([0-9a-z]{1,10})-([0-9a-f]{12})$/.exec(token);
  if (!match) return 'malformed';
  if (!same(match[5]!, check(token.slice(0, -13), credential))) return 'signature';
  if (parseInt(match[4]!, 36) * 1000 <= Date.now()) return 'expired';
  const [organizationId, siteId, version] = match.slice(1, 4).map(decodeURIComponent) as [string, string, string];
  return { organizationId, siteId, version };
}

/** Issued by an older Core, and valid for at most a day after this one was deployed. */
function readLegacy(token: string, credential: string): SelectedSite | Refusal {
  const [body, mac, extra] = token.split('.');
  if (!body || !mac || extra) return 'malformed';
  if (!same(mac, legacySignature(body, credential))) return 'signature';
  try {
    const data = JSON.parse(Buffer.from(body, 'base64url').toString());
    if (typeof data.expires !== 'number' || data.expires <= Date.now()) return 'expired';
    if (![data.organizationId, data.siteId, data.version].every(value => typeof value === 'string' && value.length > 0)) return 'malformed';
    return { organizationId: data.organizationId, siteId: data.siteId, version: data.version };
  } catch { return 'malformed'; }
}
