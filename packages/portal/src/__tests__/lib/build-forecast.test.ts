import { beforeEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { renderCachePath } from '../../lib/builds/state';
import { compareImpact } from '../../lib/publishing/impact';
import { completePublicationBuildForecast, forecastPublicationBuild, preparePublicationBuildForecast } from '../../lib/publishing/build-forecast';
const mocks = vi.hoisted(() => ({ storage: vi.fn(), renderer: vi.fn() }));
vi.mock('../../lib/builds/storage', () => ({ matchesRenderCacheStorage: async (org: string, pointer: any, signal: AbortSignal) => pointer.account === 'owner-account' ? mocks.storage(org, pointer, signal) : false }));
vi.mock('../../lib/publishing/source-tree', () => ({ currentPublicationRendererDigest: mocks.renderer }));
const scope = { org_id: 'org', site_id: 'site', version_id: 'main' };
const pointer = () => ({ key: 'a'.repeat(64), lease: '11111111-1111-4111-8111-111111111111', sha256: 'b'.repeat(64), account: 'owner-account', created_at: Date.now(),
  diagnostics: { storage: 'uploaded', stored_bytes: 1000, retained_routes: 10, inputs: { renderer: 'c'.repeat(64), globals: 'd'.repeat(64), environment: 'e'.repeat(64) } } });
const impact = () => compareImpact({ protocol: 2, ...scope, core_commit: 'old', entries: [] }, { protocol: 2, ...scope, core_commit: 'new', entries: [] });
const read = (value = impact(), version = 'main') => forecastPublicationBuild('org', 'site', version, value);
beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks(); mocks.storage.mockResolvedValue(true); mocks.renderer.mockResolvedValue('c'.repeat(64)); });
it('predicts a full build without a cache and scopes every lookup to the selected version', async () => {
  expect(await read()).toMatchObject({ mode: 'full', cache: 'missing', reasons: ['cache_missing'] });
  await getStore().setDoc(renderCachePath(scope), pointer());
  expect(await read()).toMatchObject({ mode: 'automatic', cache: 'not_checked', reuse_verified: false });
  expect(await read(impact(), 'branch')).toMatchObject({ cache: 'missing' });
  expect(mocks.storage).toHaveBeenCalledTimes(1);
});
it('distinguishes expiry, account changes, renderer changes', async () => {
  const path = renderCachePath(scope);
  await getStore().setDoc(path, { ...pointer(), created_at: Date.now() - 8 * 24 * 60 * 60_000 });
  expect(await read()).toMatchObject({ cache: 'expired' });
  await getStore().setDoc(path, { ...pointer(), created_at: Date.now() - 400 * 24 * 60 * 60_000, kept: true });
  expect(await read()).toMatchObject({ mode: 'automatic', cache: 'not_checked' });
  await getStore().setDoc(path, { ...pointer(), account: 'different-account' });
  expect(await read()).toMatchObject({ reasons: ['cache_account_changed'] });
  await getStore().setDoc(path, pointer()); mocks.renderer.mockResolvedValue('f'.repeat(64));
  expect(await read()).toMatchObject({ mode: 'full', reasons: ['renderer_changed'] });
});
it('does not invent a reuse guarantee from incomplete metadata, outage or truncated changes', async () => {
  const path = renderCachePath(scope);
  await getStore().setDoc(path, { ...pointer(), diagnostics: undefined });
  expect(await read()).toMatchObject({ mode: 'unknown', reasons: ['cache_metadata_unavailable'] });
  await getStore().setDoc(path, pointer());
  const changed = impact(); changed.total = 100;
  expect(await read(changed)).toMatchObject({ mode: 'unknown', reasons: ['source_changes_not_fully_compared'] });
  mocks.storage.mockRejectedValue(new Error('secret provider URL'));
  const result = await read(); expect(result.mode).toBe('unknown'); expect(JSON.stringify(result)).not.toContain('secret');
});
it('predicts shared-input invalidation without counting a Core provenance change as renderer code', async () => {
  await getStore().setDoc(renderCachePath(scope), pointer());
  const changed = impact(); changed.changes.push({ kind: 'partial', id: 'header', title: 'Header', action: 'changed', fields: ['blocks'], date_updated: '', will_deploy: true }); changed.total = 1;
  expect(await read(changed)).toMatchObject({ mode: 'full', reasons: ['global_inputs_changed'] });
  expect(await read()).toMatchObject({ mode: 'automatic' });
});

it('bounds optional planning when storage connection metadata does not answer', async () => {
  await getStore().setDoc(renderCachePath(scope), pointer());
  vi.useFakeTimers();
  let started!: () => void;
  const reading = new Promise<void>(resolve => { started = resolve; });
  mocks.storage.mockImplementation(() => { started(); return new Promise(() => {}); });
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const pending = read();
    await reading;
    await vi.advanceTimersByTimeAsync(4000);
    expect(await pending).toMatchObject({ mode: 'unknown', reasons: ['cache_check_timeout'], reuse_verified: false });
    expect(mocks.storage.mock.calls[0][2].aborted).toBe(true);
    expect(JSON.parse(warning.mock.calls[0][0])).toEqual({ event: 'publication_forecast_timeout', org_id: 'org', site_id: 'site', version_id: 'main', stage: 'storage_scope', budget_ms: 4000 });
  } finally { warning.mockRestore(); vi.useRealTimers(); }
});

it('reports known invalidation without waiting for storage or claiming that its object exists', async () => {
  await getStore().setDoc(renderCachePath(scope), pointer());
  mocks.storage.mockImplementation(() => new Promise(() => {}));
  mocks.renderer.mockResolvedValue('f'.repeat(64));
  expect(await read()).toEqual({ mode: 'full', cache: 'not_checked', reasons: ['renderer_changed'], reuse_verified: false });
  const changed = impact();
  changed.changes.push({ kind: 'partial', id: 'header', title: 'Header', action: 'changed', fields: ['blocks'], date_updated: '', will_deploy: true });
  changed.total = 1;
  expect(await read(changed)).toEqual({ mode: 'full', cache: 'not_checked', reasons: ['global_inputs_changed'], reuse_verified: false });
  expect(mocks.storage).not.toHaveBeenCalled();
});

it.each([
  [0, 'cache_empty'],
  [33 * 1024 * 1024, 'cache_too_large'],
])('predicts a full build when stored cache size is unusable: %s', async (bytes, reason) => {
  const value = pointer(); value.diagnostics.stored_bytes = bytes;
  await getStore().setDoc(renderCachePath(scope), value);
  expect(await read()).toMatchObject({ mode: 'full', reasons: [reason], stored_bytes: bytes });
});
it('refuses malformed cache pointers before issuing storage requests', async () => {
  await getStore().setDoc(renderCachePath(scope), { ...pointer(), key: '../other-site' });
  expect(await read()).toMatchObject({ mode: 'unknown', reasons: ['cache_pointer_invalid'] });
  expect(mocks.storage).not.toHaveBeenCalled();
});

it.each([
  { storage: 'not_uploaded' }, { stored_bytes: undefined }, { stored_bytes: -1 }, { stored_bytes: Infinity },
  { retained_routes: -1 }, { retained_routes: undefined },
])('does not infer reuse from an incomplete or invalid completion receipt: %j', async patch => {
  const value = pointer();
  await getStore().setDoc(renderCachePath(scope), { ...value, diagnostics: { ...value.diagnostics, ...patch } });
  expect(await read()).toMatchObject({ mode: 'unknown', cache: 'not_checked', reasons: ['cache_metadata_unavailable'], reuse_verified: false });
});

it('finishes optional metadata reads before expensive source comparison and classifies without more I/O', async () => {
  await getStore().setDoc(renderCachePath(scope), pointer());
  vi.useFakeTimers();
  try {
    const prepared = await preparePublicationBuildForecast('org', 'site', 'main');
    expect(prepared.mode).toBe('automatic');
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(completePublicationBuildForecast(prepared, impact())).toEqual(prepared);
    const truncated = impact(); truncated.total = 100;
    expect(completePublicationBuildForecast(prepared, truncated)).toMatchObject({ mode: 'unknown', reasons: ['source_changes_not_fully_compared'] });
    expect(mocks.storage).toHaveBeenCalledTimes(1);
    expect(mocks.renderer).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('retains a known global invalidation when optional metadata is unavailable', () => {
  const changed = impact(); changed.changes.push({ kind: 'template', id: 'shared', title: 'Shared', action: 'changed', fields: ['blocks'], date_updated: '', will_deploy: true });
  expect(completePublicationBuildForecast({ mode: 'unknown', cache: 'unavailable', reasons: ['cache_check_timeout'], reuse_verified: false }, changed))
    .toEqual({ mode: 'full', cache: 'not_checked', reasons: ['global_inputs_changed'], reuse_verified: false });
});

it('does not start later metadata reads after the cache-pointer budget expires', async () => {
  vi.useFakeTimers();
  let respond!: (value: any) => void;
  const get = vi.spyOn(getStore(), 'getDoc').mockImplementation(() => new Promise(resolve => { respond = resolve as never; }));
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const pending = preparePublicationBuildForecast('org', 'site', 'main');
    await vi.advanceTimersByTimeAsync(4000);
    expect(await pending).toMatchObject({ mode: 'unknown', reasons: ['cache_check_timeout'] });
    respond(pointer());
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.renderer).not.toHaveBeenCalled();
    expect(mocks.storage).not.toHaveBeenCalled();
  } finally { get.mockRestore(); warning.mockRestore(); vi.useRealTimers(); }
});
