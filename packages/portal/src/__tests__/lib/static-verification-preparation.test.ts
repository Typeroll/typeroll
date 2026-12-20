import { beforeEach, expect, it, vi } from 'vitest';
import { saveCustomerVerification, saveStaticChecks, saveStaticPublicationVerification } from '../../lib/builds/publication';
import { sha256 } from '../../lib/builds/contract.mjs';
import { staticControlsHash } from '../../lib/builds/static-verifier.mjs';
import { staticManifestChecks } from '../../lib/builds/verification';
import type { DirectReceipt } from '../../lib/builds/direct-upload.mjs';

const io = vi.hoisted(() => ({ objects: new Map<string, Buffer>(), read: vi.fn(), put: vi.fn(), contexts: vi.fn() }));
vi.mock('../../lib/builds/storage', () => ({ buildStorage: async (org: string, work: any) => {
  io.contexts(org); return work({ read: io.read, put: io.put });
} }));
const scope = { account_id: 'account', project: 'project', website_host: 'site.example.com', domain_revision: 'domain-1' };
const file = (text: string) => ({ sha256: sha256(text), size: Buffer.byteLength(text) });
function fixture(org = 'org') {
  const controls = { _redirects: Buffer.from('/old-image.jpg /new-image.jpg 301\n').toString('base64') };
  const images = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`media/${i}.jpg`, file('image')]));
  const old = staticManifestChecks({ ...images, 'index.html': file('old'), 'removed/index.html': file('removed') });
  const previous = { ...scope, static_checks_key: `builds/${org}/checks/previous.json`, static_controls_sha256: staticControlsHash(controls) };
  io.objects.set(previous.static_checks_key, Buffer.from(JSON.stringify(old)));
  const direct: DirectReceipt = { format: 1, manifest: {}, controls, files: {
    ...images, 'index.html': file('new'), '.well-known/typeroll/publication.json': file('new publication'), 'new-image.jpg': file('replacement'),
  } };
  return { previous, direct };
}
beforeEach(() => {
  io.objects.clear(); vi.clearAllMocks();
  io.read.mockImplementation(async (key: string) => { if (!io.objects.has(key)) throw Error('missing'); return io.objects.get(key)!; });
  io.put.mockImplementation(async (key: string, bytes: Buffer) => { io.objects.set(key, bytes); });
});

it('prepares identical changed/removal/redirect proofs with one prior read and one storage context', async () => {
  const { previous, direct } = fixture();
  const key = await saveStaticChecks('org', {}, previous.static_checks_key, direct);
  const legacy = { static_checks_key: key, ...await saveCustomerVerification('org', { ...scope, static_checks_key: key }, direct, previous) };
  const expected = new Map([...io.objects].map(([key, bytes]) => [key, Buffer.from(bytes)]));
  expect(io.read).toHaveBeenCalledTimes(3); expect(io.contexts).toHaveBeenCalledTimes(2);
  io.read.mockClear(); io.contexts.mockClear(); io.put.mockClear();
  const result = await saveStaticPublicationVerification('org', scope, {}, previous, direct, true);
  expect(result).toEqual(legacy);
  expect(io.read.mock.calls).toEqual([[previous.static_checks_key, 32 * 1024 * 1024]]);
  expect(io.contexts).toHaveBeenCalledTimes(1);
  for (const [written, bytes] of io.put.mock.calls) expect(bytes).toEqual(expected.get(written));
  expect(new Set(io.put.mock.calls.map(([key]) => key)).size).toBe(io.put.mock.calls.length);
  const changed = JSON.parse(io.objects.get(result.verification_checks_key!)!.toString());
  expect(changed).toContainEqual({ route: '/removed/', status: 404 });
  expect(changed).toContainEqual({ route: '/old-image.jpg', status: 200, ...file('replacement'), redirect_target: '/new-image.jpg' });
  expect(changed.some((check: any) => check.route === '/media/0.jpg')).toBe(false);
});

it.each(['account_id', 'project', 'website_host', 'domain_revision'])('retains full checks and removals when %s prohibits prior-proof reuse', async field => {
  const { previous, direct } = fixture();
  const current = { ...scope, [field]: 'changed' };
  const result = await saveStaticPublicationVerification('org', current, {}, previous, direct, true);
  const checks = JSON.parse(io.objects.get(result.verification_checks_key!)!.toString());
  expect(checks).toContainEqual({ route: '/removed/', status: 404 });
  expect(checks.some((check: any) => check.route === '/media/0.jpg')).toBe(true);
  expect(io.read).toHaveBeenCalledTimes(1);
});

it('checks the changes and every page a redirect rule hides when only the control files changed', async () => {
  const { previous, direct } = fixture();
  direct.controls._redirects = Buffer.from('/old-image.jpg /new-image.jpg 301\n/media/7.jpg /new-image.jpg 301\n').toString('base64');
  const observe = vi.fn();
  const result = await saveStaticPublicationVerification('org', scope, {}, previous, direct, true, observe);
  const checks = JSON.parse(io.objects.get(result.verification_checks_key!)!.toString());
  expect(checks.map((check: any) => check.route)).toEqual(expect.arrayContaining(['/', '/removed/', '/old-image.jpg', '/media/7.jpg']));
  expect(checks.some((check: any) => check.route === '/media/0.jpg')).toBe(false);
  expect(observe.mock.calls[0]![0]).toMatchObject({ candidate_checks: checks.length, candidate_sampled: false });
});

it('records that a publication with many changes was checked by sample', async () => {
  const { previous, direct } = fixture();
  for (let i = 0; i < 1000; i++) direct.files[`media/${i}.jpg`] = file(`changed ${i}`);
  const observe = vi.fn();
  const result = await saveStaticPublicationVerification('org', scope, {}, previous, direct, true, observe);
  expect(JSON.parse(io.objects.get(result.verification_checks_key!)!.toString())).toHaveLength(100);
  expect(observe.mock.calls[0]![0]).toMatchObject({ candidate_checks: 100, candidate_sampled: true });
});

it('deduplicates full/changed/probe writes when they have identical content addresses', async () => {
  const direct: DirectReceipt = { format: 1, manifest: {}, controls: {}, files: { '.well-known/typeroll/publication.json': file('marker') } };
  const result = await saveStaticPublicationVerification('org', scope, {}, undefined, direct, true);
  expect(new Set([result.static_checks_key, result.verification_checks_key, result.probe_checks_key]).size).toBe(1);
  expect(io.put).toHaveBeenCalledTimes(1); expect(io.read).not.toHaveBeenCalled();
});

it('keeps archive and older-engine publications on their existing full-list contract', async () => {
  const { previous } = fixture();
  const result = await saveStaticPublicationVerification('org', scope, { 'index.html': Buffer.from('archive') }, previous);
  expect(Object.keys(result)).toEqual(['static_checks_key']); expect(io.put).toHaveBeenCalledTimes(1);
  const checks = JSON.parse(io.objects.get(result.static_checks_key)!.toString());
  expect(checks).toContainEqual({ route: '/', status: 200, sha256: sha256('archive') });
  expect(checks).toContainEqual({ route: '/removed/', status: 404 });
});

it.each([undefined, Buffer.from('{'), Buffer.from('null'), Buffer.from('{}')])('fails closed without publishing references when previous data is unavailable or malformed', async bytes => {
  const { previous, direct } = fixture();
  if (bytes) io.objects.set(previous.static_checks_key, bytes); else io.objects.delete(previous.static_checks_key);
  await expect(saveStaticPublicationVerification('org', scope, {}, previous, direct, true)).rejects.toThrow();
  expect(io.put).not.toHaveBeenCalled();
});

it('rejects a marker outside the probe budget before persisting any list', async () => {
  const { previous, direct } = fixture(); direct.files['.well-known/typeroll/publication.json']!.size = 32 * 1024 * 1024;
  await expect(saveStaticPublicationVerification('org', scope, {}, previous, direct, true)).rejects.toThrow('marker exceeds');
  expect(io.put).not.toHaveBeenCalled();
});

it('drains independent writes before propagating a failed immutable write', async () => {
  const { previous, direct } = fixture();
  let release!: () => void, completed = false, settled = false;
  const pending = new Promise<void>(resolve => { release = resolve; }); let calls = 0;
  io.put.mockImplementation(async () => { if (++calls === 1) throw Error('storage unavailable'); await pending; completed = true; });
  const run = saveStaticPublicationVerification('org', scope, {}, previous, direct, true).finally(() => { settled = true; });
  await vi.waitFor(() => expect(io.put.mock.calls.length).toBeGreaterThan(1));
  expect(settled).toBe(false); release(); await expect(run).rejects.toThrow('storage unavailable'); expect(completed).toBe(true);
});

it('isolates concurrently prepared lists by organization without a shared mutable cache', async () => {
  const a = fixture('org-a'), b = fixture('org-b'); b.direct.files['index.html'] = file('different');
  const [first, second] = await Promise.all([
    saveStaticPublicationVerification('org-a', scope, {}, a.previous, a.direct, true),
    saveStaticPublicationVerification('org-b', scope, {}, b.previous, b.direct, true),
  ]);
  expect(first.static_checks_key).toMatch(/^builds\/org-a\//); expect(second.static_checks_key).toMatch(/^builds\/org-b\//);
  expect(io.objects.get(first.static_checks_key)).not.toEqual(io.objects.get(second.static_checks_key)); expect(io.read).toHaveBeenCalledTimes(2);
});

it('hands the saved lists to the caller for the job summary without another storage read', async () => {
  const { previous, direct } = fixture();
  const observe = vi.fn();
  const result = await saveStaticPublicationVerification('org', scope, {}, previous, direct, true, observe);
  expect(io.read).toHaveBeenCalledTimes(1);
  expect(observe).toHaveBeenCalledTimes(1);
  const lists = observe.mock.calls[0]![0];
  expect(lists.checks).toEqual(JSON.parse(io.objects.get(result.static_checks_key)!.toString()));
  expect(lists.previous).toEqual(JSON.parse(io.objects.get(previous.static_checks_key)!.toString()));
  expect(lists.candidate_checks).toBe(JSON.parse(io.objects.get(result.verification_checks_key!)!.toString()).length);
  expect(lists.public_probes).toBe(JSON.parse(io.objects.get(result.probe_checks_key!)!.toString()).length);
  const first = vi.fn();
  await saveStaticPublicationVerification('org', scope, { 'index.html': Buffer.from('archive') }, undefined, null, false, first);
  expect(first.mock.calls[0]![0]).toMatchObject({ previous: null, candidate_checks: null, public_probes: null });
});
