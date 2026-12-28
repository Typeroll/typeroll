// The film routes of the Media library, both families (bearer and session
// cookie): who is let through, the stable refusal codes, and that the Site
// list's `can.films` says what POST …/media/films answers. The film app is
// faked at requestApprovedAdmin; nothing reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = vi.hoisted(() => ({ enabled: true }));
const mocks = vi.hoisted(() => ({
  /** Sites with the film app enabled. */
  sites: new Set<string>(),
  installationsRead: [] as string[],
  request: vi.fn(async (..._args: any[]): Promise<{ status: number; data: unknown }> => ({ status: 200, data: {} })),
  session: null as null | { permission: string; site: Record<string, unknown> },
}));
vi.mock('../../lib/app-records/load', async importOriginal => ({
  ...await importOriginal<object>(),
  enabledInstallations: async (orgId: string, siteId: string) => {
    mocks.installationsRead.push(siteId);
    return mocks.sites.has(siteId) ? [{
      id: 'install-ad', status: 'enabled', extension_id: 'com.typeroll.advanced-design', developer_org_id: 'typeroll', owner_org_id: orgId, site_id: siteId,
      granted_scopes: ['content:read', 'content:write'],
    }] : [];
  },
}));
vi.mock('../../lib/extensions/resolution', async importOriginal => ({
  ...await importOriginal<object>(),
  resolveExtensionVersion: async () => ({ version: { version: '2.3.0', manifest: { admin: { pages: [{ id: 'settings', minimum_permission: 'admin', native: { api_base_url: 'https://apps.example.org/v1' } }] } } } }),
}));
vi.mock('../../lib/extensions/native-admin', async importOriginal => ({ ...await importOriginal<object>(), approvedNativeAdmin: async () => true }));
vi.mock('../../lib/extensions/auth', async importOriginal => ({ ...await importOriginal<object>(), signDelegatedExtensionToken: () => ({ token: 'synthetic-delegation' }), extensionIssuer: () => 'https://cms.example.org' }));
vi.mock('../../lib/media/upload-status', () => ({ mediaUploadStatus: async () => ({ enabled: storage.enabled }) }));
vi.mock('../../lib/extensions/admin-request', async importOriginal => ({ ...await importOriginal<object>(), requestApprovedAdmin: mocks.request }));
vi.mock('../../lib/access', async importOriginal => {
  const original = await importOriginal<typeof import('../../lib/access')>();
  return {
    ...original,
    requireSiteAccess: async () => mocks.session
      ? { ok: true, value: { session: { userId: 'session-user' }, site: mocks.session.site, owner_org_id: 'owner-org', permission: mocks.session.permission } }
      : { ok: false, response: original.json({ error: 'Your session has ended.', code: 'session_ended' }, 401) },
  };
});

import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { rememberOrganization } from '../../lib/organization-session';
import { GET as listSites } from '../../pages/api/v1/sites/index';
import * as films from '../../pages/api/v1/sites/[siteId]/media/films/index';
import { POST as process } from '../../pages/api/v1/sites/[siteId]/media/films/[uploadId]/process';
import { GET as jobs } from '../../pages/api/v1/sites/[siteId]/media/films/jobs/index';
import { GET as job } from '../../pages/api/v1/sites/[siteId]/media/films/jobs/[jobId]';
import * as sessionFilms from '../../pages/api/sites/[siteId]/media/films/index';
import { POST as sessionProcess } from '../../pages/api/sites/[siteId]/media/films/[uploadId]/process';
import { GET as sessionJobs } from '../../pages/api/sites/[siteId]/media/films/jobs/index';
import { GET as sessionJob } from '../../pages/api/sites/[siteId]/media/films/jobs/[jobId]';
import { ADMIN_USER, EDITOR_USER, OWNER, OWNER_USER, SIBLING, SITE, seedOwner } from './site-members-fixtures';

type Handler = (context: never) => Promise<Response> | Response;
const UPLOAD = '11111111-2222-3333-4444-555555555555';
const JOB = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const film = { filename: 'tour.mov', content_type: 'video/quicktime', size: 900_000_000 };
const opened = { upload_id: UPLOAD, part_size: 8_388_608, parts: 108, part_url: 'https://apps.example.org/v1/advanced-design/uploads/u/parts/{n}?t=s', complete_url: 'https://apps.example.org/v1/advanced-design/uploads/u/complete?t=s' };
const appJob = (state: string, extra: Record<string, unknown> = {}) => ({ id: JOB, recipe: 'optimize_video', inputs: [{ upload_id: UPLOAD }], state, progress: 0, binding: 'internal', ...extra });

function request(pathname: string, token: string | null, method = 'GET', body?: unknown, organization: string | null = OWNER): Request {
  return new Request(`https://portal.test${pathname}`, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(organization ? { 'Typeroll-Organization': organization } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}
async function call(handler: unknown, req: Request, params: Record<string, string>): Promise<{ status: number; body: any; headers: Headers }> {
  const response = await withAccessRequest(req, async () => (handler as Handler)({ request: req, params, cookies: { get: () => undefined }, locals: {} } as never));
  return { status: response.status, body: await response.json().catch(() => null), headers: response.headers };
}
const v1 = (site = SITE) => `/api/v1/sites/${site}/media/films`;
const personalToken = async (userId: string, limits: Parameters<typeof createPersonalConnection>[3] = {}) => (await createPersonalConnection(userId, 'app', 'api_token', limits)).token;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.clearAllMocks();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-secret-key-used-only-for-tests');
  await seedOwner();
  for (const person of [OWNER_USER, ADMIN_USER, EDITOR_USER]) await rememberOrganization(person.userId, OWNER);
  mocks.sites = new Set([SITE]);
  mocks.installationsRead = [];
  mocks.session = null;
  mocks.request.mockResolvedValue({ status: 200, data: opened });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('the bearer routes', () => {
  it('take a film from a Site administrator through all four steps', async () => {
    const token = await personalToken(ADMIN_USER.userId);
    expect(await call(films.GET, request(v1(), token), { siteId: SITE })).toMatchObject({ status: 200, body: { available: true, max_bytes: 4 * 1024 ** 3, content_types: ['video/mp4', 'video/quicktime', 'video/webm'] } });
    const upload = await call(films.POST, request(v1(), token, 'POST', film), { siteId: SITE });
    expect(upload).toMatchObject({ status: 201, body: { upload: opened } });
    expect(upload.headers.get('cache-control')).toBe('private, no-store');

    mocks.request.mockResolvedValue({ status: 202, data: { job: appJob('queued') } });
    expect(await call(process, request(`${v1()}/${UPLOAD}/process`, token, 'POST'), { siteId: SITE, uploadId: UPLOAD }))
      .toMatchObject({ status: 202, body: { job: { id: JOB, state: 'queued', upload_ids: [UPLOAD] } } });

    mocks.request.mockResolvedValue({ status: 200, data: { job: appJob('done', { progress: 1, outputs: [{ kind: 'video', format: 'mp4', media_id: 'm-mp4', cdn_url: 'https://media.example.org/v.mp4' }] }) } });
    const done = await call(job, request(`${v1()}/jobs/${JOB}`, token), { siteId: SITE, jobId: JOB });
    expect(done).toMatchObject({ status: 200, body: { job: { id: JOB, state: 'done', progress: 1, media: [{ media_id: 'm-mp4', kind: 'video', format: 'mp4' }] } } });
    // The app's own bookkeeping stays with the app.
    expect(done.body.job).not.toHaveProperty('binding');

    mocks.request.mockResolvedValue({ status: 200, data: { jobs: [appJob('running'), appJob('done', { recipe: 'scroll_frames' })] } });
    expect((await call(jobs, request(`${v1()}/jobs`, token), { siteId: SITE })).body.jobs).toHaveLength(1);
  });

  it('take one from a Site API key too', async () => {
    const key = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'site', createdBy: 'owner@owner.example' });
    expect((await call(films.POST, request(v1(), key.token, 'POST', film, null), { siteId: SITE })).status).toBe(201);
  });

  it('refuse a caller without a key, an editor, and a read-only token', async () => {
    expect((await call(films.POST, request(v1(), null, 'POST', film), { siteId: SITE })).status).toBe(401);
    const editor = await personalToken(EDITOR_USER.userId);
    const refused = { status: 403, body: { code: 'film_admin_required' } };
    expect(await call(films.POST, request(v1(), editor, 'POST', film), { siteId: SITE })).toMatchObject(refused);
    expect(await call(process, request(`${v1()}/${UPLOAD}/process`, editor, 'POST'), { siteId: SITE, uploadId: UPLOAD })).toMatchObject(refused);
    expect(await call(job, request(`${v1()}/jobs/${JOB}`, editor), { siteId: SITE, jobId: JOB })).toMatchObject(refused);
    expect(await call(jobs, request(`${v1()}/jobs`, editor), { siteId: SITE })).toMatchObject(refused);
    expect(await call(films.GET, request(v1(), editor), { siteId: SITE })).toMatchObject({ status: 200, body: { available: false, code: 'film_admin_required' } });
    const readOnly = await personalToken(ADMIN_USER.userId, { read_only: true });
    expect((await call(films.POST, request(v1(), readOnly, 'POST', film), { siteId: SITE })).status).toBe(403);
    expect(await call(jobs, request(`${v1()}/jobs`, readOnly), { siteId: SITE })).toMatchObject(refused);
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('say so on a Site without the app, and refuse a wrong type, a file that is too large and ids that are none', async () => {
    const token = await personalToken(ADMIN_USER.userId);
    expect(await call(films.POST, request(v1(SIBLING), token, 'POST', film), { siteId: SIBLING })).toMatchObject({ status: 409, body: { code: 'film_app_required' } });
    expect(await call(films.GET, request(v1(SIBLING), token), { siteId: SIBLING })).toMatchObject({ status: 200, body: { available: false, code: 'film_app_required' } });
    expect(await call(films.POST, request(v1(), token, 'POST', { ...film, content_type: 'image/png' }), { siteId: SITE })).toMatchObject({ status: 415, body: { code: 'unsupported_film_type' } });
    expect(await call(films.POST, request(v1(), token, 'POST', { ...film, size: 4 * 1024 ** 3 + 1 }), { siteId: SITE })).toMatchObject({ status: 413, body: { code: 'film_too_large' } });
    expect(await call(process, request(`${v1()}/x/process`, token, 'POST'), { siteId: SITE, uploadId: 'x' })).toMatchObject({ status: 400, body: { code: 'film_upload_invalid' } });
    expect(await call(job, request(`${v1()}/jobs/x`, token), { siteId: SITE, jobId: 'x' })).toMatchObject({ status: 404, body: { code: 'film_job_not_found' } });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it('refuse an archived Site', async () => {
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived', archived_at: '2026-06-01T00:00:00.000Z', archived_by: 'owner' } });
    const answer = await call(films.POST, request(v1(), await personalToken(ADMIN_USER.userId), 'POST', film), { siteId: SITE });
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(mocks.request).not.toHaveBeenCalled();
  });
});

describe('can.films in the Site list', () => {
  const listed = async (token: string, organization: string | null = OWNER) => {
    const { status, body } = await call(listSites, request('/api/v1/sites', token, 'GET', undefined, organization), {});
    expect(status).toBe(200);
    return Object.fromEntries((body.sites as Array<{ id: string; can: { films: boolean } }>).map(site => [site.id, site.can.films]));
  };

  it('is what POST …/media/films answers the same caller', async () => {
    for (const [token, organization] of [
      [await personalToken(OWNER_USER.userId), OWNER], [await personalToken(ADMIN_USER.userId), OWNER], [await personalToken(EDITOR_USER.userId), OWNER],
      [await personalToken(ADMIN_USER.userId, { read_only: true }), OWNER],
      [(await createApiKey({ orgId: OWNER, siteId: null, name: 'org', createdBy: 'owner@owner.example' })).token, null],
    ] as Array<[string, string | null]>) {
      const can = await listed(token, organization);
      for (const site of [SITE, SIBLING]) {
        const { status } = await call(films.POST, request(v1(site), token, 'POST', film, organization), { siteId: site });
        expect({ site, films: can[site] }).toEqual({ site, films: status === 201 });
      }
    }
  });

  it('is true for an administrator on the Site with the app only, and reads installations for no one else', async () => {
    expect(await listed(await personalToken(ADMIN_USER.userId))).toEqual({ [SITE]: true, [SIBLING]: false });
    expect(mocks.installationsRead.sort()).toEqual([SITE, SIBLING].sort());
    mocks.installationsRead = [];
    expect(await listed(await personalToken(EDITOR_USER.userId))).toEqual({ [SITE]: false, [SIBLING]: false });
    expect(await listed(await personalToken(ADMIN_USER.userId, { read_only: true }))).toEqual({ [SITE]: false, [SIBLING]: false });
    expect(mocks.installationsRead).toEqual([]);
  });

  it('is false on an archived Site', async () => {
    await getStore().updateDoc(paths.site(OWNER, SITE), { lifecycle: { status: 'archived', archived_at: '2026-06-01T00:00:00.000Z', archived_by: 'owner' } });
    expect((await listed(await personalToken(ADMIN_USER.userId)))[SITE]).toBe(false);
  });
});

describe('the session routes', () => {
  const at = (rest = '', method = 'GET', body?: unknown) => request(`/api/sites/${SITE}/media/films${rest}`, null, method, body);
  const site = { id: SITE, name: 'Site A' };

  it('need a session', async () => {
    for (const [handler, method] of [[sessionFilms.GET, 'GET'], [sessionFilms.POST, 'POST'], [sessionProcess, 'POST'], [sessionJobs, 'GET'], [sessionJob, 'GET']] as const)
      expect((await call(handler, at('', method, method === 'POST' ? film : undefined), { siteId: SITE, uploadId: UPLOAD, jobId: JOB })).status).toBe(401);
  });

  it('answer an administrator as the bearer routes do, as the signed-in person', async () => {
    mocks.session = { permission: 'admin', site };
    expect(await call(sessionFilms.GET, at(), { siteId: SITE })).toMatchObject({ status: 200, body: { available: true } });
    expect(await call(sessionFilms.POST, at('', 'POST', film), { siteId: SITE })).toMatchObject({ status: 201, body: { upload: opened } });
    mocks.request.mockResolvedValue({ status: 202, data: { job: appJob('queued') } });
    expect(await call(sessionProcess, at(`/${UPLOAD}/process`, 'POST'), { siteId: SITE, uploadId: UPLOAD })).toMatchObject({ status: 202, body: { job: { id: JOB } } });
    mocks.request.mockResolvedValue({ status: 200, data: { job: appJob('running', { progress: 0.5, step: 'Encoding' }) } });
    expect(await call(sessionJob, at(`/jobs/${JOB}`), { siteId: SITE, jobId: JOB })).toMatchObject({ status: 200, body: { job: { state: 'running', progress: 0.5, step: 'Encoding' } } });
    mocks.request.mockResolvedValue({ status: 200, data: { jobs: [appJob('running')] } });
    expect((await call(sessionJobs, at('/jobs'), { siteId: SITE })).body.jobs).toHaveLength(1);
  });

  it('refuse an editor, a Site without the app, and an archived Site', async () => {
    mocks.session = { permission: 'write', site };
    expect(await call(sessionFilms.POST, at('', 'POST', film), { siteId: SITE })).toMatchObject({ status: 403, body: { code: 'film_admin_required' } });
    expect(await call(sessionFilms.GET, at(), { siteId: SITE })).toMatchObject({ status: 200, body: { available: false, code: 'film_admin_required' } });
    mocks.session = { permission: 'admin', site };
    mocks.sites = new Set();
    expect(await call(sessionFilms.POST, at('', 'POST', film), { siteId: SITE })).toMatchObject({ status: 409, body: { code: 'film_app_required' } });
    mocks.sites = new Set([SITE]);
    mocks.session = { permission: 'admin', site: { ...site, lifecycle: { status: 'archived', archived_at: '2026-06-01T00:00:00.000Z', archived_by: 'owner' } } };
    expect((await call(sessionFilms.POST, at('', 'POST', film), { siteId: SITE })).status).toBe(409);
    expect((await call(sessionProcess, at(`/${UPLOAD}/process`, 'POST'), { siteId: SITE, uploadId: UPLOAD })).status).toBe(409);
    expect(mocks.request).not.toHaveBeenCalled();
  });
});
