// The readiness report takes what the last publication measured from its job:
// reading the report asks no website, embed or provider about delivery.

import { beforeEach, expect, it, vi } from 'vitest';
import { defaultSiteSettings, MAIN_VERSION_ID, paths, type Site } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { readSiteReadiness } from '../../lib/site-readiness';

const ORG = 'org', SITE = 'site';
let store: ReturnType<typeof import('../../lib/datastore')['getStore']>;
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  store = (await import('../../lib/datastore')).getStore();
  await store.setDoc(paths.site(ORG, SITE), { name: 'Site', created_at: '2026-12-01T00:00:00Z' });
  await store.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-12-01T00:00:00Z' });
  await store.setDoc(paths.settings(ORG, SITE, MAIN_VERSION_ID), { ...defaultSiteSettings });
});
const read = () => readSiteReadiness({ store, orgId: ORG, siteId: SITE, versionId: MAIN_VERSION_ID, site: { id: SITE, name: 'Site' } as Site & { id: string }, readZone: async () => ({ status: 'no_host' }) });

it('reads compression, page weight and embeds from the last publication, without a request', async () => {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('a readiness read must not use the network'));
  expect((await read()).delivery).toMatchObject({ status: 'not_measured', address: null });
  await store.setDoc(`${paths.site(ORG, SITE)}/publishing_targets/main`, { last_publication: { snapshot_job_id: 'job' } });
  await store.setDoc(paths.deploy(ORG, SITE, 'job'), {
    status: 'succeeded', started_at: '2026-12-22T10:00:00Z',
    transport_compression: { state: 'enabled', code: 'pages_dev', message: 'Compressed.', hosts: ['site.pages.dev'], checked_at: '2026-12-22T10:00:00Z',
      observed: { checked_at: '2026-12-22T10:01:00Z', url: 'https://site.pages.dev/', content_encoding: null, no_transform: false, answered: true, body_bytes: 50_000, gzip_bytes: 9_000 } },
    embed_checks: { checked_at: '2026-12-22T10:01:00Z', host: 'site.pages.dev', omitted: 0, embeds: [{ url: 'https://widget.example/', pages: ['/'], verdict: 'x_frame_options', message: 'widget.example refuses.' }] },
  });
  const report = await read();
  expect(report.delivery).toMatchObject({ status: 'failed', address: 'https://site.pages.dev', measured_at: '2026-12-22T10:01:00Z' });
  expect(report.delivery.checks).toEqual([{ item: 'compressed_pages', status: 'passed' }, { item: 'page_weight', status: 'passed' }, { item: 'embeds', status: 'failed' }]);
  expect(report.items.find(item => item.id === 'embeds')).toMatchObject({ status: 'warning', details: ['/: widget.example refuses.'] });
  expect(fetchSpy).not.toHaveBeenCalled();
});
