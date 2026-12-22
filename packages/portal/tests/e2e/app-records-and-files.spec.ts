/**
 * An app without a backend of its own, as people meet it: an administrator
 * chooses content types by name and enters the app's key, and an editor looks
 * through what a fetch brought, keeps some, uses some and shows some. The
 * app's answer is arranged in the store, since a test never reaches a network;
 * everything the editor then does is really written.
 */
import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { compareWithSite, seenValues, type SourceLink } from '../../src/lib/app-content/compare';
import type { SourceItem } from '../../src/lib/app-content/contract';
import { authenticatePersona } from './helpers/auth';
import { gotoReady, reloadReady, waitForHydration } from './helpers/ready';
import { CORE_MAIN, CORE_SITE, e2eStore } from './helpers/store';

const DEVELOPER = 'organizations/e2e-apps', SOURCE = 'inst_fixtures', FILES = 'inst_calendar', SOURCE_APP = 'org.example.fixtures', FILES_APP = 'org.example.calendar';
const at = '2026-12-01T10:00:00.000Z', site = '/app/sites/e2e-core-site';
const base = { schema_version: 3, version: '1.0.0', runtime_compatibility: '>=0.50.0 <1.0.0', distribution: 'private', developer: { name: 'Example developer', support_url: 'https://example.com', privacy_url: 'https://example.com' } };
const sourceManifest = { ...base, id: SOURCE_APP, name: 'Example fixtures', permissions: [{ scope: 'content:read', reason: 'Compare.' }, { scope: 'content:write', reason: 'Save.' }],
  config_schema: { type: 'object', properties: { league_key: { type: 'string', format: 'secret', title: 'League key', description: 'From the league’s club pages.' }, season: { type: 'string', title: 'Season' }, language: { type: 'string', title: 'Names in', enum: ['sv', 'en'], enum_labels: ['Swedish', 'English'], default: 'sv' } } },
  record_types: [{ type: 'import', label: 'What to fetch', description: 'Which content types the fixtures and teams are.', shape: 'entry', title_field: 'name', permissions: { read: 'write', write: 'admin' }, max_records: 1,
    schema: { type: 'object', required: ['name'], properties: { name: { type: 'string', title: 'Name' }, fixture_type: { type: 'string', format: 'content_type', title: 'Content type for fixtures' }, date_field: { type: 'string', format: 'content_field', content_type_from: 'fixture_type', title: 'Date field' }, team_type: { type: 'string', format: 'content_type', title: 'Content type for teams' } } } }],
  content_sync: { input_format: 'content_sync_v1', path: '/sync', action_label: 'Fetch fixtures', source_name: 'the league', record_types: ['import'], secrets: ['league_key'], content_types_from: [{ record_type: 'import', field: 'fixture_type' }, { record_type: 'import', field: 'team_type' }] },
  api: { base_url: 'https://fixtures.invalid/v1', authentication: 'signed_installation', routes: [] } };
const filesManifest = { ...base, id: FILES_APP, name: 'Example calendar', permissions: [{ scope: 'content:read', reason: 'Read what visitors see.' }],
  record_types: [{ type: 'calendar', label: 'Calendar', description: 'A calendar people subscribe to.', shape: 'entry', title_field: 'name', permissions: { read: 'read', write: 'admin' }, schema: { type: 'object', required: ['name'], properties: { name: { type: 'string', title: 'Name' }, content_type: { type: 'string', format: 'content_type', title: 'Content type' } } } }],
  live_files: { input_format: 'saved_records_v1', path: '/live', extensions: ['ics'], record_types: ['calendar'], content_types_from: [{ record_type: 'calendar', field: 'content_type' }] },
  api: { base_url: 'https://calendar.invalid/v1', authentication: 'signed_installation', routes: [] } };
const fixtureType = { name: 'e2e_fixture', label_singular: 'Fixture', label_plural: 'Fixtures', route_template: '', created_at: at, fields: [{ name: 'starts', type: 'date', label: 'Date' }, { name: 'kickoff', type: 'text', label: 'Kick-off' }, { name: 'home', type: 'page_ref', label: 'Home team', ref_content_type: 'e2e_team', required: true }, { name: 'venue', type: 'text', label: 'Venue' }] };
const teamType = { name: 'e2e_team', label_singular: 'Team', label_plural: 'Teams', route_template: '', created_at: at, fields: [{ name: 'crest', type: 'image', label: 'Crest' }] };
const types = new Map([['e2e_fixture', { id: 'e2e_fixture', ...fixtureType }], ['e2e_team', { id: 'e2e_team', ...teamType }]] as never);
const record = (id: string, type: string, title: string, fields: object, extra: object = {}) => ({ id, title, slug: id, status: 'published', content_type: type, content_mode: 'blocks', blocks: [], own_page: false, fields, date_updated: at, ...extra });
const item = (id: string, title: string, fields: object, extra: object = {}): SourceItem => ({ source_id: id, record_id: `e2e-league-${id}`, content_type: 'e2e_fixture', title, own_page: false, fields: { starts: '2027-05-01', kickoff: '15:00', home: 'e2e-alfa', ...fields }, ...extra }) as SourceItem;
const sources = `${CORE_SITE}/content_sources/${SOURCE_APP}`, linkPath = (id: string) => `${sources}/links/${createHash('sha256').update(id).digest('hex').slice(0, 32)}`;
const link = (entry: SourceItem): SourceLink => ({ source_id: entry.source_id, record_id: entry.record_id, content_type: entry.content_type, seen: seenValues(entry), by: 'e2e', at, ...(entry.note ? { note: entry.note } : {}) });

/** What the app says when the button is pressed: two new records, a moved one, one that an editor changed, and one that looks like an own record. */
const moved = item('1', 'Alfa – Beta', { starts: '2027-05-08', kickoff: '18:30' }), edited = item('2', 'Alfa – Gamma', { venue: 'League Arena', kickoff: '17:00' });
const answer = [moved, edited, item('3', 'Alfa – Delta', {}, { note: 'The league has not confirmed the time.' }), item('4', 'Epsilon – Alfa', { home: 'e2e-epsilon', starts: '2027-06-12' }), { ...item('5', 'Epsilon', {}), record_id: 'e2e-epsilon', content_type: 'e2e_team', fields: {} } as SourceItem, item('6', 'Alfa – Zeta', { starts: '2027-08-01' }, { same_as: 'e2e-own' })];

async function arrange() {
  await e2eStore.deleteTree(sources, `${CORE_SITE}/live_files/apps`, `${CORE_SITE}/records/${SOURCE_APP}`, `${CORE_SITE}/records/${FILES_APP}`);
  await e2eStore.delete(...answer.map(entry => `${CORE_MAIN}/pages/${entry.record_id}`));
  for (const [id, manifest] of [[SOURCE, sourceManifest], [FILES, filesManifest]] as const) await e2eStore.setMany([
    [`${DEVELOPER}/extensions/${manifest.id}`, { developer_org_id: 'e2e-apps', name: manifest.name, distribution: 'private', status: 'active', allowed_site_ids: ['e2e-core/e2e-core-site'], trusted_origins: [], client_id: id, created_at: at, updated_at: at }],
    [`${DEVELOPER}/extensions/${manifest.id}/versions/1.0.0`, { extension_id: manifest.id, version: '1.0.0', schema_version: 3, manifest, manifest_sha256: '', status: 'published', compatibility: manifest.runtime_compatibility, created_at: at, created_by: 'e2e' }],
    [`${CORE_SITE}/extension_installations/${id}`, { extension_id: manifest.id, developer_org_id: 'e2e-apps', version: '1.0.0', owner_org_id: 'e2e-core', site_id: 'e2e-core-site', status: 'enabled', granted_scopes: manifest.permissions.map(entry => entry.scope), public_config: {}, installed_by: 'e2e', installed_at: at, updated_at: at }],
  ]);
  const settings = { name: 'League', fixture_type: 'e2e_fixture', team_type: 'e2e_team', _meta: { created_at: at, created_by: 'e2e', updated_at: at, updated_by: 'e2e' }, _seq: 1 }, index = { count: 1, chars: 10, seq: 1, updated_at: at, updated_by: 'e2e' };
  await e2eStore.setMany([
    [`${CORE_MAIN}/content_types/e2e_fixture`, fixtureType], [`${CORE_MAIN}/content_types/e2e_team`, teamType],
    [`${CORE_SITE}/records/${SOURCE_APP}`, { types: { import: index } }], [`${CORE_SITE}/records/${SOURCE_APP}/import/main`, settings],
    [`${CORE_SITE}/records/${FILES_APP}`, { types: { calendar: index } }], [`${CORE_SITE}/records/${FILES_APP}/calendar/main`, { ...settings, name: 'All fixtures', content_type: 'e2e_fixture' }],
    [`${CORE_MAIN}/pages/e2e-alfa`, record('e2e-alfa', 'e2e_team', 'Alfa', { crest: 'https://media.example.com/alfa.png' })],
    [`${CORE_MAIN}/pages/e2e-own`, record('e2e-own', 'e2e_fixture', 'Alfa against Zeta', { starts: '2027-08-02', kickoff: '14:00', home: 'e2e-alfa' })],
    [`${CORE_MAIN}/pages/e2e-league-1`, record('e2e-league-1', 'e2e_fixture', 'Alfa – Beta', { starts: '2027-05-01', kickoff: '15:00', home: 'e2e-alfa' }, { date_published: at })],
    [`${CORE_MAIN}/pages/e2e-league-2`, record('e2e-league-2', 'e2e_fixture', 'Alfa – Gamma', { starts: '2027-05-01', kickoff: '15:00', home: 'e2e-alfa', venue: 'Our own field' }, { date_published: at })],
    [linkPath('1'), link(item('1', 'Alfa – Beta', {}))], [linkPath('2'), link(item('2', 'Alfa – Gamma', { venue: 'Old Arena' }))],
  ]);
}

/** The app's answer, compared by the code the server uses and stored as a fetch stores it. */
async function answerFetch(page: Page) {
  await page.route('**/content-sources/inst_fixtures/fetch', async route => {
    const pages = new Map((await e2eStore.list(`${CORE_MAIN}/pages`)).map(entry => [entry.id, entry])), links = new Map((await e2eStore.list(`${sources}/links`)).map(entry => [entry.source_id, entry]));
    const compared = compareWithSite({ items: answer, together: [['starts', 'kickoff']], pages: pages as never, links: links as never, types }), added = compared.proposals.filter(entry => entry.kind === 'new');
    for (const { item: entry } of added) await e2eStore.setMany([[`${CORE_MAIN}/pages/${entry.record_id}`, record(entry.record_id, entry.content_type, entry.title, entry.fields, { status: 'draft' })], [linkPath(entry.source_id), link(entry)]]);
    await e2eStore.set(sources, { fetched_at: new Date().toISOString(), fetched_by: 'editor', problem: null, report: 'Read 6 fixtures of the 2027 season.', warnings: [{ code: 'x', message: 'The league has no address for Epsilon.' }], proposals: compared.proposals.filter(entry => entry.kind !== 'new'), kept: compared.kept, declined: compared.declined, unchanged: compared.unchanged });
    const view = (await (await page.request.get('/api/sites/e2e-core-site/content-sources/inst_fixtures')).json()).content_source;
    await route.fulfill({ json: { content_source: { ...view, results: added.map(entry => ({ record_id: entry.record_id, title: entry.title, result: 'added' })) } } });
  });
}
const saved = (id: string) => e2eStore.read(`${CORE_MAIN}/pages/${id}`);
const section = (page: Page, name: string) => page.locator(`[data-source-section="${name}"]`);
async function fits(page: Page) { expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true); }

for (const width of [390, 1280]) {
  test(`an editor fetches, decides and shows records at ${width}px`, async ({ page }, info) => {
    await arrange(); await answerFetch(page);
    await authenticatePersona(page, 'editor'); await page.setViewportSize({ width, height: 900 });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });

    await gotoReady(page, `${site}/pages?content_type=e2e_fixture`);
    await shot('list');
    await page.locator(`[data-content-source="${SOURCE}"]`).click();
    await expect(page.getByRole('heading', { name: 'Fetch fixtures', level: 1 })).toBeVisible();
    await expect(page.getByText('3 added as drafts.')).toBeVisible();
    expect(new URL(page.url()).hash).toBe('');
    // Nothing visitors see has changed.
    expect((await saved('e2e-league-1')).fields.starts).toBe('2027-05-01');
    await expect(section(page, 'drafts').getByText('The league has not confirmed the time.')).toBeVisible();
    await expect(page.getByText('The league has no address for Epsilon.')).toBeVisible();
    await fits(page); await shot('fetched');

    // A fixture is not shown without its team; both are offered.
    await section(page, 'drafts').getByLabel('Epsilon – Alfa', { exact: true }).check();
    await section(page, 'drafts').getByRole('button', { name: 'Show on the site (1)' }).click();
    await expect(page.getByText('Its Home team “Epsilon” is a draft, so visitors would see it without one.')).toBeVisible();
    await fits(page); await shot('needs-both');
    await page.getByRole('button', { name: 'Show Epsilon and Epsilon – Alfa' }).click();
    await expect(page.getByText('2 made visible.')).toBeVisible();
    await expect(page.getByText('“Epsilon” has no picture (Crest).')).toBeVisible();
    expect([(await saved('e2e-league-4')).status, (await saved('e2e-epsilon')).status, (await saved('e2e-league-3')).status]).toEqual(['published', 'published', 'draft']);

    // A change: both values, what was changed here stays, and only the chosen one is used.
    const changed = section(page, 'changed');
    await expect(changed.locator('[data-field="venue"]')).toContainText('You changed this, so yours stays.');
    await expect(changed.locator('[data-field="starts"]')).toContainText('2027-05-01'); await expect(changed.locator('[data-field="starts"]')).toContainText('2027-05-08');
    await changed.getByLabel('Alfa – Beta', { exact: true }).check();
    await changed.getByRole('button', { name: 'Use the new values (1)' }).click();
    await expect(page.getByText('1 updated.')).toBeVisible();
    expect((await saved('e2e-league-1')).fields).toMatchObject({ starts: '2027-05-08', kickoff: '18:30' });
    await changed.getByLabel('Alfa – Gamma', { exact: true }).check();
    await changed.getByRole('button', { name: 'Don’t ask again (1)' }).click();
    await expect(page.getByText('Turned down (1)')).toBeVisible();
    expect((await saved('e2e-league-2')).fields).toMatchObject({ kickoff: '15:00', venue: 'Our own field' });

    // An own record stays as it is.
    const questions = section(page, 'questions');
    await expect(questions).toContainText('You made these records yourself.');
    await shot('question');
    await questions.getByRole('button', { name: 'Keep mine: Alfa against Zeta' }).click();
    await expect(page.getByText('Kept as yours (1)')).toBeVisible();
    expect(await saved('e2e-own')).toMatchObject({ title: 'Alfa against Zeta', fields: { kickoff: '14:00' } });

    // A draft that is not wanted goes, after a question.
    await section(page, 'drafts').getByLabel('Alfa – Delta', { exact: true }).check();
    await section(page, 'drafts').getByRole('button', { name: 'Remove (1)' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Remove' }).click();
    await expect(page.getByText('Turned down (2)')).toBeVisible();
    expect(await e2eStore.get(`${CORE_MAIN}/pages/e2e-league-3`)).toBeNull();
    await page.getByText('Turned down (2)').click();
    await fits(page); await shot('done');
    for (const button of await page.locator('.source .btn:visible').all()) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(43);
    // Settings are for administrators.
    await page.goto(`${site}/settings/extensions/${SOURCE}`);
    await expect(page).not.toHaveURL(/settings\/extensions/);
  });

  test(`an administrator sets up the apps without JSON at ${width}px`, async ({ page }, info) => {
    await arrange();
    await e2eStore.set(`${CORE_SITE}/live_files/apps`, { requested: 'x', requested_at: at, types: ['e2e_fixture'], unavailable: null, base_url: 'https://media.example.com/live', apps: [{ installation_id: FILES, extension_id: FILES_APP, app_name: 'Example calendar', app_version: '1.0.0', types: ['e2e_fixture'], read_at: '2026-12-02T10:00:00.000Z', input_digest: 'x', storage: 'x', problem: null, problem_at: null, attempts: 0, next_attempt_at: null,
      warnings: [{ code: 'no_time', message: '“Alfa – Gamma” has no end time. It lasts two hours in the calendar.' }], files: [{ name: 'calendar-main.ics', title: 'All fixtures', summary: '12 events. Next: Alfa – Beta, 1 May 2027 at 15:00.', bytes: 4000, sha256: 'x', written_at: at, records: { 'e2e-league-1': { version: 'x', content: 'x', since: at } } }] }] });
    await authenticatePersona(page, 'owner'); await page.setViewportSize({ width, height: 900 });
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}-${width}.png`), fullPage: true });

    await gotoReady(page, `${site}/settings/extensions`);
    await page.getByRole('link', { name: 'Open Example fixtures' }).click();
    await expect(page.getByRole('heading', { name: 'Example fixtures', level: 1 })).toBeVisible(); await waitForHydration(page);
    const key = page.getByLabel(/League key/);
    await expect(key).toHaveAttribute('type', 'password');
    await key.fill('first-key-1234567890'); await page.getByLabel(/Season/).fill('2027'); await page.getByLabel(/Names in/).selectOption({ label: 'English' });
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    const first = await e2eStore.read(`${CORE_SITE}/extension_installations/${SOURCE}`);
    expect(first).toMatchObject({ private_config: { season: '2027', language: 'en' } }); expect(JSON.stringify(first)).not.toContain('first-key');
    await reloadReady(page);
    await expect(key).toHaveValue(''); await expect(key).toHaveAttribute('placeholder', 'Stored'); expect(await page.content()).not.toContain('first-key');
    await fits(page); await shot('app-settings');
    // Something else changes: the stored key stays. Then it is replaced.
    await page.getByLabel(/Season/).fill('2028'); await page.getByRole('button', { name: 'Save settings' }).click(); await expect(page.getByText('Saved.', { exact: true })).toBeVisible();
    expect((await e2eStore.read(`${CORE_SITE}/extension_installations/${SOURCE}`)).secret_config_enc).toEqual(first.secret_config_enc);
    await key.fill('second-key-1234567890'); await page.getByRole('button', { name: 'Save settings' }).click(); await expect(key).toHaveValue('');
    const second = await e2eStore.read(`${CORE_SITE}/extension_installations/${SOURCE}`);
    expect(second.secret_config_enc.league_key).toBeTruthy();
    expect((await e2eStore.read(`${CORE_SITE}/extension_installations/${SOURCE}`)).secret_config_enc.league_key).not.toBe(first.secret_config_enc.league_key);

    // The app's own record: content types and fields by the site's names.
    await page.getByRole('link', { name: 'What to fetch' }).click();
    await expect(page.getByRole('heading', { name: 'What to fetch', level: 2 })).toBeVisible(); await waitForHydration(page);
    await page.locator('[data-record-id="main"]').getByRole('button', { name: 'Edit' }).click();
    await expect(page.getByLabel(/Content type for fixtures/)).toHaveValue('e2e_fixture');
    await page.getByLabel(/Date field/).selectOption({ label: 'Date (starts)' });
    await fits(page); await shot('record-form');
    await page.getByRole('button', { name: 'Save changes' }).click();
    await expect.poll(async () => (await e2eStore.read(`${CORE_SITE}/records/${SOURCE_APP}/import/main`)).date_field).toBe('starts');

    await gotoReady(page, `${site}/settings/extensions/${FILES}`);
    const files = page.locator('[data-app-files]');
    await expect(files.getByRole('link', { name: 'https://media.example.com/live/calendar-main.ics' })).toBeVisible();
    await expect(files).toContainText('12 events.'); await expect(files).toContainText('It lasts two hours in the calendar.');
    await fits(page); await shot('app-files');
    await gotoReady(page, `${site}/notebook?namespace=${FILES_APP}&kind=calendar`);
    await expect(page.locator('[data-app-files]')).toContainText('All fixtures');
    await fits(page); await shot('notebook');
  });
}
