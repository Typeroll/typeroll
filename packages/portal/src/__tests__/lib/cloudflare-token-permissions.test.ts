// The API token permission list is the documented counterpart of the OAuth scopes Connect Cloudflare requests:
// every scope has a token permission, and the texts that name a token permission use the names of the list.
import { expect, it } from 'vitest';
import { CLOUDFLARE_BUILD_SCOPES, CLOUDFLARE_MEDIA_SCOPES, CLOUDFLARE_ONBOARDING_OPTIONAL_SCOPES, CLOUDFLARE_OPTIONAL_DNS_SCOPES, CLOUDFLARE_SCOPES } from '../../lib/publishing/cloudflare-config';
import { CLOUDFLARE_CAPABILITIES } from '../../lib/publishing/cloudflare-capabilities';
import { CLOUDFLARE_PERMISSION_LABELS } from '../../lib/publishing/cloudflare-permission-issue';
import { CLOUDFLARE_TOKEN_PERMISSIONS, DOMAIN_TOKEN_PERMISSION_LABELS, DOMAIN_TOKEN_PERMISSION_STEP, tokenPermissionLabel, tokenPermissions } from '../../lib/publishing/cloudflare-token-permissions';

it('has a token permission for every OAuth scope Typeroll requests', () => {
  const requested = new Set([...CLOUDFLARE_SCOPES, ...CLOUDFLARE_MEDIA_SCOPES, ...CLOUDFLARE_BUILD_SCOPES, ...CLOUDFLARE_OPTIONAL_DNS_SCOPES, ...CLOUDFLARE_ONBOARDING_OPTIONAL_SCOPES]);
  requested.delete('offline_access'); // The OAuth refresh grant; a token has no counterpart.
  const listed = new Set(CLOUDFLARE_TOKEN_PERMISSIONS.flatMap(permission => permission.scopes));
  expect([...requested].filter(scope => !listed.has(scope))).toEqual([]);
  expect([...listed].filter(scope => !requested.has(scope))).toEqual([]);
});

it('names the four account permissions of every connection and the zone permissions of domains', () => {
  expect(tokenPermissions('required').map(tokenPermissionLabel)).toEqual(['Cloudflare Pages: Edit', 'Account Settings: Read', 'Workers R2 Storage: Edit', 'Workers Scripts: Edit']);
  expect(tokenPermissions('required').every(permission => permission.level === 'account')).toBe(true);
  expect(DOMAIN_TOKEN_PERMISSION_LABELS).toEqual(['Zone: Read', 'DNS: Edit', 'Cache Purge: Purge', 'Single Redirect: Edit']);
  expect(tokenPermissions('domains').every(permission => permission.level === 'zone')).toBe(true);
  expect(DOMAIN_TOKEN_PERMISSION_STEP).toContain('Zone: Read, DNS: Edit, Cache Purge: Purge, Single Redirect: Edit');
  expect(DOMAIN_TOKEN_PERMISSION_STEP).toContain('Rotate API and R2 keys');
});

it('uses the names the capability and permission messages already give a token', () => {
  const arrows = new Set(CLOUDFLARE_TOKEN_PERMISSIONS.map(permission => `${permission.level === 'zone' ? 'Zone' : 'Account'} → ${permission.name} → ${permission.access}`));
  for (const capability of Object.values(CLOUDFLARE_CAPABILITIES)) for (const named of capability.token_permission.split(' and ')) expect(arrows).toContain(named);
  const labels = CLOUDFLARE_TOKEN_PERMISSIONS.map(tokenPermissionLabel);
  for (const label of Object.values(CLOUDFLARE_PERMISSION_LABELS)) expect(labels).toContain(label);
});
