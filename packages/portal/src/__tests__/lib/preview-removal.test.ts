// Deleting a branch takes its published preview offline
// (lib/publishing/preview-removal.ts). These pin what is removed (the DNS
// record, the preview address and the branch's preview deployments), that main
// and other branches' previews stay, that nothing is removed which Core cannot
// tie to the Site, and that an interrupted removal continues. Cloudflare is a
// fake in memory: no test reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { ProviderError } from '../../lib/publishing/providers.mjs';
import { SITE_PREVIEW_BRANCH } from '../../../../../scripts/lib/static-publication.mjs';

const ORG = 'orgone';
const SITE = 'demo-site';
const ACCOUNT = 'a'.repeat(32);
const SITES_DOMAIN = 'sites.example.com';

const cloudflare = vi.hoisted(() => ({ api: null as null | ((route: string, options?: any) => Promise<any>) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({
  cloudflareClient: vi.fn(async () => (route: string, options?: any) => cloudflare.api!(route, options)),
}));

interface Row { id: string; branch: string; environment: 'preview' | 'production' }
interface Fake {
  project: string | null;
  domains: string[];
  deployments: Row[];
  records: Array<{ id: string; type: string; name: string; content: string }>;
  calls: string[];
  fail?: { match: RegExp; error: Error };
}

function fakeCloudflare(project: string): Fake {
  const state: Fake = { project, domains: [], deployments: [], records: [], calls: [] };
  cloudflare.api = async (route, options = {}) => {
    const method = options.method ?? 'GET';
    state.calls.push(`${method} ${route}`);
    if (state.fail?.match.test(`${method} ${route}`)) throw state.fail.error;
    let match = /^\/zones\?account\.id=([^&]+)&name=([^&]+)/.exec(route);
    if (match) return decodeURIComponent(match[2]!) === SITES_DOMAIN ? [{ id: 'zone-1', name: SITES_DOMAIN, status: 'active', account: { id: ACCOUNT } }] : [];
    match = /^\/zones\/zone-1\/dns_records\?name=([^&]+)/.exec(route);
    if (match) return state.records.filter(record => record.name === decodeURIComponent(match![1]!));
    match = /^\/zones\/zone-1\/dns_records\/([^/?]+)$/.exec(route);
    if (match && method === 'DELETE') { state.records = state.records.filter(record => record.id !== match![1]); return null; }
    match = /^\/accounts\/[a-f0-9]{32}\/pages\/projects\/([a-z0-9-]+)(\/.*)?$/.exec(route);
    if (match) {
      const rest = match[2] ?? '';
      if (state.project !== match[1]) { if (options.missing) return null; throw new ProviderError('Cloudflare', 404, [8000007]); }
      if (!rest) return { name: state.project };
      if (rest === '/domains') return state.domains.map(name => ({ name }));
      const domain = /^\/domains\/(.+)$/.exec(rest);
      if (domain && method === 'DELETE') { state.domains = state.domains.filter(name => name !== decodeURIComponent(domain[1]!)); return null; }
      const list = /^\/deployments\?env=preview&per_page=(\d+)&page=(\d+)$/.exec(rest);
      if (list) {
        const size = Number(list[1]), page = Number(list[2]);
        return state.deployments.filter(row => row.environment === 'preview').slice((page - 1) * size, page * size)
          .map(row => ({ id: row.id, project_name: state.project, environment: row.environment, deployment_trigger: { metadata: { branch: row.branch } } }));
      }
      const deployment = /^\/deployments\/([^?]+)\?force=true$/.exec(rest);
      if (deployment && method === 'DELETE') { state.deployments = state.deployments.filter(row => row.id !== deployment[1]); return null; }
    }
    throw new Error(`Unexpected Cloudflare call ${method} ${route}`);
  };
  return state;
}

async function store() { return (await import('../../lib/datastore')).getStore(); }
async function names() { return (await import('../../lib/publishing/cloudflare-account-claims')).generatedCloudflareNames(ORG, SITE); }
async function removal() { return import('../../lib/publishing/preview-removal'); }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const targetPath = (id: string) => `${paths.site(ORG, SITE)}/publishing_targets/${id}`;

async function seed(options: { connected?: boolean; record?: 'this_site' | 'other_site' } = {}) {
  const s = await store();
  const { connectionPath } = await import('../../lib/publishing/connections');
  const { organizationDomainConfigPath } = await import('../../lib/publishing/domain-config');
  const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
  await s.setDoc(paths.org(ORG), { name: 'Org one' });
  await s.setDoc(paths.site(ORG, SITE), { name: 'Demo site', created_at: '2026-01-01T00:00:00Z', hosting_adapter: 'cloudflare' });
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  await s.setDoc(connectionPath(ORG, 'cloudflare'), {
    status: options.connected === false ? 'disconnected' : 'connected', revision: 'r1',
    cloudflare: { account_id: ACCOUNT, account_name: 'Hosting', bucket: 'b', endpoint: 'https://r2.example.test' },
  });
  await s.setDoc(organizationDomainConfigPath(ORG), { revision: 'd1', default_domain: null, sites_domain: SITES_DOMAIN, media_host: null, dns_mode: 'automatic', verified_at: null });
  const generated = await names();
  await claimCloudflareResource(ORG, ACCOUNT, 'pages_project', generated.pages_project!, { siteId: options.record === 'other_site' ? 'another-site' : SITE });
  return generated;
}

/** The shared preview as the last publication of `versionId` left it. */
async function sharedPreview(api: Fake, generated: Awaited<ReturnType<typeof names>>, versionId: string, extra: { deployments?: number; exists?: boolean } = {}) {
  const s = await store();
  const host = `preview-${generated.site_label}.${SITES_DOMAIN}`;
  if (extra.exists !== false) await s.setDoc(paths.version(ORG, SITE, versionId), { name: versionId, kind: 'branch', created_at: '2026-06-01', deploy_url: `https://${host}` });
  await s.setDoc(targetPath('_site-preview'), { job_id: null, lease_id: null, lease_until: 0, preview_version_id: versionId,
    last_publication: { project: generated.pages_project, account_id: ACCOUNT, branch: SITE_PREVIEW_BRANCH, website_host: host } });
  api.domains.push(`${generated.site_label}.${SITES_DOMAIN}`, host);
  api.records.push(
    { id: 'rec-main', type: 'CNAME', name: `${generated.site_label}.${SITES_DOMAIN}`, content: `${generated.pages_project}.pages.dev` },
    { id: 'rec-preview', type: 'CNAME', name: host, content: `version-typeroll--preview.${generated.pages_project}.pages.dev` },
  );
  api.deployments.push({ id: uuid(900), branch: 'main', environment: 'production' });
  for (let index = 0; index < (extra.deployments ?? 3); index++) api.deployments.push({ id: uuid(index + 1), branch: SITE_PREVIEW_BRANCH, environment: 'preview' });
  return host;
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('the shared preview of a deleted branch', () => {
  it('goes offline: DNS record, preview address and the preview deployments; main stays', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    const host = await sharedPreview(api, generated, 'redesign', { exists: false });
    await (await store()).setDoc(`${paths.site(ORG, SITE)}/live_files/published-redesign`, { ids: [] });

    const result = await (await removal()).removeOrphanedPreviews(ORG, SITE);

    expect(result.status).toBe('removed');
    expect(result.left).toEqual([]);
    expect(api.records.map(record => record.id)).toEqual(['rec-main']);
    expect(api.domains).toEqual([`${generated.site_label}.${SITES_DOMAIN}`]);
    expect(api.deployments).toEqual([{ id: uuid(900), branch: 'main', environment: 'production' }]);
    expect(result.removed.join('\n')).toContain(host);
    expect(await (await store()).getDoc(targetPath('_site-preview'))).toBeNull();
    expect(await (await store()).getDoc(`${paths.site(ORG, SITE)}/live_files/published-redesign`)).toBeNull();
    // Nothing is left to do.
    expect((await (await removal()).removeOrphanedPreviews(ORG, SITE)).status).toBe('none');
  });

  it('stays while its branch exists', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign');

    const { removeOrphanedPreviews, hasRemovablePreviews } = await removal();
    expect(await hasRemovablePreviews(ORG, SITE)).toBe(false);
    expect((await removeOrphanedPreviews(ORG, SITE)).status).toBe('none');
    expect(api.calls).toEqual([]);
    expect(api.deployments).toHaveLength(4);
  });

  it('continues in a later call when there are more deployments than one batch', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign', { exists: false, deployments: 30 });
    const { removeOrphanedPreviews, PREVIEW_DEPLOYMENT_BATCH } = await removal();

    const first = await removeOrphanedPreviews(ORG, SITE);
    expect(first.status).toBe('pending');
    expect(api.deployments.filter(row => row.environment === 'preview')).toHaveLength(30 - PREVIEW_DEPLOYMENT_BATCH);
    expect(await (await store()).getDoc(targetPath('_site-preview'))).not.toBeNull();

    const second = await removeOrphanedPreviews(ORG, SITE);
    expect(second.status).toBe('removed');
    expect(api.deployments).toHaveLength(1);
  });

  it('waits while a publication still works on the preview', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign', { exists: false });
    const s = await store();
    await s.setDoc(paths.deploy(ORG, SITE, 'job-1'), { status: 'running', version_id: 'other', started_at: new Date().toISOString() });
    await s.updateDoc(targetPath('_site-preview'), { job_id: 'job-1' });

    expect((await (await removal()).removeOrphanedPreviews(ORG, SITE)).status).toBe('pending');
    expect(api.calls).toEqual([]);
  });

  it('is retried after a provider failure, and the target is free again', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign', { exists: false });
    api.fail = { match: /\/deployments\?/, error: new ProviderError('Cloudflare', 503, []) };
    const { removeOrphanedPreviews } = await removal();

    expect((await removeOrphanedPreviews(ORG, SITE)).status).toBe('pending');
    api.fail = undefined;
    expect((await removeOrphanedPreviews(ORG, SITE)).status).toBe('removed');
    expect(api.deployments).toHaveLength(1);
  });
});

describe('what Typeroll leaves and reports', () => {
  it('a preview in an account that is not connected now', async () => {
    const generated = await seed({ connected: false });
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign', { exists: false });
    const { removeOrphanedPreviews, hasRemovablePreviews } = await removal();

    const result = await removeOrphanedPreviews(ORG, SITE);
    expect(result.status).toBe('left');
    expect(result.left[0]).toContain('not connected');
    expect(result.left[0]).toContain(generated.pages_project);
    expect(api.calls).toEqual([]);
    // Not tried again on its own, but reported again, and tried when a person asks.
    expect(await hasRemovablePreviews(ORG, SITE)).toBe(false);
    expect((await removeOrphanedPreviews(ORG, SITE)).left).toHaveLength(1);
    const { connectionPath } = await import('../../lib/publishing/connections');
    await (await store()).updateDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected' });
    expect((await removeOrphanedPreviews(ORG, SITE, { retryLeft: true })).status).toBe('removed');
  });

  it('a project recorded for another site, or one that is not the site\'s own', async () => {
    const generated = await seed({ record: 'other_site' });
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign', { exists: false });
    const { removeOrphanedPreviews } = await removal();
    expect((await removeOrphanedPreviews(ORG, SITE)).status).toBe('left');
    expect(api.calls).toEqual([]);

    await (await store()).updateDoc(targetPath('_site-preview'), { last_publication: { project: 'someone-elses-project' }, preview_removal: null });
    const foreign = await removeOrphanedPreviews(ORG, SITE, { retryLeft: true });
    expect(foreign.status).toBe('left');
    expect(api.calls).toEqual([]);
    expect(api.deployments).toHaveLength(4);
  });

  it('an address Core did not generate for the site: only the deployments go', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign', { exists: false });
    api.domains.push('www.customer.example');
    await (await store()).updateDoc(targetPath('_site-preview'), { last_publication: { website_host: 'www.customer.example' } });

    const result = await (await removal()).removeOrphanedPreviews(ORG, SITE);
    expect(result.status).toBe('removed');
    expect(api.domains).toContain('www.customer.example');
    expect(api.records).toHaveLength(2);
    expect(api.deployments).toHaveLength(1);
  });
});

describe('an older preview with its own address', () => {
  async function legacy(api: Fake, generated: Awaited<ReturnType<typeof names>>, versionId: string, version: Record<string, unknown> | null) {
    const { digest } = await import('../../lib/publishing/providers.mjs');
    const s = await store();
    const host = `v-${digest(versionId).slice(0, 8)}-${generated.site_label}.${SITES_DOMAIN}`;
    if (version) await s.setDoc(paths.version(ORG, SITE, versionId), { name: versionId, kind: 'branch', created_at: '2026-06-01', ...version });
    await s.setDoc(targetPath(versionId), { job_id: 'old-job', lease_id: null, lease_until: 0,
      last_publication: { project: generated.pages_project, account_id: ACCOUNT, branch: `version-${versionId}`, website_host: host } });
    api.domains.push(host);
    api.records.push({ id: `rec-${versionId}`, type: 'CNAME', name: host, content: `version-${versionId}.${generated.pages_project}.pages.dev` });
    api.deployments.push({ id: uuid(100 + api.deployments.length), branch: `version-${versionId}`, environment: 'preview' });
    return host;
  }

  it('goes when its branch is gone or has published to the shared preview since, and stays while the branch points at it', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    await legacy(api, generated, 'gone', null);
    await legacy(api, generated, 'moved', { deploy_url: `https://preview-${generated.site_label}.${SITES_DOMAIN}` });
    const kept = await legacy(api, generated, 'kept', {});
    await (await store()).updateDoc(paths.version(ORG, SITE, 'kept'), { deploy_url: `https://${kept}` });
    // An address Core cannot read as the shared preview never counts as "moved".
    await legacy(api, generated, 'other', { deploy_url: `https://abc123.${generated.pages_project}.pages.dev` });
    await legacy(api, generated, 'unset', {});

    const result = await (await removal()).removeOrphanedPreviews(ORG, SITE);

    expect(result.status).toBe('removed');
    expect(api.domains).toHaveLength(3);
    expect(api.domains).toContain(kept);
    expect(api.records.map(record => record.id)).toEqual(['rec-kept', 'rec-other', 'rec-unset']);
    expect(api.deployments.map(row => row.branch)).toEqual(['version-kept', 'version-other', 'version-unset']);
    const s = await store();
    expect(await s.getDoc(targetPath('gone'))).toBeNull();
    expect(await s.getDoc(targetPath('moved'))).toBeNull();
    expect(await s.getDoc(targetPath('kept'))).not.toBeNull();
  });
});

describe('targets that never published', () => {
  it('go without a provider call, and a pass stops starting work when its time is up', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    const s = await store();
    for (let index = 0; index < 40; index++) await s.setDoc(targetPath(`dry-${index}`), { job_id: `job-${index}`, lease_id: null, lease_until: 0 });
    await s.setDoc(targetPath('held'), { job_id: 'job-x', lease_id: 'l', lease_until: Date.now() + 60_000 });
    const { removeOrphanedPreviews } = await removal();

    expect((await removeOrphanedPreviews(ORG, SITE, { budgetMs: -1 })).status).toBe('pending');
    expect(await s.listDocs(`${paths.site(ORG, SITE)}/publishing_targets`)).toHaveLength(41);

    expect((await removeOrphanedPreviews(ORG, SITE)).status).toBe('pending');
    expect((await s.listDocs(`${paths.site(ORG, SITE)}/publishing_targets`)).map(doc => doc.id)).toEqual(['held']);
    expect(api.calls).toEqual([]);
  });
});

describe('scheduled removal', () => {
  it('asks to run again while something is pending, and stops when done or after a day', async () => {
    const generated = await seed();
    const api = fakeCloudflare(generated.pages_project!);
    await sharedPreview(api, generated, 'redesign', { exists: false, deployments: 30 });
    const { runScheduledPreviewRemoval } = await removal();
    const now = Date.now();
    const source = paths.site(ORG, SITE);

    expect(await runScheduledPreviewRemoval(source, { requested_at: now }, now)).toBeGreaterThan(now);
    expect(await runScheduledPreviewRemoval(source, { requested_at: now }, now + 1)).toBeNull();
    expect(api.deployments).toHaveLength(1);

    await sharedPreview(api, generated, 'again', { exists: false, deployments: 30 });
    expect(await runScheduledPreviewRemoval(source, { requested_at: now - 25 * 3600_000 }, now + 2)).toBeNull();
  });
});
