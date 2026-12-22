// Records from a source outside the site: what a fetch may change, what only
// the editor decides, and what no app can do whatever it answers.

import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MAIN_VERSION_ID, paths, type Page } from '@typeroll/shared';
import type { SourceCtx } from '../../lib/app-content/service';
import { answers, appTransport, calls, fixture, install, ORG, save, SECRET, setSettings, setupSite, SITE, SOURCE, SOURCE_APP, sourceManifest, store } from '../helpers/record-apps';

vi.mock('../../lib/extensions/admin-request', async original => ({ ...await original<object>(), requestApprovedAdmin: (url: URL, input: object, token: string) => appTransport(url, input, token) }));
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.useRealTimers(); });

const editor: SourceCtx = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, canDesign: true, permission: 'write', actor: 'portal', actorId: 'editor@example.com' };
const service = () => import('../../lib/app-content/service');
const page = async (id: string) => (await store()).getDoc<Page & { _provenance?: Record<string, any> }>(paths.page(ORG, SITE, id));
/** Later, so the pause between two fetches has passed. */
let clock = 0;
const later = (ms = 20_000) => { clock += ms; vi.spyOn(Date, 'now').mockImplementation(() => new Date().getTime() + clock); };
async function fetchNow(ctx = editor) { later(); return (await service()).fetchContentSource(ctx, SOURCE); }
const accept = async (input: object, ctx = editor) => (await service()).acceptProposals(ctx, SOURCE, input);
const show = async (ids: string[], ctx = editor) => (await service()).showSourceRecords(ctx, SOURCE, ids);

const team = (id: string, title = id, status = 'published') => ({ id, title, slug: id, status, content_type: 'team', content_mode: 'blocks', blocks: [], fields: {}, date_updated: '2026-12-01T10:00:00.000Z' }) as unknown as Page;
const item = (id: string, title: string, fields: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({ source_id: id, record_id: `league-${id}`, content_type: 'fixture', title, own_page: false, fields: { starts: '2099-05-01', kickoff: '15:00', ...fields }, ...extra });
const says = (...items: unknown[]) => { answers.sync = () => ({ report: { status: 'ok', text: 'Read 3 pages.' }, items, together: [['starts', 'kickoff'], ['home_goals', 'away_goals']], warnings: [] }); };

async function site(pages: Page[] = [], secrets: Record<string, string> = {}) {
  clock = 0;
  await setupSite({ pages });
  const { encryptSecret } = await import('../../lib/secret-crypto');
  await install(SOURCE, sourceManifest, { secret_config_enc: { league_key: encryptSecret(SECRET), other_key: encryptSecret('NOT-FOR-THIS-CALL'), ...secrets } });
  await setSettings(SOURCE_APP, 'import', 'main', { fixture_type: 'fixture', team_type: 'team' });
}

describe('fetching from a source', () => {
  it('sends the settings, the records and only the secrets the call names, signed for exactly these bytes', async () => {
    await site([fixture('mine', 'Mine', { internal: 'kept private' }), team('t1')]);
    says();
    await fetchNow();
    const [call] = calls;
    expect(call!.url).toBe('https://fixtures.example.com/v1/sync');
    expect(call!.claims).toMatchObject({ aud: SOURCE_APP, token_use: 'content_sync', org_id: ORG, site_id: SITE, installation_id: SOURCE, scopes: [], body_sha256: createHash('sha256').update(call!.text).digest('hex') });
    expect(call!.body.secrets).toEqual({ league_key: SECRET });
    expect(call!.text).not.toContain('NOT-FOR-THIS-CALL');
    expect(call!.body.content.pages.find((entry: any) => entry.id === 'mine')).toEqual({ id: 'mine', content_type: 'fixture', status: 'published', title: 'Mine', fields: { starts: '2099-05-01', kickoff: '15:00', internal: 'kept private' }, source_id: null, has_unsaved_changes: false, own_page: false });
    expect(call!.body.site).toEqual({ url: null, time_zone: 'Europe/Stockholm', language: 'sv' });
  });

  it('adds new records as drafts, whatever status the app asks for, and says where they come from', async () => {
    await site();
    says(item('1', 'Alfa – Beta', {}, { status: 'published' }), item('2', 'Gamma – Delta'));
    const view = await fetchNow();
    expect(view).toMatchObject({ state: 'ready', counts: { drafts: 2, new: 0, changed: 0 }, results: [{ record_id: 'league-1', result: 'added' }, { record_id: 'league-2', result: 'added' }] });
    expect(view.drafts[0]).toMatchObject({ record_id: 'league-1', title: 'Alfa – Beta', visibility: { state: 'draft' }, editor_path: '/app/sites/mysite/pages/league-1' });
    expect(view.message).toContain('2 new records are drafts, which visitors do not see.');
    expect(await page('league-1')).toMatchObject({ status: 'draft', own_page: false, fields: { kickoff: '15:00' }, _provenance: { kickoff: { source: 'portal', actor: 'editor@example.com', import_run_id: `app:${SOURCE_APP}` } } });
    says(item('1', 'Alfa – Beta'), item('2', 'Gamma – Delta'));
    expect((await fetchNow()).counts).toMatchObject({ drafts: 2, new: 0, changed: 0, unchanged: 2 });
  });

  it('changes nothing visitors see: a changed record is a proposal with both values', async () => {
    await site();
    says(item('1', 'A – B')); await fetchNow(); await show(['league-1']);
    says(item('1', 'A – B', { starts: '2099-06-02', kickoff: '17:00' }));
    const before = await page('league-1'), view = await fetchNow();
    expect(await page('league-1')).toEqual(before);
    expect(view.proposals).toMatchObject([{ kind: 'changed', status: 'published', record_id: 'league-1', fields: [{ name: 'starts', label: 'Date', yours: '2099-05-01', theirs: '2099-06-02', stays: false }, { name: 'kickoff', yours_text: '15:00', theirs_text: '17:00' }] }]);
    const done = await accept({ use: [view.proposals[0]!.id] });
    expect(done).toMatchObject({ proposals: [], results: [{ result: 'updated', visibility: { state: expect.any(String) } }] });
    expect((await page('league-1'))!.fields).toMatchObject({ starts: '2099-06-02', kickoff: '17:00' });
    expect((await (await store()).listDocs(`${paths.page(ORG, SITE, 'league-1')}/revisions`)).length).toBeGreaterThan(0);
  });

  it('keeps what an editor changed, with the fields that are only true together, and shows both values', async () => {
    await site();
    says(item('1', 'A – B')); await fetchNow(); await show(['league-1']);
    await save('league-1', { fields: { ...(await page('league-1'))!.fields, kickoff: '15:30' } as never });
    says(item('1', 'A – B', { starts: '2099-06-02', kickoff: '17:00', home_goals: 2, away_goals: 1 }));
    const view = await fetchNow();
    expect(view.proposals[0]!.fields.map(({ name, stays }) => [name, stays])).toEqual([['starts', true], ['kickoff', true], ['home_goals', false], ['away_goals', false]]);
    await accept({ use: [view.proposals[0]!.id] });
    expect((await page('league-1'))!.fields).toMatchObject({ starts: '2099-05-01', kickoff: '15:30', home_goals: 2, away_goals: 1 });
    // It stays at every later fetch too, and is not asked about.
    expect(await fetchNow()).toMatchObject({ proposals: [], your_changes: [{ record_id: 'league-1', fields: [{ name: 'starts' }, { name: 'kickoff', yours: '15:30', theirs: '17:00', stays: true }] }] });
    // The editor writes what the source says: the field follows the source again.
    await save('league-1', { fields: { ...(await page('league-1'))!.fields, starts: '2099-06-02', kickoff: '17:00' } as never });
    expect((await fetchNow()).your_changes).toEqual([]);
    says(item('1', 'A – B', { starts: '2099-06-02', kickoff: '18:00', home_goals: 2, away_goals: 1 }));
    expect((await fetchNow()).proposals).toMatchObject([{ fields: [{ name: 'kickoff', yours: '17:00', theirs: '18:00', stays: false }] }]);
  });

  it('never touches a record the editor made; the app can only ask, once', async () => {
    await site([fixture('mine', 'A - B', { kickoff: '14:00', tickets: 'https://tickets.example.com' })]);
    says(item('1', 'A – B', {}, { same_as: 'mine' }));
    const before = await page('mine'), view = await fetchNow();
    expect(await page('mine')).toEqual(before); expect(await page('league-1')).toBeNull();
    expect(view.proposals).toMatchObject([{ kind: 'question', record_id: 'mine', fields: [{ name: 'title', yours: 'A - B', theirs: 'A – B' }, { name: 'kickoff', yours: '14:00', theirs: '15:00' }] }]);
    await accept({ keep: [view.proposals[0]!.id] });
    const again = await fetchNow();
    expect(again).toMatchObject({ proposals: [], counts: { questions: 0, new: 0, drafts: 0 }, keep_mine: [{ record_id: 'mine', source_id: '1' }] });
    expect(await page('mine')).toEqual(before);
    await accept({ ask_again: ['1'] });
    const asked = await fetchNow();
    const used = await accept({ use: [asked.proposals[0]!.id] });
    expect(used.results).toMatchObject([{ record_id: 'mine', result: 'updated' }]);
    expect(await page('mine')).toMatchObject({ title: 'A – B', status: 'published', fields: { kickoff: '15:00', tickets: 'https://tickets.example.com' } });
    says(item('1', 'A – B', { kickoff: '16:00' }));
    expect((await fetchNow()).proposals).toMatchObject([{ kind: 'changed', record_id: 'mine' }]);
  });

  it('asks instead of overwriting when the id an app wants is taken by a record of the editor', async () => {
    await site([fixture('league-1', 'Made by hand')]);
    says(item('1', 'A – B'));
    expect((await fetchNow()).proposals).toMatchObject([{ kind: 'question', record_id: 'league-1' }]);
    expect((await page('league-1'))!.title).toBe('Made by hand');
  });

  it('does not bring back a deleted record by itself, and an item missing from an answer means nothing', async () => {
    await site();
    says(item('1', 'A – B'), item('2', 'C – D')); await fetchNow(); await show(['league-1', 'league-2']);
    await (await import('../../lib/version-store')).vstore.deletePage(ORG, SITE, MAIN_VERSION_ID, 'league-1');
    says(item('1', 'A – B'));
    const view = await fetchNow();
    expect(await page('league-1')).toBeNull(); expect(await page('league-2')).toMatchObject({ status: 'published' });
    expect(view.proposals).toMatchObject([{ kind: 'removed', record_id: 'league-1' }]);
    await accept({ use: [view.proposals[0]!.id] });
    expect(await page('league-1')).toMatchObject({ status: 'draft' });
  });

  it('an old proposal cannot overwrite a newer edit, an unsaved draft or a record that changed type', async () => {
    await site();
    says(item('1', 'A – B'), item('2', 'C – D')); await fetchNow(); await show(['league-1', 'league-2']);
    says(item('1', 'A – B', { home_goals: 1, away_goals: 0 }), item('2', 'C – D', { home_goals: 3, away_goals: 3 }));
    const view = await fetchNow(), [first, second] = view.proposals;
    // Another field than the ones proposed, but one the source speaks of.
    await save('league-1', { fields: { ...(await page('league-1'))!.fields, kickoff: '20:00' } as never });
    const { mergeWorkingCopy } = await import('../../lib/working-copy');
    await mergeWorkingCopy(editor, { kind: 'page', id: 'league-2' }, { title: 'Being written' }, 'other@example.com');
    const done = await accept({ use: [first!.id, second!.id] });
    expect(done.results).toMatchObject([{ record_id: 'league-1', result: 'failed', code: 'outdated' }, { record_id: 'league-2', result: 'failed', code: 'unsaved_changes' }]);
    expect(done.message).toContain('Not done for 2 records: “A – B”, “C – D”.');
    expect((await page('league-1'))!.fields).toMatchObject({ kickoff: '20:00' }); expect((await page('league-1'))!.fields!.home_goals).toBeUndefined();
    expect((await page('league-2'))!.title).toBe('C – D');
    expect(done.proposals[0]!.problem).toContain('changed after it was fetched');
    expect((await accept({ use: ['something-else'] })).results).toMatchObject([{ result: 'failed', code: 'outdated' }]);
    later(25 * 3_600_000);
    await expect(accept({ use: [second!.id] })).rejects.toMatchObject({ status: 409, code: 'proposals_expired' });
  });

  it('shows chosen drafts in one step and says which were not shown and why', async () => {
    await site([fixture('mine', 'Mine', {}, { status: 'draft' })]);
    says(item('1', 'A – B'), item('2', 'C – D')); await fetchNow();
    const { mergeWorkingCopy } = await import('../../lib/working-copy');
    await mergeWorkingCopy(editor, { kind: 'page', id: 'league-2' }, { title: 'Being written' }, 'other@example.com');
    const view = await show(['league-1', 'league-2', 'mine']);
    expect(view.results).toMatchObject([{ record_id: 'league-1', result: 'shown', visibility: { record: { status: 'published' } } }, { record_id: 'league-2', result: 'failed', code: 'unsaved_changes' }, { record_id: 'mine', result: 'failed', code: 'not_found' }]);
    expect((await page('mine'))!.status).toBe('draft');
    expect(view.drafts.map(draft => draft.record_id)).toEqual(['league-2']);
    expect((await show(['league-1'])).results).toMatchObject([{ result: 'already_visible' }]);
    // Hidden again by an editor: it is not offered as new.
    await save('league-1', { status: 'draft' });
    expect((await fetchNow()).drafts.map(draft => draft.record_id)).toEqual(['league-2']);
  });

  it('needs the right to change those content types, not to administer the site', async () => {
    await site();
    says(item('1', 'A – B'));
    const reader = { ...editor, permission: 'read' as const }, limited = { ...editor, permission: 'write' as const, contentTypes: ['fixture'] };
    await expect(fetchNow(reader)).rejects.toMatchObject({ status: 403 });
    await expect(fetchNow(limited)).rejects.toMatchObject({ status: 403, message: expect.stringContaining('Teams') });
    await expect(show(['x'], limited)).rejects.toMatchObject({ status: 403 });
    await expect(accept({ use: ['x'] }, reader)).rejects.toMatchObject({ status: 403 });
    await expect(fetchNow({ ...editor, versionId: 'draft-branch' })).rejects.toMatchObject({ code: 'main_only' });
    expect(calls).toHaveLength(0);
    expect(await (await service()).listContentSources(reader)).toMatchObject([{ id: SOURCE, action_label: 'Fetch fixtures', source_name: 'the league', can_edit: false }]);
    expect((await fetchNow({ ...limited, contentTypes: ['fixture', 'team'] })).counts.drafts).toBe(1);
  });

  it('adds nothing for someone who may not change the structure of a handed-over site', async () => {
    await site();
    await (await store()).updateDoc(paths.settings(ORG, SITE), { handover: { lock_structure: true } });
    says(item('1', 'A – B'));
    const view = await fetchNow({ ...editor, canDesign: false });
    expect(view.counts).toMatchObject({ drafts: 0, new: 1 });
    expect(view.results).toMatchObject([{ result: 'failed', code: 'structure_locked' }]);
  });

  it.each([
    ['the secret in its report', () => ({ report: { status: 'ok', text: `used ${SECRET}` }, items: [] }), 'held a secret'],
    ['the secret in a field', () => ({ report: { status: 'ok' }, items: [item('1', 'A', { kickoff: SECRET })] }), 'held a secret'],
    ['a content type the settings do not name', () => ({ report: { status: 'ok' }, items: [item('1', 'A', {}, { content_type: 'page' })] }), 'content type'],
    ['the same item twice', () => ({ report: { status: 'ok' }, items: [item('1', 'A'), item('1', 'A')] }), 'twice'],
    ['half an answer', () => ({ items: [item('1', 'A')] }), 'report.status'],
    ['no items', () => ({ report: { status: 'ok' } }), 'must hold items'],
  ])('uses nothing of an answer with %s', async (_name, answer, reason) => {
    await site();
    const log = vi.spyOn(console, 'warn').mockImplementation(() => undefined), errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answers.sync = answer;
    const view = await fetchNow();
    expect(view).toMatchObject({ state: 'failed', counts: { drafts: 0, new: 0 } });
    expect(view.problem!.message).toContain(reason);
    const everything = JSON.stringify([view, log.mock.calls, errors.mock.calls, await (await store()).getDoc(`${paths.site(ORG, SITE)}/content_sources/${SOURCE_APP}`)]);
    expect(everything).not.toContain(SECRET);
  });

  it('never stores, logs or returns the secret, also when the app fails', async () => {
    await site();
    const lines: unknown[] = [];
    for (const method of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, method).mockImplementation((...args) => { lines.push(args); });
    answers.status = 500; answers.sync = body => ({ error: `bad key ${body.secrets.league_key}` });
    const view = await fetchNow();
    expect(view.problem!.message).toBe('The app answered HTTP 500. Nothing was changed.');
    const s = await store(), stored = await Promise.all([s.getDoc(`${paths.site(ORG, SITE)}/content_sources/${SOURCE_APP}`), s.getDoc(paths.extensionInstallation(ORG, SITE, SOURCE)), s.listDocs(`${paths.site(ORG, SITE)}/extension_audit`)]);
    expect(JSON.stringify([view, lines, stored])).not.toContain(SECRET);
    expect(calls[0]!.text).toContain(SECRET);
  });

  it('keeps earlier proposals when the source cannot be read, and says so in the app\'s words', async () => {
    await site();
    says(item('1', 'A – B')); await fetchNow(); await show(['league-1']);
    says(item('1', 'A – B', { kickoff: '19:00' })); await fetchNow();
    answers.sync = () => ({ report: { status: 'stopped', text: 'The league did not accept the key.' } });
    expect(await fetchNow()).toMatchObject({ state: 'failed', problem: { message: 'The league did not accept the key.' }, counts: { changed: 1 } });
  });

  it('is not asked again at every tap', async () => {
    await site();
    says(); await fetchNow();
    await expect((await service()).fetchContentSource(editor, SOURCE)).rejects.toMatchObject({ status: 409, code: 'fetch_running' });
    expect(calls).toHaveLength(1);
  });

  it('says which items do not fit the site and uses the others', async () => {
    await site();
    says(item('1', 'A – B', { referee: 'x' }), item('2', 'C – D'));
    const view = await fetchNow();
    expect(view.counts.drafts).toBe(1);
    expect(view.warnings).toMatchObject([{ code: 'item_invalid', message: '“A – B” cannot be used: referee is not a field of Fixtures.' }]);
  });

  it('needs both permissions and an app that may run here', async () => {
    await site();
    const s = await store();
    await s.updateDoc(paths.extensionInstallation(ORG, SITE, SOURCE), { granted_scopes: ['content:read'] });
    await expect(fetchNow()).rejects.toMatchObject({ status: 409, code: 'app_permission_missing' });
    await s.updateDoc(paths.extensionInstallation(ORG, SITE, SOURCE), { granted_scopes: ['content:read', 'content:write'], status: 'disabled' });
    await expect(fetchNow()).rejects.toMatchObject({ status: 404 });
    expect(await (await service()).listContentSources(editor)).toEqual([]);
    expect(calls).toHaveLength(0);
  });
});

describe('answers that are remembered', () => {
  it('turns down a change for exactly that value, shows it, and takes the no back', async () => {
    await site();
    says(item('1', 'A – B')); await fetchNow(); await show(['league-1']);
    says(item('1', 'A – B', { kickoff: '17:00' }));
    const view = await fetchNow();
    const done = await accept({ decline: [view.proposals[0]!.id] });
    expect(done).toMatchObject({ results: [{ result: 'declined' }], proposals: [], declined: [{ source_id: '1', kind: 'changed', record_id: 'league-1', fields: [{ name: 'kickoff', yours: '15:00', theirs: '17:00' }] }] });
    expect(await fetchNow()).toMatchObject({ proposals: [], your_changes: [], declined: [{ source_id: '1' }] });
    // Another field changes: only that one is asked about, and using it leaves the no in place.
    says(item('1', 'A – B', { kickoff: '17:00', home_goals: 1, away_goals: 0 }));
    const goals = await fetchNow();
    expect(goals.proposals[0]!.fields.map(field => field.name)).toEqual(['starts', 'kickoff', 'home_goals', 'away_goals'].slice(2));
    await accept({ use: [goals.proposals[0]!.id] });
    expect((await page('league-1'))!.fields).toMatchObject({ kickoff: '15:00', home_goals: 1 });
    expect(await fetchNow()).toMatchObject({ proposals: [], your_changes: [], declined: [{ fields: [{ name: 'kickoff' }] }] });
    // The source says something else about it: asked again.
    says(item('1', 'A – B', { kickoff: '18:00', home_goals: 1, away_goals: 0 }));
    expect(await fetchNow()).toMatchObject({ declined: [], proposals: [{ fields: [{ name: 'kickoff', theirs: '18:00' }] }] });
    says(item('1', 'A – B', { kickoff: '17:00', home_goals: 1, away_goals: 0 }));
    expect((await fetchNow()).declined).toHaveLength(1);
    expect(await accept({ ask_again: ['1'] })).toMatchObject({ declined: [], results: [{ result: 'asked_again' }] });
    expect((await fetchNow()).proposals).toHaveLength(1);
  });

  it('asks once about a deleted record, and again only for another value', async () => {
    await site();
    says(item('1', 'A – B')); await fetchNow(); await show(['league-1']);
    await (await import('../../lib/version-store')).vstore.deletePage(ORG, SITE, MAIN_VERSION_ID, 'league-1');
    expect((await fetchNow()).proposals).toMatchObject([{ kind: 'removed' }]);
    expect(await fetchNow()).toMatchObject({ proposals: [], declined: [{ source_id: '1', kind: 'removed', title: 'A – B' }] });
    says(item('1', 'A – B', { starts: '2099-07-01' }));
    const again = await fetchNow();
    expect(again.proposals).toMatchObject([{ kind: 'removed' }]);
    await accept({ use: [again.proposals[0]!.id] });
    expect(await page('league-1')).toMatchObject({ status: 'draft', fields: { starts: '2099-07-01' } });
    expect(await fetchNow()).toMatchObject({ proposals: [], declined: [] });
  });

  it('takes away a new draft that is not wanted, but never one that someone has worked on', async () => {
    await site();
    says(item('1', 'A – B'), item('2', 'C – D')); await fetchNow();
    await save('league-2', { title: 'C – D, our words' });
    const { commitWorkingCopy, mergeWorkingCopy } = await import('../../lib/working-copy');
    await mergeWorkingCopy(editor, { kind: 'page', id: 'league-2' }, { title: 'Our words' }, 'e'); await commitWorkingCopy(editor, { kind: 'page', id: 'league-2' }, 'e', 'portal');
    const view = await accept({ decline_records: ['league-1', 'league-2'] });
    expect(view.results).toMatchObject([{ record_id: 'league-1', result: 'declined' }, { record_id: 'league-2', result: 'failed', code: 'changed_here' }]);
    expect(await page('league-1')).toBeNull(); expect(await page('league-2')).toMatchObject({ title: 'Our words' });
    expect(view.declined).toMatchObject([{ source_id: '1', title: 'A – B' }]);
    expect(await fetchNow()).toMatchObject({ results: [], declined: [{ source_id: '1' }] });
    expect(await page('league-1')).toBeNull();
    await accept({ ask_again: ['1'] });
    expect((await fetchNow()).proposals).toMatchObject([{ kind: 'removed', record_id: 'league-1' }]);
    await expect(accept({ decline_records: [] })).rejects.toMatchObject({ status: 400 });
  });

  it('adds the source\'s as its own draft when the two are different ones', async () => {
    await site([fixture('league-1', 'Made by hand')]);
    says(item('1', 'A – B'));
    const view = await fetchNow();
    const done = await accept({ separate: [view.proposals[0]!.id] });
    expect(done.results).toMatchObject([{ result: 'added' }]);
    expect(await page('league-1')).toMatchObject({ title: 'Made by hand', status: 'published' }); expect(await page('league-1-2')).toMatchObject({ title: 'A – B', status: 'draft' });
    expect(await fetchNow()).toMatchObject({ proposals: [], counts: { drafts: 1, unchanged: 1 } });
  });
});

describe('records that need each other', () => {
  const club = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ source_id: `t${id}`, record_id: `team-${id}`, content_type: 'team', title, fields: {}, ...extra });
  async function required() { await site(); const s = await store(), { id: _id, ...type } = (await s.getDoc<any>(paths.contentType(ORG, SITE, 'fixture')))!; await s.setDoc(paths.contentType(ORG, SITE, 'fixture'), { ...type, fields: type.fields.map((field: any) => field.name === 'home' ? { ...field, required: true } : field) }); }

  it('are added in the right order, with what the app says about them', async () => {
    await site();
    says(item('1', 'A – B', { home: 'team-a' }, { note: 'Moved to a neutral ground.' }), club('a', 'Alfa'));
    const view = await fetchNow();
    expect(view.results).toMatchObject([{ record_id: 'team-a', result: 'added' }, { record_id: 'league-1', result: 'added' }]);
    expect(view.drafts.find(draft => draft.record_id === 'league-1')).toMatchObject({ note: 'Moved to a neutral ground.', fields: expect.arrayContaining([{ label: 'Home', text: 'Alfa' }]) });
  });

  it('are not added or changed when the one they point to is missing', async () => {
    await site();
    says(item('1', 'A – B', { home: 'team-x' }));
    const view = await fetchNow();
    expect(view.results).toMatchObject([{ record_id: 'league-1', result: 'failed', code: 'reference_missing', message: 'Its Home “team-x” is not on the site.' }]);
    expect(await page('league-1')).toBeNull(); expect(view.proposals[0]!.problem).toContain('is not on the site');
    says(item('1', 'A – B')); await fetchNow();
    says(item('1', 'A – B', { home: 'team-x' }));
    const changed = await fetchNow(), done = await accept({ use: [changed.proposals[0]!.id] });
    expect(done.results).toMatchObject([{ result: 'failed', code: 'reference_missing' }]);
    expect((await page('league-1'))!.fields!.home).toBeUndefined();
  });

  it('wait for the answer to a question, and then point to the record the editor chose', async () => {
    await site([team('mine', 'Alfa FC')]);
    says(item('1', 'A – B', { home: 'team-a' }), club('a', 'Alfa', { same_as: 'mine' }));
    const view = await fetchNow();
    expect(view.results).toMatchObject([{ record_id: 'league-1', result: 'failed', message: expect.stringContaining('Answer the question about it first') }]);
    const question = view.proposals.find(proposal => proposal.kind === 'question')!, waiting = view.proposals.find(proposal => proposal.kind === 'new')!;
    expect((await accept({ keep: [question.id], use: [waiting.id] })).results).toMatchObject([{ result: 'kept' }, { result: 'added' }]);
    expect((await page('league-1'))!.fields!.home).toBe('mine');
    expect(await fetchNow()).toMatchObject({ proposals: [], your_changes: [], counts: { unchanged: 1 } });
  });

  it('are not shown without what they need, which can be shown with them', async () => {
    await required();
    const s = await store(), { id: _id, ...type } = (await s.getDoc<any>(paths.contentType(ORG, SITE, 'team')))!;
    await s.setDoc(paths.contentType(ORG, SITE, 'team'), { ...type, fields: [...type.fields, { name: 'crest', type: 'image', label: 'Crest' }] });
    says(club('a', 'Alfa'), club('b', 'Beta'), item('1', 'A – B', { home: 'team-a', away: 'team-b' }));
    await fetchNow();
    const refused = await show(['league-1']);
    expect(refused.results).toEqual([{ record_id: 'league-1', title: 'A – B', result: 'failed', code: 'needs_records', message: 'Its Home “Alfa” is a draft, so visitors would see it without one.', needs: [{ record_id: 'team-a', title: 'Alfa' }] }]);
    expect((await page('league-1'))!.status).toBe('draft');
    const both = await show(['league-1', 'team-a']);
    expect(both.results).toMatchObject([{ record_id: 'league-1', result: 'shown', warnings: ['“Alfa” has no picture (Crest).', 'Its Away “Beta” is a draft, so visitors do not see it.'] }, { record_id: 'team-a', result: 'shown' }]);
    await save('league-1', { status: 'draft', date_published: undefined } as never);
    await (await import('../../lib/version-store')).vstore.deletePage(ORG, SITE, MAIN_VERSION_ID, 'team-a');
    expect((await show(['league-1'])).results).toMatchObject([{ result: 'failed', code: 'needs_missing' }]);
  });

  it('an ordinary save is not refused for a draft reference, as before', async () => {
    await required();
    says(club('a', 'Alfa'), item('1', 'A – B', { home: 'team-a' })); await fetchNow();
    await (await import('../../lib/content-write')).applyContentWrite(editor, { kind: 'page', id: 'league-1' }, { status: 'published' }, { updatedBy: 'e', actor: 'portal' });
    expect((await page('league-1'))!.status).toBe('published');
  });
});
