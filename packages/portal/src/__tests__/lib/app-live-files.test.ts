// Files that an app has Core write when something they show is saved: what the
// app is sent, when it is called, what reaches the live site and what may not.

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths } from '@typeroll/shared';
import { answers, appTransport, base, calendarAnswer, calls, FILES, FILES_APP, filesManifest, fixture, install, key, nextRun, objects, ORG, runWork, save, setSettings, setupSite, SITE, storage, store } from '../helpers/record-apps';

vi.mock('../../lib/extensions/admin-request', async original => ({ ...await original<object>(), requestApprovedAdmin: (url: URL, input: object, token: string) => appTransport(url, input, token) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

const ics = () => objects.get(key('calendar-main.ics'))?.body;
async function site(pages = [fixture('a', 'Alfa'), fixture('b', 'Beta')], options: { mediaHost?: boolean } = {}) {
  await setupSite({ pages, ...options });
  await install(FILES, filesManifest);
  await setSettings(FILES_APP, 'calendar', 'main', { name: 'All fixtures', content_type: 'fixture', start_field: 'starts' });
  await runWork();
}
const view = async () => (await import('../../lib/app-files/view')).readAppFiles(ORG, SITE, FILES);
const seen = async (id: string) => (await import('../../lib/page-visibility')).readPageVisibility({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID }, id);

describe('live files of an app', () => {
  it('are written with what visitors may see, under a type Core chooses', async () => {
    await site();
    expect(ics()).toContain('SUMMARY:Alfa');
    expect(objects.get(key('calendar-main.ics'))).toMatchObject({ type: 'text/calendar; charset=utf-8', disposition: 'inline; filename="calendar-main.ics"', cache: 'public, max-age=60' });
    expect(await view()).toMatchObject({ state: 'current', problem: null, files: [{ name: 'calendar-main.ics', title: 'All fixtures', address: `${base}/calendar-main.ics`, summary: '2 events', records: 2 }] });
  });

  it('are asked for with an assertion for this app, this site, this purpose and exactly these bytes', async () => {
    await site();
    const [call] = calls;
    expect(call!.url).toBe('https://calendar.example.com/v1/live');
    expect(call!.claims).toMatchObject({ aud: FILES_APP, token_use: 'live_files', org_id: ORG, site_id: SITE, installation_id: FILES, version: '1.0.0', scopes: [], body_sha256: createHash('sha256').update(call!.text).digest('hex') });
    expect(call!.claims.exp - call!.claims.iat).toBe(60);
    expect(call!.body).toMatchObject({ input_format: 'saved_records_v1', org_id: ORG, site_id: SITE, site: { url: null, live_base_url: base, time_zone: 'Europe/Stockholm', language: 'sv' } });
  });

  it('never get a draft, a record in review, an unlisted one, an unsaved change or a field the site does not show', async () => {
    await site([fixture('a', 'Alfa', { internal: 'PRIVATE-FIELD', home: 'team1', away: 'team2' }), fixture('d', 'DRAFT', {}, { status: 'draft' }), fixture('r', 'REVIEW', {}, { status: 'review' }), fixture('u', 'UNLISTED', {}, { status: 'unlisted' }),
      { id: 'team1', title: 'Home team', slug: 'team1', status: 'published', content_type: 'team', fields: { city: 'Lund' } } as never, { id: 'team2', title: 'SECRET-TEAM', slug: 'team2', status: 'draft', content_type: 'team', fields: {} } as never]);
    const { mergeWorkingCopy } = await import('../../lib/working-copy');
    await mergeWorkingCopy({ orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID }, { kind: 'page', id: 'a' }, { title: 'UNSAVED' }, 'editor@example.com');
    await save('a', { fields: { kickoff: '16:00' } as never });
    await runWork();
    const sent = JSON.stringify(calls);
    for (const text of ['PRIVATE-FIELD', 'DRAFT', 'REVIEW', 'UNLISTED', 'UNSAVED', 'SECRET-TEAM', '_provenance', '"internal"', 'writable_by']) expect(sent).not.toContain(text);
    expect(calls.at(-1)!.body.content.pages.map((page: any) => page.id).sort()).toEqual(['a', 'team1']);
    expect(calls.at(-1)!.body.content.pages.find((page: any) => page.id === 'a')).toMatchObject({ status: 'published', page_url: null, fields: { kickoff: '16:00' } });
  });

  it('follow every save, a status change, a deletion, a referenced record and the settings', async () => {
    await site([fixture('a', 'Alfa', { home: 'team1' }), fixture('b', 'Beta'), { id: 'team1', title: 'Home', slug: 't', status: 'published', content_type: 'team', fields: {} } as never]);
    const count = () => calls.length;
    let before = count();
    await save('a', { title: 'Alfa 2' }); await runWork();
    expect(ics()).toContain('Alfa 2'); expect(count()).toBe(++before);
    await save('b', { status: 'draft' }); await runWork();
    expect(ics()).not.toContain('Beta'); expect(count()).toBe(++before);
    await save('team1', { title: 'Home 2' }); await runWork();
    expect(count()).toBe(++before);
    const { vstore } = await import('../../lib/version-store');
    await vstore.deletePage(ORG, SITE, MAIN_VERSION_ID, 'a'); await runWork();
    expect(ics()).not.toContain('Alfa'); expect(count()).toBe(++before);
    await vstore.writeSettings(ORG, SITE, MAIN_VERSION_ID, { time_zone: 'Europe/Helsinki' }); await runWork();
    expect(calls.at(-1)!.body.site.time_zone).toBe('Europe/Helsinki'); expect(count()).toBe(++before);
    await setSettings(FILES_APP, 'calendar', 'second', { name: 'Second', content_type: 'team' }); await runWork();
    expect([...objects.keys()].sort()).toEqual([key('calendar-main.ics'), key('calendar-second.ics')]); expect(count()).toBe(++before);
  });

  it('call the app once for several saves and not at all when nothing it is sent has changed', async () => {
    await site();
    calls.length = 0;
    await save('a', { title: 'One' }); await save('a', { title: 'Two' }); await save('b', { title: 'Three' });
    await runWork();
    expect(calls).toHaveLength(1);
    await save('a', { fields: { internal: 'changed, but not shown' } as never, date_updated: undefined }); calls.length = 0;
    await (await import('../../lib/app-files/service')).requestAppFiles(ORG, SITE); await runWork(); calls.length = 0;
    await (await import('../../lib/app-files/service')).requestAppFiles(ORG, SITE); await runWork();
    expect(calls).toHaveLength(0);
    expect(storage.puts.filter(name => name === key('calendar-main.ics')).length).toBeLessThanOrEqual(3);
  });

  it('do not delay or fail a save, and are tried again ever further apart when the app is down', async () => {
    await site();
    const good = ics();
    answers.status = 503;
    await save('a', { title: 'Later' });
    expect(ics()).toBe(good);
    await runWork();
    expect(ics()).toBe(good);
    const first = await view();
    expect(first).toMatchObject({ state: 'failed', files: [{ name: 'calendar-main.ics' }] });
    expect(first!.problem!.message).toBe('The app answered HTTP 503. The files stay as they were.');
    const retry = (await nextRun())!;
    expect(retry - Date.now()).toBeGreaterThan(50_000); expect(retry - Date.now()).toBeLessThan(61_000);
    answers.status = 200;
    await runWork(retry + 1);
    expect(ics()).toContain('Later');
    expect((await view())!.state).toBe('current');
  });

  it.each([
    ['a digest of something else', (body: any) => ({ ...(calendarAnswer(body) as object), input_digest: 'x' })],
    ['a page name', (body: any) => file(body, { name: 'index.html' })],
    ['a script', (body: any) => file(body, { name: 'app.js' })],
    ['a path', (body: any) => file(body, { name: '../calendar.ics' })],
    ['a name of Core', (body: any) => file(body, { name: '_fields.json' })],
    ['a type it did not declare', (body: any) => file(body, { name: 'table.csv', body: 'a,b' })],
    ['a page in a calendar file', (body: any) => file(body, { body: '<html><script>alert(1)</script></html>' })],
    ['a cut-off file', (body: any) => file(body, { body: 'BEGIN:VCALENDAR\r\nSUMMARY:Alfa' })],
    ['a record it was not sent', (body: any) => file(body, { record_ids: ['other'] })],
    ['no record_ids', (body: any) => file(body, { record_ids: undefined })],
    ['the same name twice', (body: any) => { const answer = calendarAnswer(body) as any; return { ...answer, files: [...answer.files, ...answer.files] }; }],
    ['no files at all', (body: any) => ({ input_digest: (calendarAnswer(body) as any).input_digest })],
  ])('keep the last good file when the app answers with %s', async (_name, answer) => {
    await site();
    const good = ics(), stored = [...objects.keys()];
    answers.live = answer;
    await save('a', { title: 'Changed' }); await runWork();
    expect(ics()).toBe(good); expect([...objects.keys()]).toEqual(stored);
    expect((await view())!.state).toBe('failed');
  });

  it('are removed when the app no longer returns them, is disabled or uninstalled, and when the site is archived', async () => {
    await site();
    answers.live = body => ({ ...(calendarAnswer(body) as object), files: [], warnings: [{ code: 'field_unknown', message: 'No field called starts' }] });
    await save('a', { title: 'x' }); await runWork();
    expect(objects.size).toBe(0);
    expect(await view()).toMatchObject({ state: 'current', files: [], warnings: [{ message: 'No field called starts' }] });
    const registry = await import('../../lib/extensions/registry'), args = { ownerOrgId: ORG, siteId: SITE, installationId: FILES, actorId: 'u1' };
    answers.live = calendarAnswer;
    await save('a', { title: 'y' }); await runWork(); expect(objects.size).toBe(1);
    await registry.setExtensionInstallationStatus({ ...args, status: 'disabled' }); calls.length = 0; await runWork();
    expect(objects.size).toBe(0); expect(calls).toHaveLength(0);
    await save('a', { title: 'z' }); await runWork(); expect(calls).toHaveLength(0);
    await registry.setExtensionInstallationStatus({ ...args, status: 'enabled' }); await runWork(); expect(ics()).toContain('SUMMARY:z');
    const { changeSiteLifecycle } = await import('../../lib/site-lifecycle');
    const current = async () => ({ ...(await (await store()).getDoc<any>(paths.site(ORG, SITE))), id: SITE });
    expect((await changeSiteLifecycle({ ownerOrgId: ORG, site: await current(), action: 'archive', actor: 'u1' })).status).toBe(200); await runWork();
    expect(objects.size).toBe(0);
    await changeSiteLifecycle({ ownerOrgId: ORG, site: await current(), action: 'restore', actor: 'u1' }); await runWork();
    expect(objects.size).toBe(1);
    await registry.uninstallExtension(args); await runWork();
    expect(objects.size).toBe(0);
  });

  it('are tried again when the media storage fails, both writing and removing', async () => {
    await site();
    storage.down = true;
    await save('a', { title: 'Down' }); await runWork();
    expect((await view())).toMatchObject({ state: 'failed', files: [{ name: 'calendar-main.ics' }] });
    storage.down = false; calls.length = 0;
    await runWork((await nextRun())! + 1);
    expect(ics()).toContain('Down');
    storage.down = true;
    await (await import('../../lib/extensions/registry')).setExtensionInstallationStatus({ ownerOrgId: ORG, siteId: SITE, installationId: FILES, actorId: 'u1', status: 'disabled' }); await runWork();
    expect(objects.size).toBe(1);
    storage.down = false;
    await runWork((await nextRun())! + 1);
    expect(objects.size).toBe(0);
  });

  it('of one app cannot take a name another app uses', async () => {
    await site();
    const good = ics(), other = { ...filesManifest, id: 'org.example.other', name: 'Other app', api: { ...filesManifest.api!, base_url: 'https://other.example.com/v1' } };
    await install('inst_other', other);
    await setSettings('org.example.other', 'calendar', 'main', { name: 'Hijack', content_type: 'fixture' });
    await runWork();
    expect(ics()).toBe(good);
    expect((await (await import('../../lib/app-files/view')).readAppFiles(ORG, SITE, 'inst_other'))!.problem!.message).toContain('belongs to another app');
  });

  it('need the permission, an active app and a developer who allows the site', async () => {
    await site();
    const s = await store(), change = async (path: string, data: object, title: string) => { calls.length = 0; await s.updateDoc(path, data); await save('a', { title }); await runWork(); };
    await change(paths.extensionInstallation(ORG, SITE, FILES), { granted_scopes: [] }, '1');
    expect(calls).toHaveLength(0); expect((await view())!.problem!.message).toContain('content:read');
    await change(paths.extensionInstallation(ORG, SITE, FILES), { granted_scopes: ['content:read'] }, '2'); expect(calls).toHaveLength(1);
    await change(paths.extension('developerorg', FILES_APP), { allowed_site_ids: ['otherorg/mysite', 'mysite'] }, '3'); expect(calls).toHaveLength(0);
    await change(paths.extension('developerorg', FILES_APP), { allowed_site_ids: [`${ORG}/${SITE}`], status: 'suspended' }, '4'); expect(calls).toHaveLength(0);
    expect(ics()).toContain('SUMMARY:2');
  });

  it('say why there are none on a site without a media host, without calling the app', async () => {
    await site([fixture('a', 'Alfa')], { mediaHost: false });
    expect(calls).toHaveLength(0);
    expect(await view()).toMatchObject({ state: 'unavailable', files: [], problem: { what_to_do: expect.stringContaining('no media host') } });
    expect(await seen('a')).toMatchObject({ live_on_save: false });
  });

  it('count as shown to visitors, with and without a page of its own', async () => {
    await site([fixture('a', 'Alfa'), fixture('p', 'With page', {}, { own_page: true })]);
    expect(await seen('a')).toMatchObject({ state: 'visible', live_on_save: true, shown_in: [{ kind: 'file', id: 'calendar-main.ics', title: 'All fixtures (Example calendar)', address: `${base}/calendar-main.ics` }] });
    expect(await seen('p')).toMatchObject({ state: 'visible', live_on_save: true, waits_for_publication: [{ kind: 'own_page' }, { kind: 'lists' }, { kind: 'search' }] });
    expect((await seen('p'))!.message).toContain('in All fixtures (Example calendar)');
    await save('a', { title: 'New' });
    expect(await seen('a')).toMatchObject({ state: 'updating', settled: false });
    await runWork();
    expect(await seen('a')).toMatchObject({ state: 'visible', settled: true });
    answers.status = 500;
    await save('a', { status: 'draft' }); await runWork();
    expect(await seen('a')).toMatchObject({ state: 'leaving', earlier_version_visible: true, problem: { message: expect.stringContaining('HTTP 500') } });
    answers.status = 200; await runWork((await nextRun())! + 1);
    expect(await seen('a')).toMatchObject({ state: 'draft', earlier_version_visible: false });
  });

  it('come back after the site moved, with the first publication at its new organization', async () => {
    await site();
    // The state stays with the source's storage; the installation and its settings move.
    await (await store()).deleteDoc(`${paths.site(ORG, SITE)}/live_files/apps`); objects.clear();
    await (await import('../../lib/live-lists')).refreshLiveListsAfterPublication(ORG, SITE, MAIN_VERSION_ID); await runWork();
    expect(ics()).toContain('SUMMARY:Alfa');
  });

  it('never get configuration that is not public', async () => {
    await site();
    await (await store()).updateDoc(paths.extensionInstallation(ORG, SITE, FILES), { public_config: { heading: 'Shown' }, private_config: { internal: 'PRIVATE-CONFIG' } });
    await save('a', { title: 'x' }); await runWork();
    expect(calls.at(-1)!.body.config).toEqual({ heading: 'Shown' }); expect(calls.at(-1)!.text).not.toContain('PRIVATE-CONFIG');
  });

  it('link to a page only while visitors can open it at that address', async () => {
    await site([fixture('p', 'With page', {}, { own_page: true })]);
    const s = await store();
    await s.setDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { publication_id: 'pub1', website_host: 'www.example.com' } });
    await s.setDoc(`${paths.site(ORG, SITE)}/live_files/published-main`, { publication_id: 'pub1', ids: ['p'] });
    await s.updateDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { last_deployed_at: '2026-12-02T10:00:00.000Z' });
    await (await import('../../lib/live-lists')).refreshLiveListsAfterPublication(ORG, SITE, MAIN_VERSION_ID);
    await runWork();
    expect(ics()).toContain('https://www.example.com/fixtures/p/');
    await save('p', { slug: 'moved' }); await runWork();
    expect(ics()).not.toContain('https://www.example.com');
  });
});

function file(body: any, change: Record<string, unknown>) { const answer = calendarAnswer(body) as any; return { ...answer, files: [{ ...answer.files[0], ...change }] }; }
