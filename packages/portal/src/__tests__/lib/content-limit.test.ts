// A person who may change only some content types (lib/content-limit.ts), with
// built-in access: what the API and the portal's own routes let them write,
// that every other write route refuses them, how the limit is chosen and
// changed, and when they may publish (lib/publishing/content-limit.ts).

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type ContentType, type Page, type SiteMember, type SiteMemberAuditEntry } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const mocks = vi.hoisted(() => ({ session: vi.fn(), compare: vi.fn() }));
vi.mock('../../lib/auth', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/auth')>(), getSession: mocks.session }));
vi.mock('../../lib/publishing/impact-preview', async (importOriginal) => ({ ...await importOriginal<typeof import('../../lib/publishing/impact-preview')>(), comparePublication: mocks.compare }));

import { getStore } from '../../lib/datastore';
import { loadSiteContext, requireSiteAccess } from '../../lib/access';
import { createPersonalConnection } from '../../lib/api-keys';
import { requireApiKey } from '../../lib/api-auth';
import { withAccessRequest } from '../../lib/organization-access';
import { resolvePersonalSite } from '../../lib/personal-site-access';
import { personalToolAccess } from '../../lib/personal-tool-access';
import { assertRequestedContentLimit, changesOutsideLimit, contentLimitPublication } from '../../lib/publishing/content-limit';
import { canPublishSite } from '../../lib/site-authority';
import { acceptSiteInvite, createSiteInvite, siteInviteToken, updateSiteMember } from '../../lib/site-members';
import { POST as v1Create } from '../../pages/api/v1/sites/[siteId]/pages/index';
import { DELETE as v1Delete, PATCH as v1Patch } from '../../pages/api/v1/sites/[siteId]/pages/[pageId]';
import { POST as v1BatchRead } from '../../pages/api/v1/sites/[siteId]/pages/batch-read';
import { POST as v1BatchWrite } from '../../pages/api/v1/sites/[siteId]/pages/batch-write';
import { POST as v1Deploy } from '../../pages/api/v1/sites/[siteId]/deploy';
import { GET as v1ContentAccess } from '../../pages/api/v1/sites/[siteId]/content-access/index';
import { PUT as v1ChooseContent } from '../../pages/api/v1/sites/[siteId]/content-access/[userId]';
import { POST as reusable } from '../../pages/api/sites/[siteId]/pages/[pageId]/blocks/reusable';
import { POST as restore } from '../../pages/api/sites/[siteId]/pages/[pageId]/revisions';
import { OWNER, OWNER_USER, SITE, EDITOR_USER, inviteIdOf, ownerActor, ref, seedOwner } from './site-members-fixtures';

type Handler = (context: never) => Promise<Response> | Response;
const WRITER = { userId: 'news-user', email: 'news@guest.example' };
const cookies = { get: () => undefined, set: vi.fn(), delete: vi.fn() };
let token: string;

async function v1(handler: Handler, rest: string, init: { method?: string; body?: unknown; params?: Record<string, string>; token?: string } = {}) {
  const request = new Request(`https://portal.test/api/v1/sites/${SITE}${rest}`, {
    method: init.method ?? 'GET',
    headers: { authorization: `Bearer ${init.token ?? token}`, 'Typeroll-Organization': OWNER, ...(init.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  const response = await withAccessRequest(request, async () => handler({ request, url: new URL(request.url), params: { siteId: SITE, ...init.params }, cookies, locals: { versionId: 'main' } } as never));
  return { status: response.status, body: await response.json().catch(() => null) as Record<string, any> };
}
async function portal(handler: Handler, rest: string, params: Record<string, string>, body: unknown) {
  const request = new Request(`https://portal.test/api/sites/${SITE}${rest}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const response = await withAccessRequest(request, async () => handler({ request, url: new URL(request.url), params: { siteId: SITE, ...params }, cookies, locals: { versionId: 'main' } } as never));
  return { status: response.status, body: await response.json().catch(() => null) as Record<string, any> };
}
const guard = (method: string, rest: string) => withAccessRequest(new Request(`https://portal.test/api/sites/${SITE}${rest}`, { method }), () => requireSiteAccess(cookies as never, SITE, { versionId: 'main' }));
const page = (id: string) => getStore().getDoc<Page>(paths.page(OWNER, SITE, id, 'main'));

beforeEach(async () => {
  vi.clearAllMocks();
  makeTmpFixtures();
  await resetDatastore();
  await seedOwner();
  const store = getStore();
  await store.setDoc(paths.contentType(OWNER, SITE, 'news', 'main'), { id: 'news', name: 'news', label_singular: 'News item', label_plural: 'News', fields: [], route_template: '/news/{slug}' });
  await store.setDoc(paths.page(OWNER, SITE, 'about', 'main'), { title: 'About', slug: 'about', path: '/about', status: 'published', content_mode: 'html', html_content: '<p>About</p>' });
  await store.setDoc(paths.page(OWNER, SITE, 'launch', 'main'), { title: 'Launch', slug: 'launch', content_type: 'news', status: 'published', content_mode: 'html', html_content: '<p>Launch</p>' });
  const created = await createSiteInvite({ ref, actor: ownerActor, via: 'portal', body: { email: WRITER.email, role: 'editor', capabilities: ['publish'], content_types: ['news'] }, send: false });
  expect(created.invite.content_types).toEqual(['news']);
  await acceptSiteInvite(siteInviteToken(OWNER, SITE, inviteIdOf(created.invite_url)), WRITER);
  token = (await createPersonalConnection(WRITER.userId, 'Agent')).token;
  mocks.session.mockResolvedValue({ ...WRITER, orgId: undefined });
});

describe('what a limited editor writes', () => {
  it('creates, changes and deletes pages of their type through the API, and no others', async () => {
    const created = await v1(v1Create as Handler, '/pages', { method: 'POST', body: { title: 'Second', slug: 'second', content_type: 'news' } });
    expect(created.status, JSON.stringify(created.body)).toBeLessThan(300);
    for (const content_type of [undefined, 'page']) {
      const refused = await v1(v1Create as Handler, '/pages', { method: 'POST', body: { title: 'Page', slug: 'a-page', ...(content_type ? { content_type } : {}) } });
      expect(refused).toMatchObject({ status: 403, body: { code: 'content_type_not_allowed' } });
    }
    const edited = await v1(v1Patch as Handler, '/pages/launch', { method: 'PATCH', params: { pageId: 'launch' }, body: { title: 'Launched' } });
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(await v1(v1Patch as Handler, '/pages/about', { method: 'PATCH', params: { pageId: 'about' }, body: { title: 'Mine' } }))
      .toMatchObject({ status: 403, body: { code: 'content_type_not_allowed', details: { content_types: ['news'] } } });
    expect((await page('about'))?.title).toBe('About');
    expect((await v1(v1Delete as Handler, '/pages/about', { method: 'DELETE', params: { pageId: 'about' } })).status).toBe(403);
    expect((await v1(v1Delete as Handler, '/pages/launch', { method: 'DELETE', params: { pageId: 'launch' } })).status).toBe(200);
  });

  it('moves a page of their type in the tree, not another page, and not on a site with locked structure', async () => {
    const moved = await v1(v1Patch as Handler, '/pages/launch', { method: 'PATCH', params: { pageId: 'launch' }, body: { parent: 'about', save: true } });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect((await page('launch'))?.parent).toBe('about');
    expect(await v1(v1Patch as Handler, '/pages/about', { method: 'PATCH', params: { pageId: 'about' }, body: { parent: 'launch' } }))
      .toMatchObject({ status: 403, body: { code: 'content_type_not_allowed' } });
    expect((await page('about'))?.parent ?? null).toBeNull();
    await getStore().setDoc(paths.settings(OWNER, SITE, 'main'), { handover: { lock_structure: true } });
    expect(await v1(v1Patch as Handler, '/pages/launch', { method: 'PATCH', params: { pageId: 'launch' }, body: { parent: null, save: true } }))
      .toMatchObject({ status: 403, body: { code: 'structure_locked' } });
    expect((await page('launch'))?.parent).toBe('about');
  });

  it('checks each page of a batch, and reads in batches without a write permission', async () => {
    const written = await v1(v1BatchWrite as Handler, '/pages/batch-write', { method: 'POST', body: [{ page_id: 'launch', patch: { title: 'New title' } }, { page_id: 'about', patch: { title: 'Mine' } }] });
    const results = written.body.results as Array<{ page_id: string; ok: boolean; code?: string }>;
    expect(results.find(entry => entry.page_id === 'launch'), JSON.stringify(written.body)).toMatchObject({ ok: true });
    expect(results.find(entry => entry.page_id === 'about')).toMatchObject({ ok: false, code: 'content_type_not_allowed' });
    expect((await page('about'))?.title).toBe('About');
    expect((await v1(v1BatchRead as Handler, '/pages/batch-read', { method: 'POST', body: { page_ids: ['about'] } })).status).toBe(200);
  });

  it('opens the editor for their pages only, and refuses every other write route', async () => {
    const open = (pageId: string) => withAccessRequest(new Request(`https://portal.test/app/sites/${SITE}/pages/${pageId}`), () => loadSiteContext({ cookies: cookies as never, params: { siteId: SITE }, locals: { versionId: 'main' } as never }));
    expect(await open('launch')).toMatchObject({ permission: 'write', content_types: ['news'] });
    expect(await open('about')).toMatchObject({ permission: 'read', content_types: ['news'] });
    for (const [method, rest] of [['PUT', '/pages/launch'], ['POST', '/pages/create'], ['POST', '/pages/launch/duplicate'], ['POST', '/media/upload-url'], ['POST', '/preview-link']]) {
      expect(await guard(method!, rest!), rest).toMatchObject({ ok: true, value: { permission: 'write' } });
    }
    for (const [method, rest] of [
      ['PUT', '/pages/about'], ['PUT', '/pages/missing'], ['POST', '/settings'], ['PUT', '/partials/header'], ['PUT', '/menus/main'], ['POST', '/content-types'], ['PUT', '/working-copy/partial/header'],
      ['POST', '/redirects'], ['DELETE', '/media/logo'], ['POST', '/pages/launch/publish-everything'], ['PUT', '/PAGES/about'], ['PUT', '/pages/launch/../about'],
    ]) expect(await guard(method!, rest!), `${method} ${rest}`).toMatchObject({ ok: true, value: { permission: 'read' } });
    // Workflows are closed to every site member.
    expect((await guard('POST', '/workflows/start')).ok).toBe(false);
    expect((await guard('PUT', '/pages/launch%2F..%2Fabout')).ok).toBe(false);
  });

  it('cannot make a block global or restore a page to another type', async () => {
    expect(await portal(reusable as Handler, '/pages/launch/blocks/reusable', { pageId: 'launch' }, { action: 'make_global', block_id: 'x' })).toMatchObject({ status: 403, body: { code: 'content_type_not_allowed' } });
    await getStore().setDoc(`${paths.page(OWNER, SITE, 'launch', 'main')}/revisions/r1`, { doc: { title: 'Was a page', content_type: 'page' }, created_at: '2026-01-01T00:00:00.000Z' });
    const restored = await portal(restore as Handler, '/pages/launch/revisions', { pageId: 'launch' }, { revision_id: 'r1' });
    expect(restored.status).toBeGreaterThanOrEqual(400);
    expect((await page('launch'))?.content_type).toBe('news');
  });

  it('writes nothing with a read-only token', async () => {
    const readOnly = (await createPersonalConnection(WRITER.userId, 'Read only', 'api_token', { read_only: true })).token;
    expect((await v1(v1Patch as Handler, '/pages/launch', { method: 'PATCH', params: { pageId: 'launch' }, body: { title: 'No' }, token: readOnly })).status).toBe(403);
    expect((await v1(v1Deploy as Handler, '/deploy', { method: 'POST', body: {}, token: readOnly })).status).toBe(403);
  });

  it('gets the write tools and publishing over MCP, and only reads without a chosen type', async () => {
    const selected = (await resolvePersonalSite(WRITER.userId, OWNER, SITE))!;
    expect(selected).toMatchObject({ permission: 'read', contentTypes: ['news'] });
    expect(personalToolAccess(selected)).toEqual({ permission: 'write', design: false, capabilities: ['publish'] });
    expect(personalToolAccess({ ...selected, readOnly: true })).toEqual({ design: false, capabilities: [] });
    expect(personalToolAccess({ ...selected, contentTypes: [], siteMember: { role: 'editor', capabilities: ['publish'], content_types: [] } })).toEqual({ design: false, capabilities: [] });
  });
});

describe('choosing the content types', () => {
  it('accepts only known types, and only for an editor', async () => {
    const invite = (body: object) => createSiteInvite({ ref, actor: ownerActor, via: 'portal', body: { email: 'x@guest.example', ...body }, send: false });
    await expect(invite({ role: 'editor', content_types: [] })).rejects.toMatchObject({ status: 400, code: 'invalid_content_types' });
    await expect(invite({ role: 'editor', content_types: ['nyheter'] })).rejects.toMatchObject({ status: 400, code: 'invalid_content_types' });
    await expect(invite({ role: 'builder', content_types: ['news'] })).rejects.toMatchObject({ status: 400, code: 'invalid_content_types' });
    const change = (body: object) => updateSiteMember({ ref, actor: ownerActor, via: 'portal', userId: WRITER.userId, body });
    await expect(change({ role: 'builder' })).rejects.toMatchObject({ code: 'invalid_content_types' });
    expect(await change({ role: 'builder', content_types: null })).toMatchObject({ role: 'builder', content_types: null });
  });

  it('is listed and changed through the API by an owner, recorded, and applies at once', async () => {
    const owner = (await createPersonalConnection(OWNER_USER.userId, 'Agent')).token;
    const listed = await v1(v1ContentAccess as Handler, '/content-access', { token: owner });
    expect(listed).toMatchObject({ status: 200, body: { managed_by: 'core', content_types: [{ id: 'page', label: 'Pages' }, { id: 'news', label: 'News' }], people: [{ user_id: WRITER.userId, content_types: ['news'] }] } });
    const put = (body: unknown, as: string) => v1(v1ChooseContent as Handler, `/content-access/${WRITER.userId}`, { method: 'PUT', params: { userId: WRITER.userId }, body, token: as });
    expect(await put({ content_types: ['page'] }, owner)).toMatchObject({ status: 200, body: { person: { content_types: ['page'] } } });
    expect((await v1(v1Patch as Handler, '/pages/about', { method: 'PATCH', params: { pageId: 'about' }, body: { title: 'About us' } })).status).toBe(200);
    expect((await v1(v1Patch as Handler, '/pages/launch', { method: 'PATCH', params: { pageId: 'launch' }, body: { title: 'No' } })).status).toBe(403);
    expect(await put({ content_types: [] }, owner)).toMatchObject({ status: 400 });
    const editor = (await createPersonalConnection(EDITOR_USER.userId, 'Agent')).token;
    expect((await put({ content_types: ['news'] }, editor)).status).toBe(403);
    // The limited person does not choose their own.
    expect((await put({ content_types: ['page', 'news'] }, token)).status).toBe(403);
    const audit = await getStore().listDocs<SiteMemberAuditEntry>(paths.siteMemberAudit(OWNER, SITE));
    expect(audit.find(entry => entry.action === 'member_updated')).toMatchObject({ before: { content_types: ['news'] }, after: { content_types: ['page'] } });
  });

  it('refuses access when the stored limit cannot be read', async () => {
    const path = paths.siteMember(OWNER, SITE, WRITER.userId);
    const { id: _id, ...record } = (await getStore().getDoc<SiteMember>(path))!;
    await getStore().setDoc(path, { ...record, content_types: 'news' });
    expect((await guard('GET', '/pages')).ok).toBe(false);
  });
});

describe('publishing', () => {
  const type = (id: string, route_template: string) => ({ id, name: id, label_singular: id, label_plural: id, fields: [], route_template }) as unknown as ContentType;
  const contentTypes = [type('page', '/{slug}'), type('news', '/news/{slug}')];
  const doc = (id: string, content_type: string) => ({ id, title: id, slug: id, content_type, status: 'published' }) as unknown as Page;
  const change = (kind: string, id: string, action: 'added' | 'changed' | 'removed' = 'changed', extra: object = {}) => ({ kind, id, title: id, action, fields: [], date_updated: '', will_deploy: true as const, ...extra });
  const outside = (changes: ReturnType<typeof change>[], extra: object = {}) => changesOutsideLimit({
    changes, limit: ['news'], uploaders: [WRITER.userId],
    baseline: { contentTypes, pages: [doc('about', 'page'), doc('launch', 'news'), doc('moved', 'page')] }, current: { contentTypes, pages: [doc('about', 'page'), doc('launch', 'news'), doc('fresh', 'news'), doc('moved', 'news')] },
    redirects: [], media: [], ...extra,
  }).map(entry => `${entry.kind}:${entry.id}`);

  it('allows their own pages and what follows from them, and nothing else', () => {
    expect(outside([change('page', 'launch'), change('page', 'fresh', 'added'), change('media', 'photo', 'added'), change('template', 'news', 'added')])).toEqual([]);
    expect(outside([change('page', 'about')])).toEqual(['page:about']);
    // A page that moved into their type was somebody else's.
    expect(outside([change('page', 'moved')])).toEqual(['page:moved']);
    expect(outside(['partial', 'menu', 'block_type', 'content_type', 'form', 'template'].map(kind => change(kind, 'x')))).toHaveLength(6);
    expect(outside([change('configuration', 'settings')])).toEqual(['configuration:settings']);
    expect(outside([change('configuration', 'extensions', 'changed', { changed_by: [{ source: 'extension_release', at: null, summary: '' }] })])).toEqual([]);
    expect(outside([change('configuration', 'extensions', 'changed', { changed_by: [{ source: 'extension_release', at: null, summary: '' }, { source: 'api', at: null, summary: '' }] })])).toEqual(['configuration:extensions']);
  });

  it('allows the redirect a moved page of theirs leaves, and only their own replaced files', () => {
    const current = { contentTypes, pages: [doc('launch', 'news'), doc('about', 'page')], redirects: [{ id: 'own', from_path: '/news/old', to_path: '/news/launch', status_code: 301 as const }, { id: 'other', from_path: '/old', to_path: '/about', status_code: 301 as const }] };
    const changes = [change('redirect', 'own', 'added'), change('redirect', 'other', 'added')];
    expect(outside(changes, { current, redirects: [{ id: 'own', auto_generated: true }, { id: 'other', auto_generated: true }] })).toEqual(['redirect:other']);
    expect(outside(changes, { current, redirects: [{ id: 'own' }] })).toEqual(['redirect:own', 'redirect:other']);
    expect(outside([change('media', 'mine'), change('media', 'logo')], { media: [{ id: 'mine', uploaded_by: WRITER.userId }, { id: 'logo', uploaded_by: 'owner-user' }] })).toEqual(['media:logo']);
  });

  it('refuses without a comparison, and answers the deploy route before anything is started', async () => {
    const target = { orgId: OWNER, siteId: SITE, versionId: 'main', limit: ['news'], uploaders: [WRITER.userId] };
    mocks.compare.mockResolvedValueOnce(null);
    expect(await contentLimitPublication(target)).toMatchObject({ allowed: false, reason: 'comparison_unavailable' });
    mocks.compare.mockRejectedValueOnce(new Error('invalid template'));
    expect(await contentLimitPublication(target)).toMatchObject({ allowed: false, reason: 'comparison_unavailable' });
    mocks.compare.mockResolvedValue({ impact: { changes: [change('page', 'about')] }, baseline: { contentTypes, pages: [doc('about', 'page')] }, current: { contentTypes, pages: [doc('about', 'page')] } });
    expect(await v1(v1Deploy as Handler, '/deploy', { method: 'POST', body: {} })).toMatchObject({ status: 409, body: { code: 'publication_outside_content_types', details: { blocking: [{ kind: 'page', id: 'about' }] } } });
    mocks.compare.mockResolvedValue({ impact: { changes: [] }, baseline: {}, current: {} });
    // Past the limit: the next thing that stops it is Publishing, which is not set up here.
    expect(await v1(v1Deploy as Handler, '/deploy', { method: 'POST', body: {} })).toMatchObject({ status: 409, body: { code: 'publishing_setup_required' } });
    expect(await v1(v1Deploy as Handler, '/deploy', { method: 'POST', body: { retry_upload_job_id: 'job' } })).toMatchObject({ status: 403 });
    expect(await getStore().listDocs(paths.deploys(OWNER, SITE))).toEqual([]);
  });

  it('checks a publication that waited again when it starts, and only a limited one', async () => {
    const target = { orgId: OWNER, siteId: SITE, versionId: 'main' }, limit = { content_types: ['news'], uploaders: [WRITER.userId] };
    mocks.compare.mockClear();
    await assertRequestedContentLimit(null, target);
    await assertRequestedContentLimit(undefined, target);
    expect(mocks.compare).not.toHaveBeenCalled();
    mocks.compare.mockResolvedValueOnce({ impact: { changes: [] }, baseline: {}, current: {} });
    await assertRequestedContentLimit(limit, target);
    mocks.compare.mockResolvedValueOnce({ impact: { changes: [change('page', 'about')] }, baseline: { contentTypes, pages: [doc('about', 'page')] }, current: { contentTypes, pages: [doc('about', 'page')] } });
    await expect(assertRequestedContentLimit(limit, target)).rejects.toMatchObject({ code: 'publication_outside_content_types' });
  });

  it('needs the publish capability, and never opens the routes that publish everything', async () => {
    const open = await guard('GET', '/deploy');
    expect(open.ok && canPublishSite(open.value)).toBe(false);
    await updateSiteMember({ ref, actor: ownerActor, via: 'portal', userId: WRITER.userId, body: { capabilities: [] } });
    mocks.compare.mockResolvedValue({ impact: { changes: [] }, baseline: {}, current: {} });
    expect((await v1(v1Deploy as Handler, '/deploy', { method: 'POST', body: {} })).status).toBe(403);
    expect(mocks.compare).not.toHaveBeenCalled();
    const api = await requireApiKey(new Request(`https://portal.test/api/v1/sites/${SITE}/pages`, { headers: { authorization: `Bearer ${token}`, 'Typeroll-Organization': OWNER } }), SITE);
    expect(api.ok && api.value).toMatchObject({ permission: 'read', contentTypes: ['news'] });
  });
});
