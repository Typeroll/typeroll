// Deleting a site takes its test address offline: the Cloudflare Pages project
// Core created for exactly this site, its generated custom domains and the DNS
// records Core made for them (lib/publishing/site-unpublish.ts, called from
// lib/site-deletion.ts). These pin that only such a project is removed, never
// one Core cannot prove is this site's or one that serves another hostname,
// that the removal is idempotent and resumable, and that the Git repository
// is always left. Cloudflare is a fake in memory: no test reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { ProviderError } from '../../lib/publishing/providers.mjs';

const ORG = 'orgone';
const SITE = 'demo-site';
const ACCOUNT = 'a'.repeat(32);
const SITES_DOMAIN = 'sites.example.com';
const ARCHIVED = { status: 'archived' as const, archived_at: '2026-11-01T00:00:00Z', archived_by: 'owner' };

const cloudflare = vi.hoisted(() => ({ api: null as null | ((route: string, options?: any) => Promise<any>) }));
vi.mock('../../lib/publishing/cloudflare-oauth', () => ({
  cloudflareClient: vi.fn(async () => (route: string, options?: any) => cloudflare.api!(route, options)),
}));

interface FakeCloudflare {
  projects: Map<string, { name: string; canonical_deployment?: { id: string }; domains: string[]; deployments: string[]; refuseDelete?: number }>;
  records: Array<{ id: string; type: string; name: string; content: string; proxied: boolean }>;
  calls: Array<{ method: string; route: string }>;
  failNext?: { match: RegExp; error: Error };
  /** The account holds no zone for the sites domain (for example it moved to another account). */
  zoneMissing?: boolean;
}

function fakeCloudflare(): FakeCloudflare {
  const state: FakeCloudflare = { projects: new Map(), records: [], calls: [] };
  cloudflare.api = async (route, options = {}) => {
    const method = options.method ?? 'GET';
    state.calls.push({ method, route });
    if (state.failNext && state.failNext.match.test(`${method} ${route}`)) {
      const { error } = state.failNext;
      state.failNext = undefined;
      throw error;
    }
    const notFound = () => { if (options.missing) return null; throw new ProviderError('Cloudflare', 404, [8000007]); };
    let match = /^\/zones\?account\.id=([^&]+)&name=([^&]+)/.exec(route);
    if (match) {
      const name = decodeURIComponent(match[2]!);
      return name === SITES_DOMAIN && !state.zoneMissing ? [{ id: 'zone-1', name, status: 'active', account: { id: decodeURIComponent(match[1]!) } }] : [];
    }
    match = /^\/zones\/zone-1\/dns_records\?name=([^&]+)/.exec(route);
    if (match) return state.records.filter(record => record.name === decodeURIComponent(match![1]!));
    match = /^\/zones\/zone-1\/dns_records\/([^/?]+)$/.exec(route);
    if (match && method === 'DELETE') {
      const before = state.records.length;
      state.records = state.records.filter(record => record.id !== decodeURIComponent(match![1]!));
      return before === state.records.length ? notFound() : { id: match[1] };
    }
    match = /^\/accounts\/([a-f0-9]{32})\/pages\/projects\/([a-z0-9-]+)(\/.*)?$/.exec(route);
    if (match) {
      const project = state.projects.get(match[2]!);
      const rest = match[3] ?? '';
      if (!project) return notFound();
      if (!rest && method === 'GET') return { name: project.name, canonical_deployment: project.canonical_deployment };
      if (!rest && method === 'DELETE') {
        if (project.refuseDelete) throw new ProviderError('Cloudflare', project.refuseDelete, [8000000]);
        if (project.deployments.length > 100) throw new ProviderError('Cloudflare', 400, [8000076]);
        state.projects.delete(match[2]!);
        return null;
      }
      if (rest === '/domains') return project.domains.map(name => ({ name }));
      const domain = /^\/domains\/(.+)$/.exec(rest);
      if (domain && method === 'DELETE') {
        const name = decodeURIComponent(domain[1]!);
        if (!project.domains.includes(name)) return notFound();
        project.domains = project.domains.filter(item => item !== name);
        return null;
      }
      if (rest.startsWith('/deployments?')) {
        const rows = project.deployments.slice(0, 25).map(id => ({ id }));
        return options.envelope ? { result: rows.slice(0, 1), result_info: { total_count: project.deployments.length } } : rows;
      }
      const deployment = /^\/deployments\/([^?]+)\?force=true$/.exec(rest);
      if (deployment && method === 'DELETE') {
        project.deployments = project.deployments.filter(id => id !== decodeURIComponent(deployment[1]!));
        return null;
      }
    }
    throw new Error(`Unexpected Cloudflare call ${method} ${route}`);
  };
  return state;
}

async function store() { return (await import('../../lib/datastore')).getStore(); }
async function names() { return (await import('../../lib/publishing/cloudflare-account-claims')).generatedCloudflareNames(ORG, SITE); }
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

/** A site Core published to its own Pages project in the Organization's connected account. */
async function seed(options: { site?: Partial<Site>; record?: 'this_site' | 'other_site' | 'none'; connected?: boolean } = {}) {
  const s = await store();
  const { connectionPath } = await import('../../lib/publishing/connections');
  const { organizationDomainConfigPath } = await import('../../lib/publishing/domain-config');
  await s.setDoc(paths.org(ORG), { name: 'Org one' });
  await s.setDoc(paths.site(ORG, SITE), { name: 'Demo site', created_at: '2026-01-01T00:00:00Z', hosting_adapter: 'cloudflare', lifecycle: ARCHIVED, git_repository: 'demo-site', ...options.site });
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  await s.setDoc(paths.page(ORG, SITE, 'home'), { title: 'Home', slug: '' });
  await s.setDoc(paths.deploy(ORG, SITE, 'd1'), { status: 'success' });
  await s.setDoc(connectionPath(ORG, 'cloudflare'), {
    status: options.connected === false ? 'disconnected' : 'connected', revision: 'r1',
    cloudflare: { account_id: ACCOUNT, account_name: 'Hosting', bucket: 'b', endpoint: 'https://r2.example.test' },
  });
  await s.setDoc(organizationDomainConfigPath(ORG), { revision: 'd1', default_domain: null, sites_domain: SITES_DOMAIN, media_host: null, dns_mode: 'automatic', verified_at: null });
  const { claimCloudflareResource } = await import('../../lib/publishing/cloudflare-account-claims');
  const generated = await names();
  if ((options.record ?? 'this_site') !== 'none') {
    await claimCloudflareResource(ORG, ACCOUNT, 'pages_project', generated.pages_project!, { siteId: options.record === 'other_site' ? 'another-site' : SITE });
  }
}

/** The project in Cloudflare as Core's publications left it. */
function publishedProject(api: FakeCloudflare, generated: Awaited<ReturnType<typeof names>>, extra: { domains?: string[]; deployments?: number } = {}) {
  const main = `${generated.site_label}.${SITES_DOMAIN}`;
  const preview = `preview-${generated.site_label}.${SITES_DOMAIN}`;
  const deployments = Array.from({ length: extra.deployments ?? 3 }, (_, index) => uuid(index + 1));
  api.projects.set(generated.pages_project!, { name: generated.pages_project!, canonical_deployment: { id: deployments[0]! }, domains: [main, preview, ...(extra.domains ?? [])], deployments });
  api.records.push(
    { id: 'rec-main', type: 'CNAME', name: main, content: `${generated.pages_project}.pages.dev`, proxied: true },
    { id: 'rec-preview', type: 'CNAME', name: preview, content: `typeroll-site-preview.${generated.pages_project}.pages.dev`, proxied: true },
    // Not Core's: another target under the same name is never touched.
    { id: 'rec-other', type: 'TXT', name: main, content: 'verification=keep', proxied: false },
  );
  return { main, preview };
}

async function inventory() {
  const { siteDeletionInventory } = await import('../../lib/site-deletion');
  const site = (await (await store()).getDoc<Site>(paths.site(ORG, SITE)))!;
  return siteDeletionInventory(ORG, { ...site, id: SITE }, `/api/v1/sites/${SITE}/deletion`);
}

async function confirm(digest: string, operationBudget?: number) {
  const { deleteSite } = await import('../../lib/site-deletion');
  const site = (await (await store()).getDoc<Site>(paths.site(ORG, SITE)))!;
  return deleteSite({ orgId: ORG, site: { ...site, id: SITE }, body: { confirm_site_id: SITE, confirm_digest: digest }, actor: { user_id: 'owner', key_prefix: 'p' }, confirmPath: `/api/v1/sites/${SITE}/deletion`, ...(operationBudget ? { operationBudget } : {}) });
}

async function setConnected(connected: boolean) {
  const { connectionPath } = await import('../../lib/publishing/connections');
  await (await store()).updateDoc(connectionPath(ORG, 'cloudflare'), { status: connected ? 'connected' : 'disconnected' });
}

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
});
afterEach(() => { vi.restoreAllMocks(); });

describe('which Pages project deletion may remove', () => {
  it('lists the project Core created for this site under also_removed, and the Git repository as untouched', async () => {
    await seed();
    const generated = await names();
    const inv = await inventory();
    expect(inv.status).toBe('ready');
    expect(inv.also_removed).toContainEqual(expect.objectContaining({ kind: 'pages_project', name: generated.pages_project }));
    expect(inv.also_removed.find(item => item.kind === 'pages_project')!.message).toContain(`${generated.site_label}.${SITES_DOMAIN}`);
    expect(inv.untouched.map(item => item.kind)).toEqual(expect.arrayContaining(['git_repository', 'build_engine']));
    expect(inv.untouched.map(item => item.kind)).not.toContain('pages_project');
  });

  it.each([
    ['a migrated site\'s own project', { site: { publishing_migration: { account_id: ACCOUNT, project: 'customer-project', website_host: 'www.example.com', previous_deployment_id: 'x', hosting_group_id: 'default', migrated_at: '2026-01-01' } } }, 'existed before Typeroll'],
    ['a project recorded for another site', { record: 'other_site' as const }, 'do not show this Cloudflare Pages project as created for this site'],
    ['a project without an ownership record', { record: 'none' as const }, 'no record that it created this project'],
    ['a project in an account the Hosting Group is no longer connected to', { connected: false }, 'not connected'],
  ])('leaves %s untouched and says why', async (_label, options, reason) => {
    await seed(options);
    const inv = await inventory();
    expect(inv.also_removed.map(item => item.kind)).not.toContain('pages_project');
    expect(inv.untouched.find(item => item.kind === 'pages_project')!.message).toContain(reason);
  });

  it('does not promise a removal it could not read the records for', async () => {
    await seed();
    const s = await store();
    const getDoc = s.getDoc.bind(s);
    vi.spyOn(s, 'getDoc').mockImplementation(async (path: string) => {
      if (path.startsWith('publishing_account_resources/')) throw new Error('datastore unavailable');
      return getDoc(path);
    });
    const inv = await inventory();
    expect(inv.also_removed.map(item => item.kind)).not.toContain('pages_project');
    expect(inv.untouched.find(item => item.kind === 'pages_project')!.message).toContain('could not read its records');
  });

  it('decides from Core\'s records alone: reading the inventory calls no provider', async () => {
    await seed();
    const api = fakeCloudflare();
    await inventory();
    expect(api.calls).toEqual([]);
  });
});

describe('removing it as part of the deletion', () => {
  it('removes Core\'s DNS records, the generated domains and the project before any document, and keeps the rest', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    const { main, preview } = publishedProject(api, generated);
    const inv = await inventory();
    const res = await confirm(inv.digest);
    expect(res.status).toBe(200);

    expect(api.projects.has(generated.pages_project!)).toBe(false);
    expect(api.records.map(record => record.id)).toEqual(['rec-other']);
    const deletes = api.calls.filter(call => call.method === 'DELETE').map(call => call.route);
    // Traffic first, then the domains, then the project.
    expect(deletes.findIndex(route => route.includes('dns_records'))).toBeLessThan(deletes.findIndex(route => route.includes('/domains/')));
    expect(deletes[deletes.length - 1]).toBe(`/accounts/${ACCOUNT}/pages/projects/${generated.pages_project}`);
    expect(deletes).not.toEqual(expect.arrayContaining([expect.stringMatching(/github|repos/)]));

    expect(res.body.pages_project).toMatchObject({ status: 'removed', project: generated.pages_project });
    expect((res.body.pages_project as { removed: string[] }).removed).toEqual(expect.arrayContaining([
      `Custom domain ${main} on ${generated.pages_project}`, `Custom domain ${preview} on ${generated.pages_project}`, `Cloudflare Pages project ${generated.pages_project}`,
    ]));
    expect((res.body.untouched as Array<{ kind: string }>).map(item => item.kind)).toContain('git_repository');
    expect((res.body.also_removed as Array<{ kind: string }>).map(item => item.kind)).toContain('pages_project');
    const audit = await (await store()).getDoc<{ pages_project: { status: string } }>(paths.siteDeletion(ORG, res.body.audit_id as string));
    expect(audit?.pages_project.status).toBe('removed');
  });

  it('acts on the confirmed inventory only: a project it kept is not removed when the account is reconnected mid-run', async () => {
    await seed({ connected: false });
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    const inv = await inventory();
    expect(inv.untouched.find(item => item.kind === 'pages_project')).toBeTruthy();
    const partial = await confirm(inv.digest, 1);
    expect(partial.status).toBe(202);
    await setConnected(true);
    // Read now, the project would be removable; the confirmed run must not change course.
    expect((await inventory()).also_removed.map(item => item.kind)).toContain('pages_project');
    const done = await confirm(inv.digest);
    expect(done.status).toBe(200);
    expect(api.calls).toEqual([]);
    expect(api.projects.has(generated.pages_project!)).toBe(true);
    expect((done.body.also_removed as Array<{ kind: string }>).map(item => item.kind)).not.toContain('pages_project');
    expect((done.body.untouched as Array<{ kind: string; message: string }>).find(item => item.kind === 'pages_project')!.message).toContain('confirmed inventory kept');
    const audit = await (await store()).getDoc<{ pages_project_plan: unknown }>(paths.siteDeletion(ORG, done.body.audit_id as string));
    expect(audit?.pages_project_plan).toBeNull();
  });

  it('removes the confirmed project even when it would no longer be removable, before any document', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    const inv = await inventory();
    expect((await confirm(inv.digest, 1)).status).toBe(202);
    expect(api.projects.has(generated.pages_project!)).toBe(false);
    const audit = await (await store()).getDoc<{ pages_project_plan: { project: string }; pages_project: { status: string } }>(paths.siteDeletion(ORG, (await inventory()).deletion!.audit_id));
    expect(audit).toMatchObject({ pages_project_plan: { project: generated.pages_project }, pages_project: { status: 'removed' } });
  });

  it('answers a retryable 503 when a datastore read fails during the removal, and continues', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    const inv = await inventory();
    const s = await store();
    const getDoc = s.getDoc.bind(s);
    let reads = 0;
    const spy = vi.spyOn(s, 'getDoc').mockImplementation(async (path: string) => {
      // The inventory reads the connection first; the removal's own read fails.
      if (path.endsWith('/publishing_connections/cloudflare') && ++reads === 2) throw new Error('datastore unavailable');
      return getDoc(path);
    });
    const refused = await confirm(inv.digest);
    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({ code: 'pages_project_unreachable', details: { retryable: true } });
    expect(String(refused.body.error)).toContain('disconnect the Hosting Group\'s Cloudflare connection');
    expect(await s.getDoc(paths.page(ORG, SITE, 'home'))).not.toBeNull();
    spy.mockRestore();

    const done = await confirm(inv.digest);
    expect(done.status).toBe(200);
    expect(done.body.pages_project).toMatchObject({ status: 'removed' });
    expect(api.projects.size).toBe(0);
  });

  it('reports another refusal of the project deletion as left, without deleting deployments', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    api.projects.get(generated.pages_project!)!.refuseDelete = 409;
    const inv = await inventory();
    const res = await confirm(inv.digest);
    expect(res.status).toBe(200);
    expect(res.body.pages_project).toMatchObject({ status: 'left' });
    expect(api.calls.some(call => call.method === 'DELETE' && call.route.includes('/deployments/'))).toBe(false);
    expect((res.body.also_removed as Array<{ kind: string }>).map(item => item.kind)).not.toContain('pages_project');
    expect((res.body.untouched as Array<{ kind: string; message: string }>).find(item => item.kind === 'pages_project')!.message).toContain('HTTP 409');
  });

  it('leaves a project that serves another hostname, and still deletes the site', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated, { domains: ['www.customer.example'] });
    const inv = await inventory();
    const res = await confirm(inv.digest);
    expect(res.status).toBe(200);
    // Nothing in Cloudflare changed.
    expect(api.calls.filter(call => call.method === 'DELETE')).toEqual([]);
    expect(api.projects.get(generated.pages_project!)!.domains).toContain('www.customer.example');
    expect(api.records).toHaveLength(3);
    const untouched = (res.body.untouched as Array<{ kind: string; message: string }>).find(item => item.kind === 'pages_project');
    expect(untouched!.message).toContain('www.customer.example');
    expect((res.body.also_removed as Array<{ kind: string }>).map(item => item.kind)).not.toContain('pages_project');
    expect(await (await store()).getDoc(paths.site(ORG, SITE))).toBeNull();
  });

  it('stops before any document when Cloudflare does not answer, and the same request continues', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    const inv = await inventory();
    api.failNext = { match: /^DELETE \/accounts\/.*\/domains\//, error: new ProviderError('Cloudflare', 503) };
    const refused = await confirm(inv.digest);
    expect(refused.status).toBe(503);
    expect(refused.body).toMatchObject({ code: 'pages_project_unreachable', details: { retryable: true } });
    expect(await (await store()).getDoc(paths.page(ORG, SITE, 'home'))).not.toBeNull();

    const done = await confirm(inv.digest);
    expect(done.status).toBe(200);
    expect(api.projects.size).toBe(0);
    expect(done.body.audit_id).toBe(refused.body.details && (refused.body.details as { audit_id: string }).audit_id);
  });

  it('waits for a publication that is still running before removing the project', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    await (await store()).setDoc(paths.deploy(ORG, SITE, 'd2'), { status: 'running', started_at: new Date().toISOString() });
    const inv = await inventory();
    const refused = await confirm(inv.digest);
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'publication_in_progress', details: { job_id: 'd2', retryable: true } });
    expect(api.calls.filter(call => call.method === 'DELETE')).toEqual([]);
    expect(await (await store()).getDoc(paths.page(ORG, SITE, 'home'))).not.toBeNull();

    await (await store()).updateDoc(paths.deploy(ORG, SITE, 'd2'), { status: 'succeeded' });
    expect((await confirm(inv.digest)).status).toBe(200);
    expect(api.projects.size).toBe(0);
  });

  it('reports a project Cloudflare refuses to let Typeroll delete, and finishes the deletion', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    const inv = await inventory();
    api.failNext = { match: /^GET \/accounts\/[a-f0-9]+\/pages\/projects\/[a-z0-9-]+$/, error: new ProviderError('Cloudflare', 403, [10000]) };
    const res = await confirm(inv.digest);
    expect(res.status).toBe(200);
    expect(res.body.pages_project).toMatchObject({ status: 'left' });
    expect((res.body.untouched as Array<{ kind: string; message: string }>).find(item => item.kind === 'pages_project')!.message).toContain('Delete the project in Cloudflare');
    expect(api.projects.has(generated.pages_project!)).toBe(true);
  });

  it('deletes old deployments in bounded batches when Cloudflare refuses a project with many, keeping the production one', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated, { deployments: 130 });
    const inv = await inventory();
    const statuses: number[] = [];
    let res = await confirm(inv.digest);
    statuses.push(res.status);
    for (let i = 0; i < 10 && res.status === 202; i++) { res = await confirm(inv.digest); statuses.push(res.status); }
    expect(res.status).toBe(200);
    expect(statuses.filter(status => status === 202).length).toBeGreaterThanOrEqual(2);
    expect(api.projects.has(generated.pages_project!)).toBe(false);
    // The canonical production deployment was never deleted on its own.
    expect(api.calls.some(call => call.method === 'DELETE' && call.route.includes(`/deployments/${uuid(1)}`))).toBe(false);
  });

  it('names the addresses whose DNS records it could not read, so their records are removed by hand', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    const { main, preview } = publishedProject(api, generated);
    api.zoneMissing = true;
    const inv = await inventory();
    const res = await confirm(inv.digest);
    expect(res.status).toBe(200);
    expect(api.projects.has(generated.pages_project!)).toBe(false);
    expect(api.calls.some(call => call.method === 'DELETE' && call.route.includes('dns_records'))).toBe(false);
    const left = (res.body.pages_project as { left: string[] }).left;
    for (const host of [main, preview]) {
      expect(left).toEqual(expect.arrayContaining([expect.stringMatching(new RegExp(`no DNS zone for ${host.replaceAll('.', '\\.')} .*CNAME record to ${generated.pages_project}\\.pages\\.dev`))]));
    }
  });

  it('is idempotent: a project already gone still has its DNS records removed', async () => {
    await seed();
    const api = fakeCloudflare();
    const generated = await names();
    publishedProject(api, generated);
    api.projects.clear();
    const inv = await inventory();
    const res = await confirm(inv.digest);
    expect(res.status).toBe(200);
    expect(res.body.pages_project).toMatchObject({ status: 'removed' });
    expect(api.records.map(record => record.id)).toEqual(['rec-other']);
  });
});
