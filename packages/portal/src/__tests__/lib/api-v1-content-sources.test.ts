// The public API for records from outside sources and the files of apps: one
// object for every step, an editor's rights for the records and an
// administrator's for the files, and nothing across sites or for an app.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { paths } from '@typeroll/shared';
import { answers, appTransport, calls, FILES, FILES_APP, filesManifest, fixture, install, ORG, runWork, setSettings, setupSite, SITE, SOURCE, SOURCE_APP, sourceManifest, store } from '../helpers/record-apps';

vi.mock('../../lib/extensions/admin-request', async original => ({ ...await original<object>(), requestApprovedAdmin: (url: URL, input: object, token: string) => appTransport(url, input, token) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const tokens: Record<'admin' | 'editor' | 'reader', string> = { admin: '', editor: '', reader: '' };
const SOURCES = 'content-sources', ONE = `${SOURCES}/[installationId]/`, LIVE = 'extensions/[installationId]/live-files';
async function call(route: string, method: 'GET' | 'POST', who: keyof typeof tokens | null, body?: unknown, installationId = SOURCE, siteId = SITE) {
  const module = await import(/* @vite-ignore */ `../../pages/api/v1/sites/[siteId]/${route}`) as Record<string, APIRoute>;
  const request = new Request(`http://localhost/api/v1/sites/${siteId}/${route.replace('[installationId]', installationId).replace(/\/index$/, '')}`, { method, headers: { 'content-type': 'application/json', ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const response = await module[method]!({ request, params: { siteId, installationId }, cookies: { get: () => undefined }, locals: {} } as never) as Response;
  return { status: response.status, body: await response.json() as any };
}
beforeEach(async () => {
  await setupSite({ pages: [fixture('a', 'Alfa')] });
  await install(SOURCE, sourceManifest); await setSettings(SOURCE_APP, 'import', 'main', { fixture_type: 'fixture', team_type: 'team' });
  await install(FILES, filesManifest); await setSettings(FILES_APP, 'calendar', 'main', { name: 'All', content_type: 'fixture' });
  await runWork(); calls.length = 0;
  const { writeShare } = await import('../../lib/shares'), { createApiKey } = await import('../../lib/api-keys');
  for (const [id, org, permission] of [['share-w', 'partnerorg', 'write'], ['share-r', 'readerorg', 'read']] as const) await writeShare({ id, site_id: SITE, owner_org_id: ORG, shared_with_org_id: org, permission, created_at: Date.now(), created_by: 'owner@example.com' });
  tokens.admin = (await createApiKey({ orgId: ORG, siteId: SITE, name: 'admin', createdBy: 'a' })).token;
  tokens.editor = (await createApiKey({ orgId: 'partnerorg', siteId: null, name: 'editor', createdBy: 'a' })).token;
  tokens.reader = (await createApiKey({ orgId: 'readerorg', siteId: null, name: 'reader', createdBy: 'a' })).token;
  answers.sync = () => ({ report: { status: 'ok', text: '' }, items: [{ source_id: '1', record_id: 'league-1', content_type: 'fixture', title: 'A – B', own_page: false, fields: { starts: '2099-05-01' } }] });
});

describe('content sources over the public API', () => {
  it('lets an editor list, fetch, read, accept and show with one object', async () => {
    expect((await call(`${SOURCES}/index`, 'GET', 'editor')).body.content_sources).toMatchObject([{ id: SOURCE, action_label: 'Fetch fixtures', can_edit: true }]);
    const fetched = await call(`${ONE}fetch`, 'POST', 'editor', {});
    expect(fetched).toMatchObject({ status: 200, body: { content_source: { id: SOURCE, state: 'ready', counts: { drafts: 1 }, results: [{ record_id: 'league-1', result: 'added' }] } } });
    expect((await call(`${ONE}index`, 'GET', 'reader')).body.content_source).toMatchObject({ id: SOURCE, can_edit: false, drafts: [{ record_id: 'league-1' }] });
    expect((await call(`${ONE}show`, 'POST', 'editor', { record_ids: ['league-1'] })).body.content_source.results).toMatchObject([{ result: 'shown', visibility: { state: expect.any(String) } }]);
    expect(await (await store()).getDoc(paths.page(ORG, SITE, 'league-1'))).toMatchObject({ status: 'published', _provenance: { starts: { source: 'api' } } });
    expect(await call(`${ONE}accept`, 'POST', 'editor', {})).toMatchObject({ status: 400, body: { code: 'invalid_request' } });
    expect(await call(`${ONE}accept`, 'POST', 'editor', { use: 'all' })).toMatchObject({ status: 400 });
  });

  it('refuses a reader, a stranger, an unknown app and another site, before the app is asked', async () => {
    expect((await call(`${ONE}fetch`, 'POST', 'reader', {})).status).toBe(403);
    expect((await call(`${ONE}show`, 'POST', 'reader', { record_ids: ['a'] })).status).toBe(403);
    expect((await call(`${ONE}fetch`, 'POST', null, {})).status).toBe(401);
    expect((await call(`${ONE}fetch`, 'POST', 'editor', {}, 'inst_other')).status).toBe(404);
    // An installation is only found below its own site.
    await (await store()).setDoc(paths.site(ORG, 'othersite'), { name: 'Other', created_at: '' });
    expect((await call(`${ONE}fetch`, 'POST', 'admin', {}, SOURCE, 'othersite')).status).toBeGreaterThanOrEqual(400);
    expect(calls).toHaveLength(0);
  });
});

describe('files of apps over the public API', () => {
  it('are read by everyone with access and written again by administrators', async () => {
    expect((await call(LIVE, 'GET', 'reader', undefined, FILES)).body.live_files).toMatchObject({ state: 'current', files: [{ address: 'https://media.example.com/live/calendar-main.ics' }] });
    expect((await call(LIVE, 'POST', 'editor', {}, FILES)).status).toBe(403);
    expect((await call(LIVE, 'POST', 'admin', {}, FILES)).body.live_files.state).toBe('updating');
    await runWork();
    expect(calls).toHaveLength(1);
    expect((await call(LIVE, 'GET', 'admin', undefined, SOURCE)).status).toBe(404);
  });
});
