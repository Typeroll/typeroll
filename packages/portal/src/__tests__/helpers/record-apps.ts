// A site with two invented apps: one that writes a calendar file from its
// saved records (`live_files`) and one that reads a league's fixtures
// (`content_sync`). Storage and the apps' network are faked; signing, the
// store, permissions and page writes are the real ones.

import { createHash } from 'node:crypto';
import { vi } from 'vitest';
import { MAIN_VERSION_ID, paths, validateExtensionManifest, type ExtensionInstallation, type ExtensionManifest, type Page } from '@typeroll/shared';
import { DeleteObjectCommand, PutObjectCommand, S3Client } from '../../lib/net/s3';
import { makeTmpFixtures, resetDatastore } from './tmp-fixtures';

export const ORG = 'ownerorg', SITE = 'mysite', DEVELOPER = 'developerorg', SECRET = 'league-key-0123456789';
export const FILES = 'inst_calendar', SOURCE = 'inst_fixtures', FILES_APP = 'org.example.calendar', SOURCE_APP = 'org.example.fixtures';
export const base = 'https://media.example.com/live';
export const store = async () => (await import('../../lib/datastore')).getStore();

const shared = { schema_version: 3, version: '1.0.0', runtime_compatibility: '>=0.50.0 <1.0.0', distribution: 'private', developer: { name: 'Example', support_url: 'https://example.com', privacy_url: 'https://example.com' } };
export const filesManifest = {
  ...shared, id: FILES_APP, name: 'Example calendar', permissions: [{ scope: 'content:read', reason: 'Read what visitors see.' }],
  record_types: [{ type: 'calendar', label: 'Calendar', description: 'A calendar.', shape: 'entry', title_field: 'name', permissions: { read: 'read', write: 'admin' },
    schema: { type: 'object', properties: { name: { type: 'string', title: 'Name' }, content_type: { type: 'string', format: 'content_type', title: 'Content type' }, start_field: { type: 'string', format: 'content_field', title: 'Start field' } } } }],
  live_files: { input_format: 'saved_records_v1', path: '/live', extensions: ['ics'], record_types: ['calendar'], content_types_from: [{ record_type: 'calendar', field: 'content_type' }] },
  config_schema: { type: 'object', properties: { heading: { type: 'string', public: true }, internal: { type: 'string' } } },
  api: { base_url: 'https://calendar.example.com/v1', authentication: 'signed_installation', routes: [] },
} as unknown as ExtensionManifest;
export const sourceManifest = {
  ...shared, id: SOURCE_APP, name: 'Example fixtures', permissions: [{ scope: 'content:read', reason: 'Compare.' }, { scope: 'content:write', reason: 'Save what the editor accepts.' }],
  config_schema: { type: 'object', properties: { league_key: { type: 'string', format: 'secret', title: 'League key' }, other_key: { type: 'string', format: 'secret', title: 'Another key' } } },
  record_types: [{ type: 'import', label: 'Fixtures', description: 'What to fetch.', shape: 'entry', permissions: { read: 'write', write: 'admin' },
    schema: { type: 'object', properties: { fixture_type: { type: 'string', format: 'content_type' }, team_type: { type: 'string', format: 'content_type' } } } }],
  content_sync: { input_format: 'content_sync_v1', path: '/sync', action_label: 'Fetch fixtures', source_name: 'the league', record_types: ['import'], secrets: ['league_key'],
    content_types_from: [{ record_type: 'import', field: 'fixture_type' }, { record_type: 'import', field: 'team_type' }] },
  api: { base_url: 'https://fixtures.example.com/v1', authentication: 'signed_installation', routes: [] },
} as unknown as ExtensionManifest;

export const fixtureType = { name: 'fixture', label_singular: 'Fixture', label_plural: 'Fixtures', route_template: '/fixtures/{slug}', created_at: '2026-01-01T00:00:00Z', fields: [
  { name: 'starts', type: 'date', label: 'Date' }, { name: 'kickoff', type: 'text', label: 'Kick-off' }, { name: 'home', type: 'page_ref', label: 'Home', ref_content_type: 'team' }, { name: 'away', type: 'page_ref', label: 'Away', ref_content_type: 'team' },
  { name: 'home_goals', type: 'number', label: 'Home goals' }, { name: 'away_goals', type: 'number', label: 'Away goals' }, { name: 'tickets', type: 'text', label: 'Tickets' }, { name: 'internal', type: 'text', label: 'Internal', rendered: false }] };
export const teamType = { name: 'team', label_singular: 'Team', label_plural: 'Teams', route_template: '', created_at: '2026-01-01T00:00:00Z', fields: [{ name: 'city', type: 'text', label: 'City' }] };

/** What each app was sent, with the claims of its assertion. */
export interface Call { url: string; body: any; claims: any; text: string }
export const calls: Call[] = [];
/** The apps' answers; a test replaces them. */
export const answers: { live: (body: any) => unknown; sync: (body: any) => unknown; status: number } = { live: calendarAnswer, sync: () => ({ report: { status: 'ok', text: '' }, items: [] }), status: 200 };
export const objects = new Map<string, { body: string; type?: string; disposition?: string; cache?: string }>();
export const storage = { down: false, puts: [] as string[], deletes: [] as string[] };
export const key = (name: string) => `media/abc123defg/live/${name}`;

/** One file per calendar with an event per record, written the way a real calendar app would. */
export function calendarAnswer(body: any): unknown {
  return { input_digest: digestOf(body), warnings: [], files: body.records.calendar.map((setting: any) => {
    const pages = body.content.pages.filter((page: any) => page.content_type === setting.data.content_type);
    return { name: `calendar-${setting.id}.ics`, title: setting.data.name, summary: `${pages.length} events`, record_ids: pages.map((page: any) => page.id),
      body: ['BEGIN:VCALENDAR', ...pages.map((page: any) => `SUMMARY:${page.title} ${page.fields.starts ?? ''} ${page.page_url ?? ''}`), 'END:VCALENDAR', ''].join('\r\n') };
  }) };
}
const canonical = (value: any): string => value === null || typeof value !== 'object' ? JSON.stringify(value) ?? 'null' : Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
  : `{${Object.entries(value).filter(([, entry]) => entry !== undefined).sort(([a], [b]) => a < b ? -1 : 1).map(([name, entry]) => `${JSON.stringify(name)}:${canonical(entry)}`).join(',')}}`;
const digest = (value: unknown) => createHash('sha256').update(canonical(value)).digest('hex').slice(0, 32);
export const digestOf = (body: any) => digest({ format: body.input_format, org: body.org_id, site: body.site_id, provider: body.provider_version, config: digest(body.config), content: digest(body.content), records: digest(body.records), context: digest(body.site) });

export async function install(id: string, manifest: ExtensionManifest, extra: Partial<ExtensionInstallation> = {}) {
  const checked = validateExtensionManifest(manifest);
  if (!checked.valid) throw new Error(checked.errors.join('\n'));
  const s = await store();
  await s.setDoc(paths.extension(DEVELOPER, manifest.id), { developer_org_id: DEVELOPER, name: manifest.name, distribution: 'private', status: 'active', allowed_site_ids: [`${ORG}/${SITE}`], trusted_origins: [], client_id: 'x', created_at: '', updated_at: '' });
  await s.setDoc(paths.extensionVersion(DEVELOPER, manifest.id, manifest.version), { extension_id: manifest.id, version: manifest.version, schema_version: 3, manifest, status: 'published', compatibility: manifest.runtime_compatibility, manifest_sha256: '', created_at: '', created_by: '' });
  await s.setDoc(paths.extensionInstallation(ORG, SITE, id), { extension_id: manifest.id, developer_org_id: DEVELOPER, version: manifest.version, owner_org_id: ORG, site_id: SITE, status: 'enabled', granted_scopes: manifest.permissions.map(entry => entry.scope), public_config: {}, installed_by: 'u1', installed_at: '', updated_at: '', ...extra });
}

export async function setSettings(namespace: string, type: string, id: string, data: Record<string, unknown>) {
  const { siteRecordType } = await import('../../lib/site-records/registry');
  const { addSiteRecord } = await import('../../lib/site-records/store');
  const scope = { orgId: ORG, siteId: SITE };
  return addSiteRecord(scope, (await siteRecordType(scope, namespace, type))!, { permission: 'admin', actor: 'admin@example.com' }, { id, data });
}

export const fixture = (id: string, title: string, fields: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ id, title, slug: id, status: 'published', content_type: 'fixture', content_mode: 'blocks', blocks: [], fields: { starts: '2099-05-01', kickoff: '15:00', ...fields }, date_updated: '2026-12-01T10:00:00.000Z', own_page: false, ...extra }) as unknown as Page;

export async function setupSite(options: { mediaHost?: boolean; pages?: Page[] } = {}) {
  makeTmpFixtures();
  await resetDatastore();
  calls.length = 0; objects.clear(); storage.down = false; storage.puts = []; storage.deletes = [];
  answers.live = calendarAnswer; answers.sync = () => ({ report: { status: 'ok', text: '' }, items: [] }); answers.status = 200;
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.example.com');
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'My Site', created_at: '2026-01-01T00:00:00Z', media_id: 'abc123defg', domain: 'www.example.com' });
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z' });
  await s.setDoc(paths.settings(ORG, SITE), { site_name: 'My Site', language: 'sv', time_zone: 'Europe/Stockholm', render_version: 40 });
  for (const type of [fixtureType, teamType]) await s.setDoc(paths.contentType(ORG, SITE, type.name), type);
  for (const { id, ...page } of options.pages ?? []) await s.setDoc(paths.page(ORG, SITE, id), page);
  const { connectionPath, sealCredentials, getConnection } = await import('../../lib/publishing/connections');
  await getConnection(ORG, 'cloudflare');
  await s.updateDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected', media_ready: true, auth_method: 'api_token', cloudflare: { account_id: 'a'.repeat(32), account_name: 'Example', bucket: 'originals', public_bucket: 'public', endpoint: 'https://example.test' },
    encrypted_credentials: sealCredentials(ORG, 'cloudflare', { api_token: 'synthetic-cf', access_key_id: 'synthetic-key', secret_access_key: 'synthetic-secret' }) });
  const { getSiteDomains, siteDomainConfigPath, getOrganizationDomains } = await import('../../lib/publishing/domain-config');
  await getSiteDomains(ORG, SITE); await getOrganizationDomains(ORG);
  if (options.mediaHost !== false) await s.updateDoc(siteDomainConfigPath(ORG, SITE), { active: { website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '' } });
  vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (command: unknown) => {
    if (storage.down) throw new Error('storage is down');
    if (command instanceof PutObjectCommand) { const { Key, Body, ContentType, ContentDisposition, CacheControl } = command.input; storage.puts.push(Key); objects.set(Key, { body: String(Body), type: ContentType, disposition: ContentDisposition, cache: CacheControl }); return {}; }
    if (command instanceof DeleteObjectCommand) { storage.deletes.push(command.input.Key); objects.delete(command.input.Key); return {}; }
    throw new Error('unexpected storage call');
  }) as never);
}

/** Stands in for the network below the app calls: the address, the token and the exact bytes are the real ones. */
export async function appTransport(url: URL, input: { body?: unknown; bodyJson?: string }, token: string) {
  const { adminRequestBody } = await import('../../lib/extensions/admin-request');
  const text = adminRequestBody(input as never)!, claims = JSON.parse(Buffer.from(token.split('.')[1]!, 'base64url').toString());
  const body = JSON.parse(text);
  calls.push({ url: url.href, body, claims, text });
  const answer = url.pathname.endsWith('/live') ? answers.live(body) : answers.sync(body);
  return { status: answers.status, data: answer };
}

/** Runs what a save left in the work index, as the store's alarm would. */
export async function runWork(at = Date.now() + 3_000): Promise<void> {
  const { workPath } = await import('../../lib/scheduling');
  const { executeScheduledWork } = await import('../../lib/scheduling/worker');
  const s = await store(), path = workPath(paths.site(ORG, SITE), 'app_live_files'), work = await s.getDoc<{ due_at: number; generation: string }>(path);
  if (work && work.due_at <= at) await executeScheduledWork(path.split('/')[1]!, work.generation, new Date(at));
}
export const nextRun = async () => { const { workPath } = await import('../../lib/scheduling'); return (await (await store()).getDoc<{ due_at: number }>(workPath(paths.site(ORG, SITE), 'app_live_files')))?.due_at ?? null; };

export async function save(id: string, update: Partial<Page>) {
  const { vstore } = await import('../../lib/version-store');
  await vstore.writePage(ORG, SITE, MAIN_VERSION_ID, id, { ...update, date_updated: new Date().toISOString() }, { actor: 'portal', actorId: 'editor@example.com' });
}
