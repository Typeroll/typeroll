// What a Cloudflare API token needs for a connection made with API keys, and
// what each permission is for. One list for the API-key form, the errors that
// name a missing permission and the documentation table.
//
// `scopes` are the OAuth scopes Connect Cloudflare requests for the same thing
// (cloudflare-config.ts), which is how the list is kept complete: a test fails
// when a scope Typeroll requests has no entry here.
//
// Browser-safe: no Node imports.

import { words, type Words } from '../../i18n/model-words';
import { TOKEN_ENGLISH } from '../../i18n/shared/token';

export type CloudflareTokenPermissionLevel = 'account' | 'zone';
/**
 * required: every connection, checked or used from the first publication.
 * domains: a Site address, media address or own domain in a zone of the account with automatic DNS.
 * optional: one feature; the product names it when Cloudflare denies it.
 */
export type CloudflareTokenPermissionNeed = 'required' | 'domains' | 'optional';

export interface CloudflareTokenPermission {
  level: CloudflareTokenPermissionLevel;
  /** The permission as the Cloudflare dashboard names it when creating a custom token. */
  name: string;
  access: 'Read' | 'Edit' | 'Purge';
  need: CloudflareTokenPermissionNeed;
  purpose: string;
  scopes: string[];
}

export const CLOUDFLARE_TOKEN_PERMISSIONS: CloudflareTokenPermission[] = [
  { level: 'account', name: 'Cloudflare Pages', access: 'Edit', need: 'required', scopes: ['page.read', 'page.write'],
    purpose: 'Create each Site’s Pages project, publish to it and attach its addresses' },
  { level: 'account', name: 'Account Settings', access: 'Read', need: 'required', scopes: ['account-settings.read'],
    purpose: 'Check that the token reaches the account' },
  { level: 'account', name: 'Workers R2 Storage', access: 'Edit', need: 'required', scopes: ['workers-r2.read', 'workers-r2.write'],
    purpose: 'Media buckets and the media address attached to them' },
  { level: 'account', name: 'Workers Scripts', access: 'Edit', need: 'required', scopes: ['workers-scripts.read', 'workers-scripts.write'],
    purpose: 'The media upload service and the setup of a build engine' },
  { level: 'zone', name: 'Zone', access: 'Read', need: 'domains', scopes: ['zone.read'],
    purpose: 'List your domains and find the domain an address belongs to' },
  { level: 'zone', name: 'DNS', access: 'Edit', need: 'domains', scopes: ['dns.read', 'dns.write'],
    purpose: 'Create and switch the DNS records of site addresses, the media address and redirect hosts' },
  { level: 'zone', name: 'Cache Purge', access: 'Purge', need: 'domains', scopes: ['cache.purge'],
    purpose: 'Remove replaced and deleted pages from Cloudflare’s cache after a publication' },
  { level: 'zone', name: 'Single Redirect', access: 'Edit', need: 'domains', scopes: ['dynamic-redirect.read', 'dynamic-redirect.write'],
    purpose: 'Redirect www and previous addresses to the website address' },
  { level: 'zone', name: 'Config Rules', access: 'Edit', need: 'optional', scopes: ['config-settings.read', 'config-settings.write'],
    purpose: 'Send HTML compressed on a Site’s own domain' },
  { level: 'zone', name: 'Transform Rules', access: 'Edit', need: 'optional', scopes: ['zone-transform-rules.read', 'zone-transform-rules.write'],
    purpose: 'A media address of its own for one Site' },
  { level: 'account', name: 'Workers CI', access: 'Edit', need: 'optional', scopes: ['workers-ci.read', 'workers-ci.write'],
    purpose: 'Shared builds on Cloudflare (Workers Builds); not needed with GitHub Actions' },
  { level: 'account', name: 'Bulk URL Redirects', access: 'Edit', need: 'optional', scopes: ['mass-url-redirects.read', 'mass-url-redirects.write'],
    purpose: 'Redirects beyond what a Pages project holds, together with Account Filter Lists' },
  { level: 'account', name: 'Account Filter Lists', access: 'Edit', need: 'optional', scopes: ['account-rule-lists.read', 'account-rule-lists.write'],
    purpose: 'The list those redirects are kept in' },
  { level: 'account', name: 'Account Settings', access: 'Edit', need: 'optional', scopes: ['account-settings.write'],
    purpose: 'Create a Site’s Web Analytics site when Analytics is enabled for it' },
  { level: 'account', name: 'Account Analytics', access: 'Read', need: 'optional', scopes: ['account-analytics.read'],
    purpose: 'Read Web Analytics reports for Insights' },
];

const PURPOSE_KEYS = new Map((Object.entries(TOKEN_ENGLISH) as Array<[keyof typeof TOKEN_ENGLISH, string]>).filter(([key]) => key.startsWith('org.shared.token.purpose.')).map(([key, text]) => [text, key]));

/**
 * What a permission is for, in the person's language. The permission's own name and level stay as the
 * Cloudflare dashboard writes them. A purpose without words (i18n/shared/token.ts) reads as written above.
 */
export function tokenPermissionPurpose(permission: Pick<CloudflareTokenPermission, 'purpose'>, t: Words<typeof TOKEN_ENGLISH> = words(TOKEN_ENGLISH)): string {
  const key = PURPOSE_KEYS.get(permission.purpose);
  return key ? t(key) : permission.purpose;
}

/** "Zone: Read", as the token forms and messages write a permission. */
export const tokenPermissionLabel = (permission: Pick<CloudflareTokenPermission, 'name' | 'access'>) => `${permission.name}: ${permission.access}`;

export const tokenPermissions = (need: CloudflareTokenPermissionNeed, level?: CloudflareTokenPermissionLevel) =>
  CLOUDFLARE_TOKEN_PERMISSIONS.filter(permission => permission.need === need && (!level || permission.level === level));

/** The zone permissions a token needs before Typeroll can list domains and manage their DNS. */
export const DOMAIN_TOKEN_PERMISSION_LABELS = tokenPermissions('domains').map(tokenPermissionLabel);

/**
 * What to do when Cloudflare denies domain access to a connection made with an API token. Editing a token in
 * Cloudflare keeps its value, so the saved connection uses the new permissions at once; only a new token is entered again.
 */
export const DOMAIN_TOKEN_PERMISSION_STEP = `Add the zone permissions ${DOMAIN_TOKEN_PERMISSION_LABELS.join(', ')} to the API token in Cloudflare (My Profile → API Tokens → edit the token, and include the domain under Zone Resources). `
  + 'If you create a new token instead, save it under Publishing → Cloudflare account → Rotate API and R2 keys.';
