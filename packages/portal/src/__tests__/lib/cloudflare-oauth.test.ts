import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { CLOUDFLARE_REFRESH_LEASE_MS } from '../../lib/publishing/cloudflare-refresh';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { connectionPath, connectionSummary, disconnect, getConnection, openCredentials, saveConnection, sealCredentials } from '../../lib/publishing/connections';
import { cloudflareClient, cloudflareChoices, CLOUDFLARE_SCOPES, finishCloudflareConnection, selectCloudflareAccount, startCloudflareConnection, type CloudflareStoredCredentials } from '../../lib/publishing/cloudflare-oauth';

const session = { userId: 'dev-user', email: 'dev@typeroll.local', orgId: 'default' };
const first = { id: 'a'.repeat(32), name: 'First agency' };
const second = { id: 'b'.repeat(32), name: 'Second agency' };
const token = { access_token: 'synthetic-access', refresh_token: 'synthetic-refresh', expires_in: 3600, token_type: 'Bearer', scope: CLOUDFLARE_SCOPES.join(' ') };
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'http://localhost');
  vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_CLIENT_ID', 'synthetic-client');
  vi.stubEnv('TYPEROLL_PUBLISH_CLOUDFLARE_CLIENT_SECRET', 'synthetic-secret');
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });
function provider(accounts = [first], exchange = token) {
  return vi.fn<typeof fetch>(async (url, init) => {
    expect(init?.redirect).toBe('manual');
    const path = new URL(String(url)).pathname;
    if (path === '/oauth2/token') return Response.json(exchange);
    if (path === '/client/v4/accounts') return Response.json({ success: true, result: accounts });
    if (path.endsWith('/pages/projects')) return Response.json({ success: true, result: [] });
    const account = accounts.find(item => path === `/client/v4/accounts/${item.id}`);
    if (account) return Response.json({ success: true, result: account });
    throw new Error('Unexpected provider request');
  });
}
async function grant() {
  const started = await startCloudflareConnection(session);
  return { ...started, code: 'synthetic-code', state: new URL(started.url).searchParams.get('state')! };
}
it('discovers an authorized account with PKCE and persists only encrypted tokens', async () => {
  const input = await grant(), fetcher = provider();
  expect(await finishCloudflareConnection(session, input, fetcher)).toBe('connected');
  const parameters = new URLSearchParams(fetcher.mock.calls[0][1]?.body as string);
  expect(new URL(input.url).searchParams.get('code_challenge')).toBe(createHash('sha256').update(parameters.get('code_verifier')!).digest('base64url'));
  expect(parameters.get('redirect_uri')).toBe('http://localhost/api/orgs/publishing/cloudflare/callback');
  const connection = await getConnection('default', 'cloudflare');
  expect(connection).toMatchObject({ status: 'connected', auth_method: 'oauth', media_ready: false, cloudflare: { account_id: first.id, bucket: '' } });
  expect(JSON.stringify([connection, connectionSummary(connection)])).not.toContain('synthetic-access');
  expect(openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', connection.encrypted_credentials!).oauth?.refresh_token).toBe('synthetic-refresh');
  expect(await getStore().getDoc('organizations/default/publishing_authorizations/cloudflare')).toMatchObject({ consumed: true, encrypted_verifier: null });
  await expect(finishCloudflareConnection(session, input, fetcher)).rejects.toThrow('expired');
});
it.each(['user', 'org', 'browser', 'state', 'expiry'])('rejects a mismatched %s before exchange', async kind => {
  const input = await grant(), fetcher = provider();
  if (kind === 'browser' || kind === 'state') input[kind] = 'x'.repeat(43);
  if (kind === 'expiry') await getStore().updateDoc('organizations/default/publishing_authorizations/cloudflare', { expires_at: 0 });
  await expect(finishCloudflareConnection({ ...session, ...(kind === 'user' ? { userId: 'another' } : {}), ...(kind === 'org' ? { orgId: 'another' } : {}) }, input, fetcher)).rejects.toThrow(kind === 'browser' ? 'different browser' : 'expired');
  expect(fetcher).not.toHaveBeenCalled();
});
it('requires explicit selection of a proven account, bound to the same user', async () => {
  const fetcher = provider([first, second]);
  expect(await finishCloudflareConnection(session, await grant(), fetcher)).toBe('select');
  expect(await cloudflareChoices(session)).toEqual([first, second]);
  expect(await cloudflareChoices({ ...session, userId: 'another' })).toEqual([]);
  await expect(selectCloudflareAccount(session, 'c'.repeat(32), fetcher)).rejects.toThrow('expired');
  await expect(selectCloudflareAccount({ ...session, userId: 'another' }, second.id, fetcher)).rejects.toThrow('expired');
  await selectCloudflareAccount(session, second.id, fetcher);
  expect((await getConnection('default', 'cloudflare')).cloudflare?.account_id).toBe(second.id);
  await expect(selectCloudflareAccount(session, second.id, fetcher)).rejects.toThrow('expired');
  expect(await getStore().getDoc('organizations/default/publishing_authorizations/cloudflare_selection')).toMatchObject({ encrypted_tokens: null });
});
it('does not reconnect after disconnect or claim another tenant account', async () => {
  const input = await grant();
  await disconnect('default', 'cloudflare', (await getConnection('default', 'cloudflare')).revision);
  await expect(finishCloudflareConnection(session, input, provider())).rejects.toThrow('changed');
  await getStore().setDoc(`publishing_account_claims/cloudflare-${first.id}`, { org_id: 'another' });
  await getStore().setDoc('organizations/another/publishing_connections/cloudflare', { status: 'connected', revision: 'r',
    cloudflare: { account_id: first.id, account_name: first.name, bucket: 'other-media', endpoint: '' } });
  await expect(finishCloudflareConnection(session, await grant(), provider())).rejects.toThrow('another Typeroll');
});
it('rejects reduced scopes and credential-reflecting provider errors', async () => {
  await expect(finishCloudflareConnection(session, await grant(), provider([first], { ...token, scope: 'page.read' }))).rejects.toMatchObject({ code: 'permissions_missing', blocker: { missing_permissions: ['page.write', 'workers-r2.read', 'workers-r2.write', 'offline_access', 'account-settings.read'].filter(scope => scope !== 'page.read').sort((a, b) => CLOUDFLARE_SCOPES.indexOf(a) - CLOUDFLARE_SCOPES.indexOf(b)) } });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: 'synthetic-access' }, { status: 400 }));
  await expect(finishCloudflareConnection(session, await grant(), fetcher)).rejects.toThrow('Cloudflare did not respond as expected');
  expect((await getConnection('default', 'cloudflare')).status).toBe('disconnected');
});
async function expire() {
  const connection = await getConnection('default', 'cloudflare');
  const credentials = openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', connection.encrypted_credentials!);
  credentials.oauth!.expires_at = 0;
  await getStore().updateDoc(connectionPath('default', 'cloudflare'), { encrypted_credentials: sealCredentials('default', 'cloudflare', credentials) });
}
it('serializes rotating refresh tokens and reuses the new token', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const fetcher = provider([first], { ...token, access_token: 'rotated-access', refresh_token: 'rotated-refresh' });
  const clients = await Promise.all([cloudflareClient('default', fetcher), cloudflareClient('default', fetcher)]);
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/token'))).toHaveLength(1);
  for (const client of clients) await client(`/accounts/${first.id}`);
  expect((fetcher.mock.calls.at(-1)![1]?.headers as Record<string, string>).Authorization).toBe('Bearer rotated-access');
  const connection = await getConnection('default', 'cloudflare');
  expect(openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', connection.encrypted_credentials!).oauth?.refresh_token).toBe('rotated-refresh');
  expect(connection.refresh_lease).toBeNull();
});
it('recovers an existing client after another operation rotates its OAuth token', async () => {
  await finishCloudflareConnection(session, await grant(), provider());
  const fetcher = vi.fn<typeof fetch>(async (_url, init) => new Headers(init?.headers).get('Authorization') === 'Bearer rotated-access'
    ? Response.json({ success: true, result: { id: first.id } })
    : Response.json({ success: false, errors: [{ code: 10000 }] }, { status: 401 }));
  const client = await cloudflareClient('default', fetcher);
  await expire();
  await cloudflareClient('default', provider([first], { ...token, access_token: 'rotated-access' }));
  expect(await Promise.all([client(`/accounts/${first.id}`), client(`/accounts/${first.id}`)])).toEqual([{ id: first.id }, { id: first.id }]);
  expect(fetcher).toHaveBeenCalledTimes(4);
});
it.each([401, 403])('does not repeatedly retry an unchanged credential after HTTP %s', async status => {
  await finishCloudflareConnection(session, await grant(), provider());
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ success: false }, { status }));
  const client = await cloudflareClient('default', fetcher);
  await expect(client(`/accounts/${first.id}`)).rejects.toMatchObject({ status });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('does not reuse an existing client after its connected account is replaced', async () => {
  await finishCloudflareConnection(session, await grant(), provider());
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ success: false }, { status: 401 }));
  const client = await cloudflareClient('default', fetcher);
  const current = await getConnection('default', 'cloudflare');
  const credentials = openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', current.encrypted_credentials!);
  credentials.oauth!.access_token = 'replacement-access';
  await getStore().updateDoc(connectionPath('default', 'cloudflare'), { cloudflare: { ...current.cloudflare, account_id: second.id }, encrypted_credentials: sealCredentials('default', 'cloudflare', credentials) });
  await expect(client(`/accounts/${first.id}`)).rejects.toThrow('changed');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('never resurrects a connection disconnected during refresh', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const fetcher = vi.fn<typeof fetch>(async () => {
    await disconnect('default', 'cloudflare', (await getConnection('default', 'cloudflare')).revision);
    return Response.json(token);
  });
  await expect(cloudflareClient('default', fetcher)).rejects.toThrow('changed');
  expect(await getConnection('default', 'cloudflare')).toMatchObject({ status: 'disconnected', encrypted_credentials: null, refresh_lease: null });
});
it('rejects a media credential save racing with rotating authorization', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const current = await getConnection('default', 'cloudflare');
  const fetcher = vi.fn<typeof fetch>(async () => {
    await expect(saveConnection('default', 'cloudflare', current.revision, {
      encrypted_credentials: current.encrypted_credentials, media_ready: true,
    })).rejects.toThrow('changed');
    return Response.json({ ...token, refresh_token: 'new-refresh' });
  });
  await cloudflareClient('default', fetcher);
  const saved = await getConnection('default', 'cloudflare');
  expect(openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', saved.encrypted_credentials!).oauth?.refresh_token).toBe('new-refresh');
  expect(saved.revision).not.toBe(current.revision);
});
it('keeps the original account and media keys when reconnecting OAuth', async () => {
  await finishCloudflareConnection(session, await grant(), provider());
  const current = await getConnection('default', 'cloudflare');
  const credentials = openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', current.encrypted_credentials!);
  await getStore().updateDoc(connectionPath('default', 'cloudflare'), { media_ready: true, cloudflare: { ...current.cloudflare, bucket: 'agency-media', public_bucket: 'public-media' },
    encrypted_credentials: sealCredentials('default', 'cloudflare', { ...credentials, access_key_id: 'synthetic-r2-key', secret_access_key: 'synthetic-r2-secret' }) });
  await finishCloudflareConnection(session, await grant(), provider([first, second]));
  const reconnected = await getConnection('default', 'cloudflare');
  expect(reconnected.media_ready).toBe(true);
  expect(reconnected.cloudflare?.account_id).toBe(first.id);
});

it('rejects a stale connection revision before using credentials', async () => {
  await finishCloudflareConnection(session, await grant(), provider());
  const fetcher = provider();
  await expect(cloudflareClient('default', fetcher, 'stale-revision')).rejects.toThrow('changed');
  expect(fetcher).not.toHaveBeenCalled();
});

function captureRefreshLogs() {
  const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
  return () => info.mock.calls.map(([line]) => JSON.parse(String(line))).filter(entry => entry.event === 'cloudflare_oauth_refresh');
}
function failRotatedSaves(fail: (run: () => Promise<unknown>, count: number) => Promise<unknown>) {
  const store = getStore(), update = store.compareAndUpdateDoc.bind(store);
  let count = 0;
  vi.spyOn(store, 'compareAndUpdateDoc').mockImplementation(async (path, check, patch) => {
    const run = () => update(path, check as never, patch);
    if (patch.encrypted_credentials && patch.refresh_lease === null) return await fail(run, ++count) as never;
    return await run() as never;
  });
}
it.each(['fixtures', 'sqlite'])('persists rotated credentials after transient save failures without another exchange on %s', async backend => {
  if (backend === 'sqlite') { vi.stubEnv('TYPEROLL_STORE', 'sqlite::memory:'); await resetDatastore(); }
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const current = await getConnection('default', 'cloudflare');
  const credentials = openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', current.encrypted_credentials!);
  await getStore().updateDoc(connectionPath('default', 'cloudflare'), { encrypted_credentials: sealCredentials('default', 'cloudflare',
    { ...credentials, access_key_id: 'synthetic-r2-key', secret_access_key: 'synthetic-r2-secret' }) });
  const logs = captureRefreshLogs();
  failRotatedSaves(async (run, n) => { if (n <= 3) throw Error('synthetic-refresh synthetic-secret'); return run(); });
  const fetcher = provider([first], { ...token, access_token: 'rotated-access', refresh_token: 'rotated-refresh' });
  const client = await cloudflareClient('default', fetcher);
  await client(`/accounts/${first.id}`);
  expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/token'))).toHaveLength(1);
  const saved = await getConnection('default', 'cloudflare');
  expect(openCredentials<CloudflareStoredCredentials>('default', 'cloudflare', saved.encrypted_credentials!)).toMatchObject({
    oauth: { refresh_token: 'rotated-refresh', access_token: 'rotated-access' }, access_key_id: 'synthetic-r2-key', secret_access_key: 'synthetic-r2-secret',
  });
  expect(saved.refresh_lease).toBeNull();
  expect(logs().map(row => row.stage)).toEqual(['lease_acquired', 'exchange_started', 'exchange_succeeded', 'save_started',
    'save_retry', 'save_retry', 'save_retry', 'save_succeeded']);
  expect(logs().at(-1)).toMatchObject({ save_attempt: 4, recovered_ack: false, org_id: 'default', hosting_group_id: 'default' });
  expect(new Set(logs().map(row => row.attempt_id)).size).toBe(1);
  expect(JSON.stringify(logs())).not.toMatch(/synthetic-|rotated-access|rotated-refresh|Bearer|refresh_token|secret_access_key/);
});
it.each(['fixtures', 'sqlite'])('recognizes a committed token save when its acknowledgement was lost on %s', async backend => {
  if (backend === 'sqlite') { vi.stubEnv('TYPEROLL_STORE', 'sqlite::memory:'); await resetDatastore(); }
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const logs = captureRefreshLogs();
  failRotatedSaves(async run => { await run(); throw Error('Synthetic lost acknowledgement'); });
  const fetcher = provider([first], { ...token, refresh_token: 'rotated-refresh' });
  await cloudflareClient('default', fetcher);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(logs().at(-1)).toMatchObject({ stage: 'save_succeeded', save_attempt: 1, recovered_ack: true });
  expect((await getConnection('default', 'cloudflare')).refresh_lease).toBeNull();
});
it('fences the consumed token after persistent storage failure, including after lease expiry', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const logs = captureRefreshLogs();
  failRotatedSaves(async () => { throw Error('Synthetic storage outage'); });
  const fetcher = provider([first], { ...token, refresh_token: 'rotated-refresh' });
  await expect(cloudflareClient('default', fetcher)).rejects.toMatchObject({ code: 'authorization_refresh_save_failed' });
  const saved = await getConnection('default', 'cloudflare');
  expect(saved.refresh_lease).toMatchObject({ phase: 'exchanging' });
  // Core versions predating phase/wait_until must not steal the consumed grant either.
  expect(saved.refresh_lease!.expires_at).toBe(Number.MAX_SAFE_INTEGER);
  expect(JSON.stringify(connectionSummary(saved))).not.toMatch(/refresh_lease|wait_until|exchanging|synthetic-/);
  expect(logs().at(-1)).toMatchObject({ stage: 'save_failed', save_attempt: 4 });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + CLOUDFLARE_REFRESH_LEASE_MS + 1);
  await expect(cloudflareClient('default', fetcher)).rejects.toMatchObject({ code: 'authorization_refresh_uncertain' });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(logs().at(-1)).toMatchObject({ stage: 'previous_attempt_uncertain', attempt_id: saved.refresh_lease!.id });
});
it.each(['transport', 'server_error', 'malformed_response'])('does not replay a refresh after an uncertain %s', async kind => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const logs = captureRefreshLogs();
  const fetcher = vi.fn<typeof fetch>(async () => {
    if (kind === 'transport') throw Error('synthetic-secret Bearer synthetic-access');
    if (kind === 'server_error') return Response.json({ error: 'synthetic-refresh', error_description: 'synthetic-secret' }, { status: 500 });
    return Response.json({ ...token, token_type: 42 });
  });
  await expect(cloudflareClient('default', fetcher)).rejects.toMatchObject({ code: 'authorization_refresh_uncertain' });
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.now() + CLOUDFLARE_REFRESH_LEASE_MS + 1);
  await expect(cloudflareClient('default', fetcher)).rejects.toMatchObject({ code: 'authorization_refresh_uncertain' });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(logs().map(row => row.stage)).toContain('exchange_uncertain');
  expect(JSON.stringify(logs())).not.toMatch(/synthetic-|Bearer|error_description/);
});
it('releases a definite provider rejection and logs only its fixed error identifier', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const logs = captureRefreshLogs();
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: 'invalid_grant', error_description: 'synthetic-secret' }, { status: 400 }));
  await expect(cloudflareClient('default', fetcher)).rejects.toMatchObject({ code: 'authorization_revoked' });
  expect((await getConnection('default', 'cloudflare')).refresh_lease).toBeNull();
  expect(logs()).toContainEqual(expect.objectContaining({ stage: 'exchange_rejected', provider_error: 'invalid_grant', http_status: 400 }));
  expect(logs().at(-1).stage).toBe('lease_released');
  expect(JSON.stringify(logs())).not.toContain('synthetic-secret');
});
it('does not overwrite a disconnect after a failed credential save', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  failRotatedSaves(async () => {
    const current = await getConnection('default', 'cloudflare');
    await getStore().updateDoc(connectionPath('default', 'cloudflare'), { status: 'disconnected', encrypted_credentials: null, refresh_lease: null, revision: current.revision + '-disconnected' });
    throw Error('Synthetic save failure');
  });
  await expect(cloudflareClient('default', provider())).rejects.toMatchObject({ code: 'revision_conflict' });
  expect(await getConnection('default', 'cloudflare')).toMatchObject({ status: 'disconnected', encrypted_credentials: null, refresh_lease: null });
});
it('does not overwrite a replacement grant after an uncertain save', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const replacement = sealCredentials('default', 'cloudflare', { oauth: { ...token, access_token: 'replacement-access', expires_at: Date.now() + 3_600_000 } });
  failRotatedSaves(async () => {
    await getStore().updateDoc(connectionPath('default', 'cloudflare'), { encrypted_credentials: replacement, revision: 'replacement-revision', refresh_lease: null });
    throw Error('Synthetic lost response');
  });
  await expect(cloudflareClient('default', provider())).rejects.toMatchObject({ code: 'revision_conflict' });
  expect(await getConnection('default', 'cloudflare')).toMatchObject({ encrypted_credentials: replacement, revision: 'replacement-revision' });
});
it('reuses the saved rotation for a concurrent client while persistence is retried', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  failRotatedSaves(async (run, n) => { if (n === 1) throw Error('Synthetic outage'); return run(); });
  const fetcher = provider([first], { ...token, refresh_token: 'rotated-refresh' });
  await Promise.all([cloudflareClient('default', fetcher), cloudflareClient('default', fetcher)]);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
it('retains compatibility with an expired legacy lease', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  await getStore().updateDoc(connectionPath('default', 'cloudflare'), { refresh_lease: { id: 'legacy-lease', expires_at: 0 } });
  const fetcher = provider(); await cloudflareClient('default', fetcher);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('keeps the original rejection when lease cleanup has a transient storage failure', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  const logs = captureRefreshLogs(), store = getStore(), update = store.compareAndUpdateDoc.bind(store);
  let failed = false;
  vi.spyOn(store, 'compareAndUpdateDoc').mockImplementation(async (path, check, patch) => {
    if (!failed && patch.refresh_lease === null) { failed = true; throw Error('synthetic-secret'); }
    return update(path, check as never, patch) as never;
  });
  const fetcher = vi.fn<typeof fetch>(async () => Response.json({ error: 'invalid_grant' }, { status: 400 }));
  await expect(cloudflareClient('default', fetcher)).rejects.toMatchObject({ code: 'authorization_revoked' });
  expect((await getConnection('default', 'cloudflare')).refresh_lease).toBeNull();
  expect(logs().at(-1).stage).toBe('lease_released');
});
it('does not steal a live exchange after the old lease duration during auth-method fallback', async () => {
  await finishCloudflareConnection(session, await grant(), provider()); await expire();
  vi.useFakeTimers({ toFake: ['Date'] });
  let release!: () => void, started!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const secondRequest = new Promise<void>(resolve => { started = resolve; });
  let calls = 0;
  const fetcher = vi.fn<typeof fetch>(async () => {
    calls++;
    if (calls === 1) { vi.setSystemTime(Date.now() + 46_000); return Response.json({ error: 'invalid_client' }, { status: 401 }); }
    if (calls === 2) { started(); await held; }
    return Response.json({ ...token, refresh_token: 'rotated-refresh' });
  });
  const firstClient = cloudflareClient('default', fetcher); await secondRequest;
  const secondClient = cloudflareClient('default', fetcher);
  release(); await Promise.all([firstClient, secondClient]);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
