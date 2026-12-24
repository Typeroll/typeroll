import { ProviderError } from '../../lib/publishing/providers.mjs';
import { beforeEach, expect, it, vi } from 'vitest';
import { listOrganizationPublishingZones, setupOrganizationDomains } from '../../lib/publishing/organization-domain-setup';
import { getOrganizationDomains, saveOrganizationDomains } from '../../lib/publishing/domain-config';
import { ConnectionError, getConnection, connectionSummary, openCredentials } from '../../lib/publishing/connections';
import { cloudflareClient } from '../../lib/publishing/cloudflare-oauth';
import { preparePublicMediaDomains } from '../../lib/publishing/media-domain';
import { requestOrganizationMediaMigration } from '../../lib/publishing/media-migration';
import { getOrganizationDomainStatus } from '../../lib/publishing/organization-domain-status';
vi.mock('../../lib/publishing/domain-config', async original => ({ ...await original<any>(), getOrganizationDomains: vi.fn(), saveOrganizationDomains: vi.fn() }));
vi.mock('../../lib/publishing/connections', async original => ({ ...await original<any>(), getConnection: vi.fn(), connectionSummary: vi.fn(), openCredentials: vi.fn() }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({ cloudflareClient: vi.fn() }));
vi.mock('../../lib/publishing/media-domain', () => ({ preparePublicMediaDomains: vi.fn() }));
vi.mock('../../lib/publishing/media-migration', () => ({ requestOrganizationMediaMigration: vi.fn() }));
vi.mock('../../lib/publishing/organization-domain-status', () => ({ getOrganizationDomainStatus: vi.fn() }));
const provider = vi.fn();
const zone = { id: 'a'.repeat(32), name: 'example.com', status: 'active', type: 'full', account: { id: 'account' } };
const input = { revision: 'original', zone_id: zone.id, media_subdomain: 'Media', sites_subdomain: 'sites' };
const settings = { revision: 'original', default_domain: null, sites_domain: null, media_host: null, dns_mode: 'external' as const, verified_at: null };
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(getOrganizationDomains).mockResolvedValue(settings);
  vi.mocked(getConnection).mockResolvedValue({ revision: 'connection', status: 'connected', cloudflare: { account_id: 'account', account_name: 'Example', public_bucket: 'public-media' } } as any);
  vi.mocked(connectionSummary).mockReturnValue({ media_ready: true } as any);
  vi.mocked(cloudflareClient).mockResolvedValue(provider as any);
  vi.mocked(getOrganizationDomainStatus).mockResolvedValue({ ...settings, revision: 'saved', domain_status: { state: 'pending' } } as any);
  provider.mockImplementation(async route => route === `/zones/${zone.id}` ? zone : route.includes('dns_records?') ? [] : null);
});
it('uses the connected account, normalizes labels and attaches R2 without queuing site work', async () => {
  const result = await setupOrganizationDomains('org', input);
  expect(saveOrganizationDomains).toHaveBeenCalledWith('org', { revision: 'original', sites_domain: 'sites.example.com', media_host: 'media.example.com', dns_mode: 'automatic' }, { prepareMediaDomain: false });
  expect(preparePublicMediaDomains).toHaveBeenCalledWith('org', expect.objectContaining({ account_id: 'account', public_bucket: 'public-media', media_host: 'media.example.com', site_prefix: '', entries: [] }));
  expect(requestOrganizationMediaMigration).not.toHaveBeenCalled();
  expect(result).toMatchObject({ revision: 'saved', setup_error: null, domain_status: { state: 'pending' } });
});
it.each([
  ['wrong account', { ...zone, account: { id: 'other' } }, 'domain_account_mismatch'],
  ['pending zone', { ...zone, status: 'pending' }, 'domain_zone_pending'],
  ['external DNS', { ...zone, type: 'partial' }, 'domain_external_dns'],
])('rejects %s before saving or attaching a hostname', async (_label, selected, code) => {
  provider.mockResolvedValue(selected);
  await expect(setupOrganizationDomains('org', input)).rejects.toMatchObject({ code });
  expect(saveOrganizationDomains).not.toHaveBeenCalled();
  expect(preparePublicMediaDomains).not.toHaveBeenCalled();
});
it.each(['A', 'AAAA', 'CNAME', 'NS'])('preserves an existing %s destination', async type => {
  provider.mockImplementation(async route => route === `/zones/${zone.id}` ? zone : route.includes('dns_records?') ? [{ type }] : null);
  await expect(setupOrganizationDomains('org', input)).rejects.toMatchObject({ code: 'media_domain_cutover_required' });
  expect(saveOrganizationDomains).not.toHaveBeenCalled();
});
it('reuses the same enabled R2 domain without treating its existing DNS as a conflict', async () => {
  provider.mockImplementation(async route => route === `/zones/${zone.id}` ? zone : { enabled: true, zoneId: zone.id });
  await setupOrganizationDomains('org', input);
  expect(provider.mock.calls.some(([route]) => route.includes('dns_records'))).toBe(false);
  expect(preparePublicMediaDomains).toHaveBeenCalledOnce();
  expect(requestOrganizationMediaMigration).not.toHaveBeenCalled();
});
it('rejects stale revisions and invalid labels before provider calls', async () => {
  await expect(setupOrganizationDomains('org', { ...input, revision: 'stale' })).rejects.toMatchObject({ code: 'domain_revision_conflict' });
  for (const label of ['media.example.com', 'https://media', '-media', '', 'm'.repeat(64)]) {
    await expect(setupOrganizationDomains('org', { ...input, media_subdomain: label })).rejects.toMatchObject({ code: 'invalid_subdomain' });
  }
  expect(provider).not.toHaveBeenCalled();
});
it('enforces the shared media-use guard before attaching a replacement host', async () => {
  vi.mocked(getOrganizationDomains).mockResolvedValue({ ...settings, media_host: 'old.example.com' });
  vi.mocked(saveOrganizationDomains).mockRejectedValue(new ConnectionError('Existing media must remain available.', 409, 'domain_migration_required'));
  await expect(setupOrganizationDomains('org', input)).rejects.toMatchObject({ code: 'domain_migration_required' });
  expect(preparePublicMediaDomains).not.toHaveBeenCalled();
  expect(requestOrganizationMediaMigration).not.toHaveBeenCalled();
});
it('returns the saved revision and a precise retry instruction after a denied write', async () => {
  vi.mocked(preparePublicMediaDomains).mockRejectedValue(new ProviderError('Cloudflare', 403));
  const result = await setupOrganizationDomains('org', input);
  expect(result.revision).toBe('saved');
  // The connection in these tests was made with an API token: the token gets the permissions, there is nothing to approve.
  expect(result.setup_error).toContain('Add the zone permissions Zone: Read, DNS: Edit, Cache Purge: Purge, Single Redirect: Edit to the API token');
  expect(result.setup_error).toContain('Then select Configure domains again.');
  expect(result.setup_error).not.toContain('Allow domain access');
  expect(result.setup_error).not.toContain('provider detail');
  expect(requestOrganizationMediaMigration).not.toHaveBeenCalled();
});
it('lists all pages but excludes domains belonging to other accounts', async () => {
  provider.mockImplementation(async route => route.includes('page=1&') ? Array.from({ length: 50 }, (_, i) => ({ ...zone, id: String(i) })) : [{ ...zone, id: 'last' }, { ...zone, account: { id: 'other' } }]);
  const result = await listOrganizationPublishingZones('org');
  expect(result.zones).toHaveLength(51);
  expect(result.zones.at(-1)?.id).toBe('last');
  expect(provider.mock.calls.every(([route]) => route.includes('account.id=account'))).toBe(true);
  expect(JSON.stringify(result)).not.toContain('other');
});
it('explains denied Zone Read permission without provider details', async () => {
  provider.mockRejectedValue(new ProviderError('Cloudflare', 403));
  vi.mocked(getConnection).mockResolvedValue({ revision: 'connection', status: 'connected', auth_method: 'oauth', encrypted_credentials: 'synthetic-envelope', cloudflare: { account_id: 'account', account_name: 'Example' } } as any);
  vi.mocked(openCredentials).mockReturnValue({ oauth: { scope: 'zone.read dns.read dns.write' } });
  await expect(listOrganizationPublishingZones('org')).rejects.toMatchObject({ code: 'domain_access_required', message: expect.stringContaining('Allow domain access'), details: { auth_method: 'oauth' } });
});

it('tells a connection made with an API token which zone permissions the token lacks, not to approve access', async () => {
  provider.mockRejectedValue(new ProviderError('Cloudflare', 403));
  const error = await listOrganizationPublishingZones('org').catch(error => error);
  expect(error).toMatchObject({ status: 403, code: 'domain_access_required',
    details: { auth_method: 'api_token', sign_in_available: false, token_permissions: ['Zone: Read', 'DNS: Edit', 'Cache Purge: Purge', 'Single Redirect: Edit'] } });
  expect(error.message).toContain('Add the zone permissions Zone: Read, DNS: Edit, Cache Purge: Purge, Single Redirect: Edit to the API token in Cloudflare');
  expect(error.message).toContain('Rotate API and R2 keys');
  expect(error.message).not.toContain('Allow domain access');
  // The same refusal when the chosen domain cannot be read during setup.
  await expect(setupOrganizationDomains('org', input)).rejects.toMatchObject({ code: 'domain_access_required', details: { auth_method: 'api_token' } });
});

it('requests additional approval only when the saved OAuth grant lacks domain permissions', async () => {
  vi.mocked(getConnection).mockResolvedValue({ revision: 'connection', status: 'connected', auth_method: 'oauth', encrypted_credentials: 'synthetic-envelope', cloudflare: { account_id: 'account', account_name: 'Example' } } as any);
  vi.mocked(openCredentials).mockReturnValue({ oauth: { scope: 'account-settings.read workers-r2.read' } });
  expect(await listOrganizationPublishingZones('org')).toMatchObject({ zones: [], domain_access: 'approval_required' });
  expect(provider).not.toHaveBeenCalled();
  vi.mocked(openCredentials).mockReturnValue({ oauth: { scope: 'zone.read dns.read dns.write' } });
  provider.mockResolvedValue([]);
  expect(await listOrganizationPublishingZones('org')).toMatchObject({ zones: [], domain_access: 'granted' });
  expect(provider).toHaveBeenCalledOnce();
});

it('allows the shared guard to authorize replacement of an unused saved hostname', async () => {
  vi.mocked(getOrganizationDomains).mockResolvedValue({ ...settings, media_host: 'old.example.com' });
  await expect(setupOrganizationDomains('org', input)).resolves.toMatchObject({ setup_error: null });
  expect(saveOrganizationDomains).toHaveBeenCalledWith('org', expect.objectContaining({ media_host: 'media.example.com' }), { prepareMediaDomain: false });
  expect(preparePublicMediaDomains).toHaveBeenCalled();
});
