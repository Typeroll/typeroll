// A published site with a media host and one list that updates at once, on
// fixture storage with faked object storage. Nothing reaches the network.

import { vi } from 'vitest';
import { CORE_BLOCK_TYPES, MAIN_VERSION_ID, paths, type LiveListFile, type Page, type Site } from '@typeroll/shared';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '../../lib/net/s3';
import { projectStaticPublication } from '../../../../../scripts/lib/static-publication.mjs';
import { makeTmpFixtures, resetDatastore } from './tmp-fixtures';

export const ORG = 'club', SITE = 'site', MAIN = { orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID };
export const matchType = { id: 'matches', name: 'matches', label_singular: 'Match', label_plural: 'Matches', route_template: '', created_at: '2026-01-01T00:00:00Z',
  fields: [{ name: 'starts', type: 'datetime', label: 'Starts' }, { name: 'team', type: 'text', label: 'Team' }] };
const card = [{ id: 'h', type: 'core/heading', data: { text: '{{item.title}}', level: 'h3' } }];
export const list = (data: Record<string, unknown> = {}, id = 'list') => ({ id, type: 'core/repeater', data: { source_type: 'pages', content_type: 'matches', live_updates: true, ...data }, children: card });
export const ordinary = (id: string, title: string, blocks: unknown[] = [], extra: Record<string, unknown> = {}) => ({ id, title, slug: id, status: 'published', content_type: 'page', content_mode: 'blocks', blocks, date_updated: '2026-12-01T00:00:00.000Z', ...extra });
export const match = (id: string, title: string, extra: Record<string, unknown> = {}) => ({ id, title, slug: id, status: 'published', content_type: 'matches', content_mode: 'blocks', blocks: [], date_updated: '2026-12-01T00:00:00.000Z', fields: { starts: '2099-05-01T18:00', team: 'first' }, ...extra });

export const storage = { objects: new Map<string, string>(), down: false };
export const store = async () => (await import('../../lib/datastore')).getStore();
export const files = () => [...storage.objects.entries()].filter(([name]) => name.includes('_list-')).map(([, body]) => JSON.parse(body) as LiveListFile);
export const liveText = () => files().flatMap(file => file.items).join('\n');

export async function setup(options: { mediaHost?: boolean; pages?: unknown[] } = {}) {
  makeTmpFixtures();
  await resetDatastore();
  storage.objects.clear(); storage.down = false;
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.spyOn(S3Client.prototype, 'send').mockImplementation((async (command: unknown) => {
    if (storage.down) throw new Error('storage down');
    if (command instanceof PutObjectCommand) { storage.objects.set(command.input.Key!, String(command.input.Body)); return {}; }
    if (command instanceof DeleteObjectCommand) { storage.objects.delete(command.input.Key!); return {}; }
    if (command instanceof GetObjectCommand) throw new Error('NoSuchKey');
    throw new Error('unexpected storage call');
  }) as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ success: true, result: { rules: [] } }), { status: 200 })));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const s = await store();
  await s.setDoc(paths.site(ORG, SITE), { name: 'Club', created_at: '2026-01-01T00:00:00Z', media_id: 'abc123defg', domain: 'www.example.com' } satisfies Partial<Site>);
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01T00:00:00Z' });
  await s.setDoc(paths.settings(ORG, SITE), { site_name: 'Club', language: 'en', render_version: 40 });
  const { id: _type, ...type } = matchType;
  await s.setDoc(`${paths.contentTypes(ORG, SITE)}/matches`, type);
  for (const { id, ...page } of (options.pages ?? [ordinary('fixtures', 'Fixtures', [list()]), ordinary('archive', 'Archive', [list({ live_updates: false })]), match('home-game', 'Home game')]) as Page[]) await s.setDoc(paths.page(ORG, SITE, id), page);
  const { connectionPath, sealCredentials, getConnection } = await import('../../lib/publishing/connections');
  await getConnection(ORG, 'cloudflare');
  await s.updateDoc(connectionPath(ORG, 'cloudflare'), { status: 'connected', media_ready: true, auth_method: 'api_token',
    cloudflare: { account_id: 'a'.repeat(32), account_name: 'Club', bucket: 'originals', public_bucket: 'public', endpoint: 'https://example.test' },
    encrypted_credentials: sealCredentials(ORG, 'cloudflare', { api_token: 'synthetic-cf', access_key_id: 'synthetic-key', secret_access_key: 'synthetic-secret' }) });
  const { getSiteDomains, siteDomainConfigPath, getOrganizationDomains } = await import('../../lib/publishing/domain-config');
  await getSiteDomains(ORG, SITE); await getOrganizationDomains(ORG);
  if (options.mediaHost !== false) await s.updateDoc(siteDomainConfigPath(ORG, SITE), { active: { website_host: 'www.example.com', media_host: 'media.example.com', media_path_prefix: '' } });
}

/** Freezes what is saved now as the last finished publication of main, as the runner does. */
export async function publish(id = 'pub1') {
  const s = await store(), at = new Date().toISOString();
  const { saveSnapshot } = await import('../../lib/publishing/publication-snapshot');
  const pages = await s.listDocs<any>(paths.pages(ORG, SITE));
  const frozen = projectStaticPublication({ site: { id: SITE, name: 'Club', domain: 'www.example.com' }, settings: await s.getDoc<any>(paths.settings(ORG, SITE)), pages, partials: await s.listDocs(paths.partials(ORG, SITE)), menus: [], media: [], blockTypes: [], pageTemplates: [], redirects: [],
    contentTypes: [matchType], forms: [], extensions: [], liveBaseUrl: 'https://media.example.com/live' } as never, { siteUrl: 'https://www.example.com', coreCommit: 'f'.repeat(40), publishedAt: at, noindex: false, coreBlockTypes: CORE_BLOCK_TYPES } as never) as any;
  frozen.source_impact_snapshot = { entries: frozen.pages.map((page: Page) => ({ kind: 'page', id: page.id })) };
  const reference = await saveSnapshot({ orgId: ORG, siteId: SITE, jobId: id }, frozen, { fields: ['source_impact_snapshot'] });
  await s.setDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { ...reference, snapshot_job_id: id, publication_id: id } });
  await s.updateDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { last_deployed_at: at, last_deployed_content_at: at });
  await (await import('../../lib/live-lists')).refreshLiveListsAfterPublication(ORG, SITE, MAIN_VERSION_ID);
  await new Promise(resolve => setTimeout(resolve, 3)); // The next save is later than this publication.
}
