import { expect, it, vi } from 'vitest';
import { preparePagesDomain, findPublishingZone } from '../../lib/publishing/domain-provider';

it('resolves the actual zone in the selected account instead of guessing a public suffix', async () => {
  const provider = vi.fn(async route => route.includes('name=example.co.uk') ? [{ id: 'zone', name: 'example.co.uk', account: { id: 'account' }, status: 'active' }] : []);
  expect((await findPublishingZone(provider, 'account', 'images.example.co.uk')).id).toBe('zone');
  expect(provider).toHaveBeenCalledTimes(2);
});

it('prepares external DNS instructions without writing DNS and uses the selected version branch', async () => {
  const provider = vi.fn(async () => ({ status: 'pending', validation_data: { method: 'txt', txt_name: '_validate.example.com', txt_value: 'validation-proof' } }));
  const result = await preparePagesDomain(provider, { accountId: 'account', project: 'project', branch: 'version-next', hostname: 'demo.example.com', dnsMode: 'external' });
  expect(provider).toHaveBeenCalledTimes(1);
  expect(result.requirements).toEqual([
    { phase: 'validation', type: 'TXT', name: '_validate.example.com', content: 'validation-proof', status: 'required' },
    { phase: 'traffic', type: 'CNAME', name: 'demo.example.com', content: 'version-next.project.pages.dev', proxied: true, status: 'required' },
  ]);
});

it('keeps existing traffic untouched while certificate validation is pending', async () => {
  const provider = vi.fn(async (route: string, _options?: { method?: string }) => {
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'www.example.com', account: { id: 'account' }, status: 'active' }];
    if (route.includes('/dns_records')) return [{ id: 'existing', type: 'A', content: '192.0.2.10' }];
    return { status: 'pending' };
  });
  const result = await preparePagesDomain(provider, { accountId: 'account', project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' });
  expect(result.action).toBe('complete_validation');
  expect(provider.mock.calls.every(call => call.length === 1 || !call[1]?.method)).toBe(true);
});

it('rejects a changed DNS fingerprint before any traffic write', async () => {
  const { applyPreparedTraffic, trafficFingerprint } = await import('../../lib/publishing/domain-provider');
  const provider = vi.fn(async () => [{ id: 'old', type: 'A', content: '192.0.2.20' }]);
  await expect(applyPreparedTraffic(provider, {
    hostname: 'www.example.com', provider_status: 'active', certificate_ready: true,
    zone_id: 'zone', action: 'approve_cutover',
    dns_fingerprint: trafficFingerprint([{ id: 'old', type: 'A', content: '192.0.2.10' }]),
    requirements: [{ phase: 'traffic', type: 'CNAME', name: 'www.example.com', content: 'project.pages.dev', status: 'required' }],
  })).rejects.toThrow('DNS changed');
  expect(provider).toHaveBeenCalledTimes(1);
});

it('changes one reviewed address atomically without deleting existing DNS', async () => {
  const { applyPreparedTraffic, trafficFingerprint } = await import('../../lib/publishing/domain-provider');
  const records = [{ id: 'old', type: 'A', content: '192.0.2.10' }];
  const provider = vi.fn(async (_route: string, _options?: unknown) => records);
  await applyPreparedTraffic(provider, {
    hostname: 'www.example.com', provider_status: 'active', certificate_ready: true,
    zone_id: 'zone', action: 'approve_cutover', dns_fingerprint: trafficFingerprint(records),
    requirements: [{ phase: 'traffic', type: 'CNAME', name: 'www.example.com', content: 'project.pages.dev', status: 'required' }],
  });
  expect(provider).toHaveBeenLastCalledWith('/zones/zone/dns_records/old', expect.objectContaining({ method: 'PATCH', body: expect.objectContaining({ type: 'CNAME', content: 'project.pages.dev' }) }));
});

it('reports the observed CNAME prevalidation conflict without changing existing traffic', async () => {
  let active = false;
  const provider = vi.fn(async (route: string, _options?: { method?: string }) => {
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', account: { id: 'account' }, status: 'active' }];
    if (route.includes('/dns_records')) return [{ id: 'existing', type: 'CNAME', content: 'old.example.net', proxied: true }];
    return { status: active ? 'active' : 'pending', validation_data: { method: 'http' }, verification_data: { error_message: 'CNAME record not set' } };
  });
  const input = { accountId: 'account', project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' as const };
  expect((await preparePagesDomain(provider, input)).validation_blocker).toMatchObject({ code: 'domain_prevalidation_unavailable' });
  expect(provider.mock.calls.every(call => !call[1]?.method)).toBe(true);
  active = true;
  expect((await preparePagesDomain(provider, input)).validation_blocker).toBeNull();
});

it('changes a record before validation only for an accepted window on one reviewed record', async () => {
  const { applyPreparedTraffic, trafficFingerprint } = await import('../../lib/publishing/domain-provider');
  const records = [{ id: 'kinsta', type: 'A', name: 'moveria.se', content: '203.0.113.7', proxied: false }];
  const provider = vi.fn(async (route: string, _options?: unknown) => route.includes('?') ? records : {});
  const approved = {
    hostname: 'moveria.se', provider_status: 'pending', certificate_ready: false, zone_id: 'zone', action: 'complete_validation' as const,
    dns_fingerprint: trafficFingerprint(records), previous_records: records, has_existing_traffic: true,
    validation_blocker: { code: 'domain_prevalidation_unavailable' as const, message: 'window', resolution: 'accept_validation_window' as const },
    requirements: [{ phase: 'traffic' as const, type: 'CNAME' as const, name: 'moveria.se', content: 'project.pages.dev', proxied: true, status: 'required' as const }],
  };
  await expect(applyPreparedTraffic(provider, approved)).rejects.toMatchObject({ code: 'domain_certificate_pending' });
  await expect(applyPreparedTraffic(provider, { ...approved, validation_blocker: null }, { acceptValidationWindow: true })).rejects.toMatchObject({ code: 'domain_certificate_pending' });
  expect(provider.mock.calls.every(([, options]) => !(options as any)?.method)).toBe(true);
  await applyPreparedTraffic(provider, approved, { acceptValidationWindow: true });
  expect(provider).toHaveBeenLastCalledWith('/zones/zone/dns_records/kinsta', expect.objectContaining({ method: 'PATCH', body: expect.objectContaining({ type: 'CNAME', content: 'project.pages.dev', proxied: true }) }));
});

it('explains a pending zone instead of reporting the domain as missing', async () => {
  const provider = vi.fn(async (route: string) => route.includes('name=moveria.se') ? [{ id: 'zone', name: 'moveria.se', account: { id: 'account' }, status: 'pending', name_servers: ['ada.ns.cloudflare.com'] }] : []);
  await expect(findPublishingZone(provider, 'account', 'moveria.se')).rejects.toMatchObject({
    code: 'domain_zone_required', message: expect.stringContaining('status is pending'),
    details: { zone: { name: 'moveria.se', status: 'pending', name_servers: ['ada.ns.cloudflare.com'] } },
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

it('reads fresh DNS while the independent certificate lookup is still pending', async () => {
  const certificate = deferred<{ status: string }>();
  const dnsStarted = deferred<void>();
  const provider = vi.fn(async (route: string) => {
    if (route.startsWith('/accounts/')) return certificate.promise;
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'www.example.com', account: { id: 'account' }, status: 'active' }];
    dnsStarted.resolve();
    return [{ id: 'current', type: 'CNAME', content: 'project.pages.dev', proxied: true }];
  });
  const pending = preparePagesDomain(provider, { accountId: 'account', project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' });
  await dnsStarted.promise;
  certificate.resolve({ status: 'active' });
  expect(await pending).toMatchObject({ certificate_ready: true, action: 'verify', zone_id: 'zone' });
  expect(provider.mock.calls.filter(([route]) => route.startsWith('/zones?'))).toHaveLength(1);
});

it('drains a pending DNS read after certificate failure without starting a mutation', async () => {
  const records = deferred<any[]>();
  const dnsStarted = deferred<void>();
  const failure = new Error('certificate_read_failed');
  const mutations: string[] = [];
  const provider = vi.fn(async (route: string, options?: { method?: string }) => {
    if (options?.method) { mutations.push(route); return {}; }
    if (route.startsWith('/accounts/')) throw failure;
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'www.example.com', account: { id: 'account' }, status: 'active' }];
    dnsStarted.resolve();
    return records.promise;
  });
  let settled = false;
  const pending = preparePagesDomain(provider, { accountId: 'account', project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' })
    .finally(() => { settled = true; });
  const rejection = expect(pending).rejects.toBe(failure);
  await dnsStarted.promise;
  await Promise.resolve();
  expect(settled).toBe(false);
  expect(mutations).toEqual([]);
  records.resolve([]);
  await rejection;
  expect(mutations).toEqual([]);
});

it('does not register a missing domain when the independent DNS preflight fails', async () => {
  const failure = new Error('dns_read_failed');
  const provider = vi.fn(async (route: string, options?: { method?: string }) => {
    if (options?.method) throw new Error('unexpected_mutation');
    if (route.startsWith('/accounts/')) return null;
    throw failure;
  });
  await expect(preparePagesDomain(provider, { accountId: 'account', project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' })).rejects.toBe(failure);
  expect(provider.mock.calls.every(([, options]) => !options?.method)).toBe(true);
});

it('refreshes DNS after domain registration instead of reusing the pre-registration snapshot', async () => {
  let registered = false;
  let recordsRead = 0;
  const provider = vi.fn(async (route: string, options?: { method?: string }) => {
    if (options?.method) {
      expect(route).toBe('/accounts/account/pages/projects/project/domains');
      expect(options.method).toBe('POST');
      registered = true;
      return {};
    }
    if (route.startsWith('/accounts/')) return registered ? { status: 'active' } : null;
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'www.example.com', account: { id: 'account' }, status: 'active' }];
    recordsRead++;
    return registered ? [{ id: 'created', type: 'CNAME', content: 'project.pages.dev', proxied: true }] : [];
  });
  expect(await preparePagesDomain(provider, { accountId: 'account', project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' }))
    .toMatchObject({ action: 'verify', previous_records: [expect.objectContaining({ id: 'created' })] });
  expect(recordsRead).toBe(2);
  expect(provider.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
});

it('detects from the facts that Cloudflare cannot validate before the switch, without its error text', async () => {
  let domain: Record<string, unknown> = { status: 'initializing' };
  let records: Array<Record<string, unknown>> = [{ id: 'wordpress', type: 'A', name: 'example.com', content: '192.0.2.10', proxied: false }];
  const provider = vi.fn(async (route: string, _options?: { method?: string }) => {
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'example.com', account: { id: 'account' }, status: 'active' }];
    if (route.includes('/dns_records')) return records;
    return domain;
  });
  const input = { accountId: 'account', project: 'project', branch: 'main', hostname: 'example.com', dnsMode: 'automatic' as const, configureTraffic: false };
  // Initializing without a named method: one record elsewhere is the validation window.
  const initializing = await preparePagesDomain(provider, input);
  expect(initializing.validation_blocker).toMatchObject({ code: 'domain_prevalidation_unavailable', resolution: 'accept_validation_window', message: expect.stringContaining('its current record points elsewhere') });
  expect(initializing.validation_blocker!.message).not.toContain('CNAME record not set');
  // HTTP validation, two records: the change is applied outside Typeroll.
  domain = { status: 'pending', validation_data: { method: 'http' } };
  records = [...records, { id: 'second', type: 'AAAA', name: 'example.com', content: '2001:db8::1', proxied: false }];
  expect((await preparePagesDomain(provider, input)).validation_blocker).toMatchObject({ resolution: 'external_dns_change', message: expect.stringContaining('its current records point elsewhere') });
  // TXT validation can complete before the switch.
  domain = { status: 'pending', validation_data: { method: 'txt', txt_name: '_cf.example.com', txt_value: 'proof', status: 'pending' } };
  expect((await preparePagesDomain(provider, input)).validation_blocker).toBeNull();
  // A record that already points at this project is not in the way.
  domain = { status: 'pending', validation_data: { method: 'http' } };
  records = [{ id: 'dns', type: 'CNAME', name: 'example.com', content: 'project.pages.dev', proxied: false }];
  expect((await preparePagesDomain(provider, input)).validation_blocker).toBeNull();
  // An unnamed method once Cloudflare reports another status says nothing about HTTP validation.
  domain = { status: 'deactivated' };
  records = [{ id: 'wordpress', type: 'A', name: 'example.com', content: '192.0.2.10', proxied: false }];
  expect((await preparePagesDomain(provider, input)).validation_blocker).toBeNull();
  expect(provider.mock.calls.every(call => !call[1]?.method)).toBe(true);
});

it('says which Pages project of the account holds the hostname when Cloudflare refuses to attach it (code 8000018)', async () => {
  const { ProviderError } = await import('../../lib/publishing/providers.mjs');
  const { ConnectionError } = await import('../../lib/publishing/connections');
  const others = Array.from({ length: 10 }, (_, index) => ({ name: `other-${index}`, domains: [`other-${index}.pages.dev`] }));
  const account = 'a'.repeat(32);
  const provider = vi.fn(async (route: string, options?: { method?: string }) => {
    if (options?.method) throw new ProviderError('Cloudflare', 400, [8000018], { operation: 'POST pages/projects/{project}/domains' });
    if (route === `/accounts/${account}/pages/projects`) return others;
    if (route === `/accounts/${account}/pages/projects?page=2`) return [{ name: 'project', domains: ['project.pages.dev'] }, { name: 'old-site', domains: ['old-site.pages.dev', 'WWW.example.com'] }];
    if (route.startsWith('/accounts/')) return null;
    if (route.startsWith('/zones?')) return [{ id: 'zone', name: 'www.example.com', account: { id: account }, status: 'active' }];
    return [];
  });
  const error = await preparePagesDomain(provider, { accountId: account, project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'automatic' }).catch(error => error);
  expect(error).toBeInstanceOf(ConnectionError);
  expect(error).toMatchObject({ status: 409, code: 'pages_domain_attached_elsewhere', details: { hostname: 'www.example.com', project: 'project', attached_project: 'old-site', cloudflare_code: 8000018 } });
  expect(error.message).toContain('www.example.com is attached as a custom domain to the Cloudflare Pages project old-site in this Cloudflare account');
  expect(error.message).toContain('Workers & Pages → old-site → Custom domains → remove www.example.com');
  // One refused registration and nothing else written: no DNS record was created.
  expect(provider.mock.calls.filter(([, options]) => options?.method)).toHaveLength(1);
});

it('keeps the specific refusal when the project that holds the hostname cannot be found, and passes other provider errors on', async () => {
  const { ProviderError } = await import('../../lib/publishing/providers.mjs');
  let code = 8000018;
  const provider = vi.fn(async (route: string, options?: { method?: string }) => {
    if (options?.method) throw new ProviderError('Cloudflare', 400, [code]);
    if (route === '/accounts/account/pages/projects') throw new ProviderError('Cloudflare', 403, [10000]);
    if (route.startsWith('/accounts/')) return null;
    return [];
  });
  const input = { accountId: 'account', project: 'project', branch: 'main', hostname: 'www.example.com', dnsMode: 'external' as const };
  const error = await preparePagesDomain(provider, input).catch(error => error);
  expect(error).toMatchObject({ code: 'pages_domain_attached_elsewhere', details: { attached_project: null } });
  expect(error.message).toContain('Typeroll could not tell which one');
  code = 8000007;
  await expect(preparePagesDomain(provider, input)).rejects.toBeInstanceOf(ProviderError);
});
