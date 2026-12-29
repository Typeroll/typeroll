// Tests for /v1/versions + /v1/deploy* endpoints.

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import type { APIRoute } from 'astro';
import type { Site, SiteVersion } from '@typeroll/shared';

// Test API acceptance without a detached local worker outliving its fixture.
// Runner and queue execution have separate integration coverage.
const enqueue = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../lib/deploy/queue', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/deploy/queue')>(),
  getDeployQueue: () => ({enqueue}),
}));
// Publishing setup (connections, build engine) has its own coverage in publishing-readiness.
vi.mock('../../lib/publishing/readiness', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/publishing/readiness')>(),
  publishingReadiness: async () => ({ ready: true, mode: 'customer_git', required: [] }),
}));
const ORG = 'orgone';
const SITE = 'mysite';

async function setup(): Promise<{ token: string }> {
  makeTmpFixtures();
  await resetDatastore();
  enqueue.mockClear();
  const { getStore } = await import('../../lib/datastore');
  await getStore().setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: new Date().toISOString() } satisfies Partial<Site>);
  await getStore().setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), {
    name: 'Main', kind: 'main', created_at: new Date().toISOString(), robots_blocked: false,
  } satisfies Partial<SiteVersion>);
  const { createApiKey } = await import('../../lib/api-keys');
  const { token } = await createApiKey({ orgId: ORG, siteId: SITE, name: 'test', createdBy: 'admin@example.com' });
  return { token };
}

interface CallInit { headers?: HeadersInit; body?: unknown }
async function callRoute(
  routeImport: Promise<Partial<Record<'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', APIRoute>>>,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  params: Record<string, string>,
  init?: CallInit,
): Promise<Response> {
  const mod = await routeImport;
  const handler = mod[method];
  if (!handler) throw new Error(`No ${method} handler`);
  const body = init?.body != null && typeof init.body !== 'string' ? JSON.stringify(init.body) : (init?.body as string | undefined);
  const req = new Request(url, {
    method,
    headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) },
    body,
  });
  return handler({ request: req, params, cookies: { get: () => undefined } as any, locals: {} as any } as any) as Promise<Response>;
}
function bearer(token: string): HeadersInit { return { authorization: `Bearer ${token}` }; }

describe('versions endpoints', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('GET / always includes main', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/versions/index'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/versions`,
      { siteId: SITE },
      { headers: bearer(token) },
    );
    const body = await res.json() as { versions: Array<{ id: string }> };
    expect(body.versions.map((v) => v.id)).toContain(MAIN_VERSION_ID);
  });

  it('lists a metadata-only Main after publication and preserves its deployment fields', async () => {
    const { token } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.version(ORG, SITE, 'main'), { deploy_url: 'https://synthetic.example', last_deployed_at: '2026-09-14T10:00:00Z' });
    await getStore().setDoc(paths.version(ORG, SITE, 'redesign'), { name: 'Redesign', kind: 'branch', base_version_id: 'main', robots_blocked: true });
    const response = await callRoute(import('../../pages/api/v1/sites/[siteId]/versions/index'), 'GET', `http://localhost/api/v1/sites/${SITE}/versions`, { siteId: SITE }, { headers: bearer(token) });
    expect(response.status).toBe(200);
    const { versions } = await response.json();
    expect(versions.map((version: SiteVersion) => version.id)).toEqual(['main', 'redesign']);
    expect(versions[0]).toMatchObject({ name: 'Main', kind: 'main', deploy_url: 'https://synthetic.example', last_deployed_at: '2026-09-14T10:00:00Z' });
    expect(versions[1]).toMatchObject({ name: 'Redesign', base_version_id: 'main', robots_blocked: true });
  });

  it('POST / creates a branch with robots_blocked=true', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/versions/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/versions`,
      { siteId: SITE },
      { headers: bearer(token), body: { name: 'Pricing refresh' } },
    );
    expect(res.status).toBe(201);
    const body = await res.json() as { version: { id: string; robots_blocked: boolean; kind: string } };
    expect(body.version.id).toBe('pricing-refresh');
    expect(body.version.robots_blocked).toBe(true);
    expect(body.version.kind).toBe('branch');
  });

  it('POST / rejects "main" as a name slug', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/versions/index'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/versions`,
      { siteId: SITE },
      { headers: bearer(token), body: { name: 'main' } },
    );
    expect(res.status).toBe(400);
  });

  it('GET /main returns the main version doc', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/versions/[versionId]'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/versions/main`,
      { siteId: SITE, versionId: 'main' },
      { headers: bearer(token) },
    );
    const body = await res.json() as { version: { id: string; kind: string } };
    expect(body.version.id).toBe(MAIN_VERSION_ID);
    expect(body.version.kind).toBe('main');
  });

  it('DELETE / refuses to remove main', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/versions/[versionId]'),
      'DELETE',
      `http://localhost/api/v1/sites/${SITE}/versions/main`,
      { siteId: SITE, versionId: 'main' },
      { headers: bearer(token) },
    );
    expect(res.status).toBe(400);
  });

  it('DELETE / removes a branch', async () => {
    const { token } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.version(ORG, SITE, 'feature'), {
      name: 'Feature', kind: 'branch', base_version_id: MAIN_VERSION_ID,
      created_at: new Date().toISOString(), robots_blocked: true,
    } satisfies Partial<SiteVersion>);
    await getStore().setDoc(paths.page(ORG, SITE, 'home', 'feature'), {
      title: 'Branch-only page override', slug: '', status: 'draft', content_mode: 'blocks', blocks: [],
    });

    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/versions/[versionId]'),
      'DELETE',
      `http://localhost/api/v1/sites/${SITE}/versions/feature`,
      { siteId: SITE, versionId: 'feature' },
      { headers: bearer(token) },
    );
    expect(res.status).toBe(200);
    // Nothing of the branch was published, so nothing was online.
    expect((await res.json()).preview).toEqual({ status: 'none', removed: [], left: [] });
    expect(await getStore().getDoc(paths.version(ORG, SITE, 'feature'))).toBeNull();
    expect(await getStore().getDoc(paths.page(ORG, SITE, 'home', 'feature'))).toBeNull();
  });

  it('DELETE / refuses a branch whose publication is still running', async () => {
    const { token } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.version(ORG, SITE, 'feature'), { name: 'Feature', kind: 'branch', created_at: new Date().toISOString() });
    await getStore().setDoc(paths.deploy(ORG, SITE, 'job-1'), { status: 'running', version_id: 'feature', started_at: new Date().toISOString() });

    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/versions/[versionId]'),
      'DELETE',
      `http://localhost/api/v1/sites/${SITE}/versions/feature`,
      { siteId: SITE, versionId: 'feature' },
      { headers: bearer(token) },
    );
    expect(res.status).toBe(409);
    expect((await res.json()).code).toBe('publication_in_progress');
    expect(await getStore().getDoc(paths.version(ORG, SITE, 'feature'))).not.toBeNull();
  });
});

describe('POST /v1/.../deploy', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('requires explicit confirmation for unsaved content and never saves it', async () => {
    const { token } = await setup();
    const { getStore } = await import('../../lib/datastore');
    await getStore().setDoc(paths.workingCopy(ORG,SITE,'page:test',MAIN_VERSION_ID), {kind:'page',target_id:'test',fields:{title:'Unsaved title'},updated_at:'now'});
    const route = import('../../pages/api/v1/sites/[siteId]/deploy');
    const invoke = (body: unknown) => callRoute(route,'POST',`http://localhost/api/v1/sites/${SITE}/deploy`,{siteId:SITE},{headers:bearer(token),body});
    const denied = await invoke({});
    expect(denied.status).toBe(409);
    expect(await denied.json()).toMatchObject({code:'unsaved_content',unsaved:[{kind:'page',id:'test'}]});
    expect(await getStore().listDocs(paths.deploys(ORG,SITE))).toHaveLength(0);
    const accepted = await invoke({allow_unsaved:true});
    expect(accepted.status).toBe(202);
    expect(await getStore().getDoc(paths.workingCopy(ORG,SITE,'page:test',MAIN_VERSION_ID))).toMatchObject({fields:{title:'Unsaved title'}});
  });

  it('enqueues a job and returns a job_id', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/deploy'),
      'POST',
      `http://localhost/api/v1/sites/${SITE}/deploy`,
      { siteId: SITE },
      { headers: bearer(token), body: {} },
    );
    expect(res.status).toBe(202);
    const body = await res.json() as { job_id: string; version_id: string; environment: string };
    expect(body.job_id).toBeTruthy();
    expect(enqueue).toHaveBeenCalledWith(expect.objectContaining({jobId:body.job_id,orgId:ORG,siteId:SITE,versionId:MAIN_VERSION_ID}));
    expect(body.version_id).toBe(MAIN_VERSION_ID);
    expect(body.environment).toBe('production');

    const { getStore } = await import('../../lib/datastore');
    const job = await getStore().getDoc(paths.deploy(ORG, SITE, body.job_id));
    expect(job).not.toBeNull();
  });
});

describe('GET /v1/.../deploys/{jobId}', () => {
  beforeEach(async () => { await resetDatastore(); });

  it('returns 404 for unknown jobs', async () => {
    const { token } = await setup();
    const res = await callRoute(
      import('../../pages/api/v1/sites/[siteId]/deploys/[jobId]'),
      'GET',
      `http://localhost/api/v1/sites/${SITE}/deploys/nope`,
      { siteId: SITE, jobId: 'nope' },
      { headers: bearer(token) },
    );
    expect(res.status).toBe(404);
  });
});

it('requires authenticated site admin access for verification retry and rejects missing jobs without enqueueing', async () => {
  const { token } = await setup();
  const route = import('../../pages/api/v1/sites/[siteId]/deploy');
  const url = `http://localhost/api/v1/sites/${SITE}/deploy`;
  const body = { retry_verification_job_id: 'missing-job' };
  expect((await callRoute(route, 'POST', url, { siteId: SITE }, { body })).status).toBe(401);
  const authorized = await callRoute(route, 'POST', url, { siteId: SITE }, { headers: bearer(token), body });
  expect(authorized.status).toBe(404);
  const { getStore } = await import('../../lib/datastore');
  expect(await getStore().listDocs(paths.deploys(ORG, SITE))).toHaveLength(0);
  expect(enqueue).not.toHaveBeenCalled();
  const invalid = await callRoute(route, 'POST', url, { siteId: SITE }, { headers: bearer(token), body: { ...body, dry_run: true } });
  expect(invalid.status).toBe(400);
});

it('rejects zone cache approval from site credentials and requires the owning organization', async () => {
  const { token } = await setup();
  const { createApiKey } = await import('../../lib/api-keys');
  const { getStore } = await import('../../lib/datastore');
  const orgKey = await createApiKey({ orgId: ORG, siteId: null, name: 'organization admin', createdBy: 'admin@example.com' });
  const otherKey = await createApiKey({ orgId: 'other-org', siteId: null, name: 'other admin', createdBy: 'admin@example.com' });
  const route = import('../../pages/api/v1/sites/[siteId]/deploy');
  const invoke = (key: string, body: unknown) => callRoute(route, 'POST', `http://localhost/api/v1/sites/${SITE}/deploy`, { siteId: SITE }, { headers: bearer(key), body });
  const body = { retry_verification_job_id: 'missing-job', approve_cache_zone_id: 'zone' };
  expect((await invoke(token, body)).status).toBe(403);
  expect((await invoke(otherKey.token, body)).status).toBe(404);
  expect((await invoke(orgKey.token, body)).status).toBe(404); // authorized, but no such job
  expect((await invoke(orgKey.token, { ...body, approve_cache_zone_id: true })).status).toBe(400);
  expect((await invoke(orgKey.token, { approve_cache_zone_id: 'zone' })).status).toBe(400);
  expect(await getStore().listDocs(paths.deploys(ORG, SITE))).toHaveLength(0);
  expect(enqueue).not.toHaveBeenCalled();
});
