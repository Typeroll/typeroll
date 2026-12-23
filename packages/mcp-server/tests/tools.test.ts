// Tool handler tests. Each handler maps to one REST call; we assert the
// shape of the request (method, URL, body) and that the handler bubbles
// the response through ok().

import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { TyperollClient } from '../src/client.js';
import { pageTools } from '../src/tools/pages.js';
import { partialTools } from '../src/tools/partials.js';
import { bulkTools } from '../src/tools/bulk.js';
import { previewTools } from '../src/tools/preview.js';
import { siteTools } from '../src/tools/sites.js';
import { blockTypeTools } from '../src/tools/block-types.js';
import { settingsTools } from '../src/tools/settings.js';
import { contentTypeTools } from '../src/tools/content-types.js';
import { mediaTools } from '../src/tools/media.js';
import { migrationTools } from '../src/tools/migration.js';
import { domainTools } from '../src/tools/domain.js';
import { deployTools } from '../src/tools/deploy.js';
import { effectFor } from '../src/server.js';

interface Recorded {
  method: string;
  url: string;
  body: string | null;
}

function setup(responder: (req: Recorded) => Response | Promise<Response>): {
  client: TyperollClient;
  siteId: string;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const body = typeof init?.body === 'string' ? init.body : null;
    const method = init?.method ?? 'GET';
    const call: Recorded = { method, url, body };
    calls.push(call);
    return responder(call);
  };
  const client = new TyperollClient({
    baseUrl: 'https://example.test',
    apiKey: 'typeroll_live_aaaa_bbbb',
    fetchImpl,
  });
  return { client, siteId: 'mysite', calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function find<T>(tools: T[], name: string): T {
  const t = (tools as Array<{ name: string }>).find((x) => x.name === name) as T | undefined;
  if (!t) throw new Error(`Tool ${name} not found`);
  return t;
}

it('reads customer provider build status only when explicitly requested', async () => {
  const { client, siteId, calls } = setup(req => jsonResponse(req.url.includes('publishing/build') ? { deployment: { id: 'exact' } } : { job: { status: 'failed' } }));
  const tool = find(deployTools, 'get_deploy_status');
  await tool.handler({ job_id: 'job', include_provider: true } as never, { client, siteId });
  expect(calls.map(call => call.url)).toEqual([
    'https://example.test/api/v1/sites/mysite/deploys/job',
    'https://example.test/api/v1/sites/mysite/publishing/build?job_id=job',
  ]);
});

it('list_deploys passes on the upload-recovery part count of a failed publication unchanged', async () => {
  const upload_recovery = { kept: true, parts: 3, files: 2400, uploaded_parts: 1, uploading_again: false, upload_retries: 0, message: 'The built site is kept until its upload succeeds.' };
  const jobs = [{ id: 'job-2', status: 'succeeded' }, { id: 'job-1', status: 'failed', failure: { code: 'artifact_artifact_upload_failed', retry: { action: 'retry_publication_upload' } }, upload_recovery }];
  const { client, siteId, calls } = setup(() => jsonResponse({ jobs }));
  const tool = find(deployTools, 'list_deploys');
  expect(tool.description).toContain('upload_recovery { kept, parts, files, uploaded_parts, uploading_again, upload_retries, message }');
  const result = await tool.handler({} as never, { client, siteId });
  expect(result.isError).toBeFalsy();
  expect(calls).toEqual([{ method: 'GET', url: 'https://example.test/api/v1/sites/mysite/deploys', body: null }]);
  expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual({ jobs });
});

it('list_published_files reads the recorded file list page by page with its filters, and is a read tool', async () => {
  const page = { job_id: 'job', total: 3, files: [{ path: '/about/', kind: 'page', size: 210, sha256: 'a'.repeat(64), change: 'changed' }], next_cursor: 'L2Fib3V0Lw', compared: true };
  const { client, siteId, calls } = setup(() => jsonResponse(page));
  const tool = find(deployTools, 'list_published_files');
  const result = await tool.handler({ job_id: 'job 1', cursor: 'L2Fib3V0Lw', limit: 100, changed_only: true, kind: 'page', prefix: '/blog/' } as never, { client, siteId });
  expect(result.isError).toBeFalsy();
  expect(calls).toEqual([{ method: 'GET', url: 'https://example.test/api/v1/sites/mysite/deploys/job%201/files?cursor=L2Fib3V0Lw&limit=100&changed_only=true&kind=page&prefix=%2Fblog%2F', body: null }]);
  expect(JSON.parse((result.content[0] as { text: string }).text)).toEqual(page);
  await tool.handler({ job_id: 'job' } as never, { client, siteId });
  expect(calls[1]!.url).toBe('https://example.test/api/v1/sites/mysite/deploys/job/files');
  expect(effectFor('list_published_files')).toBe('read');
  expect(find(deployTools, 'get_deploy_status').description).toContain('publication_receipt');
});

it('requests numeric build diagnostics through the scoped deploy endpoint', async () => {
  const { client, siteId, calls } = setup(() => jsonResponse({ job: { status: 'succeeded', build_report: { format: 1, source: 'provider_log', phases: {} } } }));
  const result = await find(deployTools, 'get_deploy_status').handler({ job_id: 'job', diagnostics: true } as never, { client, siteId });
  expect(result.isError).toBeFalsy();
  expect(calls).toEqual([{ method: 'GET', url: 'https://example.test/api/v1/sites/mysite/deploys/job?diagnostics=1', body: null }]);
});

it('reads provisional publication impact on the requested version without deploying', async () => {
  const { client, siteId, calls } = setup(() => jsonResponse({ execution: 'automatic', reuse_verified: false, provisional: true }));
  const result = await find(deployTools, 'get_publication_impact').handler({ version: 'redesign' } as never, { client, siteId });
  expect(result.isError).toBeFalsy();
  expect(calls).toEqual([{ method: 'GET', url: 'https://example.test/api/v1/sites/mysite/publishing/impact?version=redesign', body: null }]);
});

describe('pages tools', () => {
  it('list_pages forwards filters as query params', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ pages: [] }));
    const tool = find(pageTools, 'list_pages') as typeof pageTools[number];
    const result = await tool.handler({ status: 'draft', limit: 10, content_type: 'articles', sort_by: 'rank', sort_order: 'desc', version: 'design' } as never, { client, siteId });
    expect(result.isError).toBeFalsy();
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/pages?status=draft&content_type=articles&sort_by=rank&sort_order=desc&limit=10&version=design');
  });

  it('read_page URL-encodes the page id', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ page: { id: 'a b' } }));
    const tool = find(pageTools, 'read_page');
    await tool.handler({ page_id: 'a b' } as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/pages/a%20b');
  });

  it('batch_read_pages POSTs page_ids', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ pages: [] }));
    const tool = find(pageTools, 'batch_read_pages');
    await tool.handler({ page_ids: ['a', 'b'] } as never, { client, siteId });
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/pages/batch-read');
    expect(calls[0].body).toBe(JSON.stringify({ page_ids: ['a', 'b'] }));
  });

  it('update_page PATCHes only the patch field, not the version', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ page: {} }));
    const tool = find(pageTools, 'update_page');
    await tool.handler(
      { page_id: 'home', patch: { title: 'New' }, version: 'feature' } as never,
      { client, siteId },
    );
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/pages/home?version=feature');
    expect(calls[0].body).toBe(JSON.stringify({ title: 'New' }));
  });

  it('returns isError on 4xx with the API error body surfaced', async () => {
    const { client, siteId } = setup(() => jsonResponse({ error: 'Not found' }, 404));
    const tool = find(pageTools, 'read_page');
    const result = await tool.handler({ page_id: 'nope' } as never, { client, siteId });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Not found');
    expect(result.content[0].text).toContain('"status": 404');
  });
});

describe('content type and media tool contracts', () => {
  it('addresses the native content type endpoint by name', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ content_type: {} }));
    const tool = find(contentTypeTools, 'read_content_type');
    await tool.handler({ name: 'news', version: 'design' } as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/content-types/news?version=design');
  });

  it('exposes a bounded batch URL upload tool', () => {
    const tool = find(mediaTools, 'upload_media_batch_from_urls');
    expect(tool.description).toContain('1–50');
    expect(tool.inputSchema).toHaveProperty('items');
  });
});

describe('migration tool contracts', () => {
  it('POSTs proposed compositions to the readiness preflight', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ ready: true }));
    const tool = find(migrationTools, 'get_migration_readiness');
    const compositions = [{
      name: 'Article',
      fields: [{ name: 'body', type: 'richtext' }],
      blocks: [{ id: 'body', type: 'template_content_slot', data: {} }],
    }];
    await tool.handler({ source_url: 'https://old.example.com', compositions } as never, { client, siteId });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://example.test/api/v1/sites/mysite/migration-preflight',
      body: JSON.stringify({ source_url: 'https://old.example.com', compositions }),
    });
  });

  it('bulk-updates URL decisions in one PATCH', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ updated: 2 }));
    const tool = find(migrationTools, 'update_migration_urls');
    await tool.handler({ ids: ['a', 'b'], patch: { excluded: true } } as never, { client, siteId });
    expect(calls[0]).toMatchObject({
      method: 'PATCH',
      url: 'https://example.test/api/v1/sites/mysite/migration-urls',
      body: JSON.stringify({ ids: ['a', 'b'], patch: { excluded: true } }),
    });
  });

  it('imports an explicit sitemap URL through the dedicated route', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ discovered: 3 }));
    const tool = find(migrationTools, 'import_sitemap');
    await tool.handler({ url: 'https://old.example.com/custom.xml' } as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/migration-urls/import-sitemap');
  });

  it('defaults the WordPress plain-text repair to dry-run', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ dry_run: true, diffs: [] }));
    const tool = find(migrationTools, 'repair_migration_plain_text');
    await tool.handler({ scope: 'pages', fields: ['title'] } as never, { client, siteId });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://example.test/api/v1/sites/mysite/migration-urls/repair-plain-text',
      body: JSON.stringify({ scope: 'pages', fields: ['title'], dry_run: true }),
    });
    expect(tool.description).toContain('ALWAYS run the dry-run first');
  });

  it.each([undefined, false])('keeps a selected repair version in the query with dry_run=%s', async (dryRun) => {
    const { client, siteId, calls } = setup(() => jsonResponse({ diffs: [] }));
    const tool = find(migrationTools, 'repair_migration_plain_text');
    const args = z.object(tool.inputSchema).parse({
      version: 'migration-review', scope: 'pages', fields: ['title'], dry_run: dryRun,
    });
    await tool.handler(args as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/migration-urls/repair-plain-text?version=migration-review');
    expect(JSON.parse(calls[0].body!)).toEqual({ scope: 'pages', fields: ['title'], dry_run: dryRun ?? true });
  });

  it('records SEO evidence and reads the fail-closed launch report', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ launch_ready: false }));
    const record = find(migrationTools, 'record_migration_seo_acceptance');
    await record.handler({
      status: 'accepted',
      checked_at: '2026-09-06T10:30:00.000Z',
      dataset: 'Sitemap crawl',
      source_origin: 'https://old.example.com',
      target_origin: 'https://new.example.com',
      checked_pages: 10,
      differences: { total: 2, intentional: 2, unresolved: 0 },
    } as never, { client, siteId });
    const report = find(migrationTools, 'get_migration_launch_report');
    await report.handler({} as never, { client, siteId });
    expect(calls[0]).toMatchObject({
      method: 'PUT',
      url: 'https://example.test/api/v1/sites/mysite/migration-report/seo-acceptance',
    });
    expect(calls[1]).toMatchObject({
      method: 'GET',
      url: 'https://example.test/api/v1/sites/mysite/migration-report',
    });
  });
});

describe('partials tools', () => {
  it('find_pages_using_block GETs the usage path', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ pages: [] }));
    const tool = find(partialTools, 'find_pages_using_block');
    await tool.handler({ partial_id: 'cta' } as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/partials/cta/usage');
  });

  it('create_free_block POSTs the new block', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ partial: {} }));
    const tool = find(partialTools, 'create_free_block');
    await tool.handler(
      { id: 'newsletter-cta', html_content: '<p>x</p>' } as never,
      { client, siteId },
    );
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/partials');
    expect(calls[0].body).toContain('newsletter-cta');
  });

  it('set_partial_mode POSTs the revision-safe mode endpoint', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ content_mode: 'blocks' }));
    const tool = find(partialTools, 'set_partial_mode');
    await tool.handler({ partial_id: 'header', to: 'blocks' } as never, { client, siteId });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://example.test/api/v1/sites/mysite/partials/header/mode',
      body: JSON.stringify({ to: 'blocks' }),
    });
  });
});

describe('sites tools', () => {
  it('create_site POSTs name + domain to the root /v1/sites endpoint', async () => {
    const { client, siteId, calls } = setup(() =>
      jsonResponse({ site: { id: 'acme', name: 'Acme' } }, 201),
    );
    const tool = find(siteTools, 'create_site');
    const result = await tool.handler({ name: 'Acme', domain: 'acme.com' } as never, { client, siteId });
    expect(result.isError).toBeFalsy();
    expect(calls[0].method).toBe('POST');
    // Root URL — NOT site-scoped: the new site doesn't exist yet.
    expect(calls[0].url).toBe('https://example.test/api/v1/sites');
    expect(calls[0].body).toBe(JSON.stringify({ name: 'Acme', domain: 'acme.com' }));
  });

  it('create_site starts from another site, a collection entry or a package, with the import options', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ id: 'copy', started_from: { kind: 'site', warnings: [] } }, 201));
    const tool = find(siteTools, 'create_site');
    await tool.handler({ name: 'Copy', from_site_id: 'client-a', from_site_version: 'redesign', design: 'styles' } as never, { client, siteId });
    await tool.handler({ name: 'Bakery', from_collection_entry: 'bakery-1a2b', font_licence_confirmed: true } as never, { client, siteId });
    await tool.handler({ name: 'Bought', from_package_base64: 'UEsDBA==', fonts: false, allow_scripts: true } as never, { client, siteId });
    await tool.handler({ name: 'Linked', from_package_url: 'https://example.com/site.typeroll' } as never, { client, siteId });
    expect(calls.map(call => [call.url, JSON.parse(String(call.body))])).toEqual([
      ['https://example.test/api/v1/sites', { name: 'Copy', from: { site_id: 'client-a', version: 'redesign' }, options: { design: 'styles' } }],
      ['https://example.test/api/v1/sites', { name: 'Bakery', from: { collection_entry: 'bakery-1a2b' }, options: { font_licence_confirmed: true } }],
      ['https://example.test/api/v1/sites', { name: 'Bought', from: { package: { data_base64: 'UEsDBA==' } }, options: { fonts: false, allow_scripts: true } }],
      ['https://example.test/api/v1/sites', { name: 'Linked', from: { package: { source_url: 'https://example.com/site.typeroll' } } }],
    ]);
  });

  it('create_site refuses two template sources, and template options without a template, before calling the API', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({}, 201));
    const tool = find(siteTools, 'create_site');
    const both = await tool.handler({ name: 'X', from_site_id: 'a', from_collection_entry: 'b' } as never, { client, siteId });
    expect(both.isError).toBe(true);
    expect(both.content[0].text).toContain('at most one');
    const stray = await tool.handler({ name: 'X', design: 'full' } as never, { client, siteId });
    expect(stray.isError).toBe(true);
    const strayScripts = await tool.handler({ name: 'X', allow_scripts: true } as never, { client, siteId });
    expect(strayScripts.isError).toBe(true);
    expect(strayScripts.content[0].text).toContain('allow_scripts');
    expect(calls).toHaveLength(0);
  });

  it('create_site teaches what a template copies and what it never does', () => {
    const text = find(siteTools, 'create_site').description;
    for (const needle of ['from_site_id', 'from_collection_entry', 'from_package_base64', 'Never copied', 'API keys', 'font_licence_confirmed', 'demo', 'site_create_failed', 'never mapped', 'package_scripts_confirmation_required', 'allow_scripts']) expect(text).toContain(needle);
  });

  it('create_site is site-less (noSite) so the hosted transport omits site_id', () => {
    expect(find(siteTools, 'create_site').noSite).toBe(true);
  });

  it('says who may create a site as the route decides it: a personal connection or an organization key', () => {
    const description = find(siteTools, 'create_site').description;
    expect(description).toContain('personal connection');
    expect(description).toContain('organization API key');
    expect(description).toContain('bound to one site');
    expect(description).not.toContain('Requires an ORG-scoped key');
  });

  it('surfaces the 403 when a site-scoped key tries to create', async () => {
    const { client, siteId } = setup(() =>
      jsonResponse({ error: 'Creating sites requires an org-scoped API key.' }, 403),
    );
    const tool = find(siteTools, 'create_site');
    const result = await tool.handler({ name: 'Acme' } as never, { client, siteId });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('org-scoped');
    expect(result.content[0].text).toContain('"status": 403');
  });

  it('reads live indexing diagnostics through the dedicated endpoint', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ ready: true, targets: [] }));
    const tool = find(siteTools, 'check_site_indexing');
    await tool.handler({} as never, { client, siteId });
    expect(calls[0]).toMatchObject({
      method: 'GET',
      url: 'https://example.test/api/v1/sites/mysite/indexing-diagnostics',
    });
  });
});

describe('domain tools', () => {
  it('discovers and configures organization domains without adding a site prefix', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ revision: 'saved' }));
    await find(domainTools, 'list_organization_publishing_domains').handler({} as never, { client, siteId });
    const body = { revision: 'current', zone_id: 'zone', media_subdomain: 'media', sites_subdomain: 'sites' };
    await find(domainTools, 'configure_organization_publishing_domains').handler(body as never, { client, siteId });
    expect(calls).toEqual([
      { method: 'GET', url: 'https://example.test/api/v1/publishing/zones', body: null },
      { method: 'POST', url: 'https://example.test/api/v1/publishing/domains', body: JSON.stringify(body) },
    ]);
  });

  it('declares the canonical domain and republishes by default', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ domain: { status: 'pending' } }));
    const tool = find(domainTools, 'add_domain');
    await tool.handler({ hostname: 'www.example.com', prefer: 'www' } as never, { client, siteId });
    expect(calls[0]).toMatchObject({
      method: 'POST',
      url: 'https://example.test/api/v1/sites/mysite/domain',
      body: JSON.stringify({ hostname: 'www.example.com', prefer: 'www' }),
    });
    expect(tool.description).toContain('no separate activation step');
  });

  it('keeps activate_domain explicitly legacy-only', () => {
    expect(find(domainTools, 'activate_domain').description).toContain('Legacy compatibility tool');
  });
});

describe('block-types tools', () => {
  const sample = {
    block_types: [
      {
        id: 'core/section',
        label: 'Section',
        category: 'layout',
        origin: 'core',
        schema: [{ name: 'width', type: 'select', label: 'Width' }],
        template: '<section data-block="section">{{children}}</section>',
        styles: '[data-block="section"]{padding:2rem}',
        script: 'console.log("x")',
      },
    ],
  };

  it('list_block_types answers with a short summary: no field schema, markup or CSS', async () => {
    const { client, siteId } = setup(() => jsonResponse(sample));
    const tool = find(blockTypeTools, 'list_block_types');
    const result = await tool.handler({} as never, { client, siteId });
    const text = result.content[0].text;
    expect(text).toContain('"id": "core/section"');
    expect(text).toContain('"fields": 1');
    expect(text).not.toContain('"schema"');
    expect(text).not.toContain('"width"');
    expect(text).not.toContain('"template"');
    expect(text).not.toContain('"styles"');
    expect(text).not.toContain('"script"');
  });

  it('list_block_types detail "schema" keeps the field schema and drops template, styles and script', async () => {
    const { client, siteId } = setup(() => jsonResponse(sample));
    const tool = find(blockTypeTools, 'list_block_types');
    const result = await tool.handler({ detail: 'schema' } as never, { client, siteId });
    const text = result.content[0].text;
    expect(text).toContain('"schema"'); // needed for add_block
    expect(text).toContain('"width"');
    expect(text).not.toContain('"template"');
    expect(text).not.toContain('"styles"');
    expect(text).not.toContain('"script"');
  });

  it('list_block_types full:true inlines template + styles + script', async () => {
    const { client, siteId } = setup(() => jsonResponse(sample));
    const tool = find(blockTypeTools, 'list_block_types');
    for (const args of [{ full: true }, { detail: 'full' }]) {
      const result = await tool.handler(args as never, { client, siteId });
      const text = result.content[0].text;
      expect(text).toContain('"template"');
      expect(text).toContain('"styles"');
      expect(text).toContain('"script"');
    }
  });

  it('list_block_types forwards include_core=false and version as query params', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ block_types: [] }));
    const tool = find(blockTypeTools, 'list_block_types');
    await tool.handler({ include_core: false, version: 'feat' } as never, { client, siteId });
    expect(calls[0].url).toContain('/api/v1/sites/mysite/block-types?');
    expect(calls[0].url).toContain('version=feat');
    expect(calls[0].url).toContain('include_core=false');
  });
});

describe('bulk + preview tools', () => {
  it('bulk_replace_text passes through dry_run', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ dry_run: true }));
    const tool = find(bulkTools, 'bulk_replace_text');
    await tool.handler(
      { pattern: '299 kr', replacement: '349 kr', dry_run: true } as never,
      { client, siteId },
    );
    expect(calls[0].body).toBe(JSON.stringify({ pattern: '299 kr', replacement: '349 kr', dry_run: true }));
  });

  it('get_preview_link mints via POST /preview-link', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ url: 'https://x', expires_at: '2030-01-01' }));
    const tool = find(previewTools, 'get_preview_link');
    await tool.handler({ page_id: 'home', ttl_seconds: 300 } as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/preview-link');
    expect(calls[0].body).toContain('"page_id":"home"');
  });
});

describe('settings tools — branch (version) support', () => {
  it('read_site_settings forwards version as ?version=', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ settings: {} }));
    const tool = find(settingsTools, 'read_site_settings');
    await tool.handler({ version: 'redesign-1' } as never, { client, siteId });
    expect(calls[0].method).toBe('GET');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/settings?version=redesign-1');
  });

  it('read_site_settings without version hits main (no query)', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ settings: {} }));
    const tool = find(settingsTools, 'read_site_settings');
    await tool.handler({} as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/settings');
  });

  it('update_site_settings scopes the PATCH to ?version= and strips version from the body', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ ok: true }));
    const tool = find(settingsTools, 'update_site_settings');
    await tool.handler({ version: 'redesign-1', colors: { primary: '#123456' } } as never, { client, siteId });
    expect(calls[0].method).toBe('PATCH');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/settings?version=redesign-1');
    const body = JSON.parse(calls[0].body!);
    expect(body).toEqual({ colors: { primary: '#123456' } });
    expect(body).not.toHaveProperty('version');
  });

  it('update_site_settings without version writes main (no query, no version field)', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ ok: true }));
    const tool = find(settingsTools, 'update_site_settings');
    await tool.handler({ site_name: 'Acme' } as never, { client, siteId });
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/settings');
    expect(JSON.parse(calls[0].body!)).toEqual({ site_name: 'Acme' });
  });

  it('update_site_settings forwards the portal-form fields (social, JSON-LD, staging_url)', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ ok: true }));
    const args = {
      default_og_image: 'https://cdn.example.com/og.png',
      twitter_handle: '@acme',
      organization: { name: 'Acme', same_as: ['https://x.com/acme'] },
      staging_url: 'https://staging.example.com',
    };
    const tool = find(settingsTools, 'update_site_settings');
    const schema = z.object(tool.inputSchema as z.ZodRawShape);
    expect(schema.parse(args)).toEqual(args);
    expect(schema.parse({ organization: null, staging_url: null })).toEqual({ organization: null, staging_url: null });
    expect(() => schema.parse({ organization: { name: 'Acme', url: 'x' } })).toThrow();
    await tool.handler(args as never, { client, siteId });
    expect(calls[0]).toEqual({ method: 'PATCH', url: 'https://example.test/api/v1/sites/mysite/settings', body: JSON.stringify(args) });
  });
});

describe('site admin tools', () => {
  it('update_site sets ai_scripts_enabled on the Site', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ id: 'mysite', ai_scripts_enabled: true }));
    await find(siteTools, 'update_site').handler({ ai_scripts_enabled: true } as never, { client, siteId });
    expect(calls).toEqual([{ method: 'PATCH', url: 'https://example.test/api/v1/sites/mysite/', body: JSON.stringify({ ai_scripts_enabled: true }) }]);
  });

  it('archive_site and restore_site post the lifecycle action', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ status: 'archived', site: 'mysite' }));
    await find(siteTools, 'archive_site').handler({ reason: 'Retired' } as never, { client, siteId });
    await find(siteTools, 'archive_site').handler({} as never, { client, siteId });
    await find(siteTools, 'restore_site').handler({} as never, { client, siteId });
    expect(calls).toEqual([
      { method: 'POST', url: 'https://example.test/api/v1/sites/mysite/lifecycle', body: JSON.stringify({ action: 'archive', reason: 'Retired' }) },
      { method: 'POST', url: 'https://example.test/api/v1/sites/mysite/lifecycle', body: JSON.stringify({ action: 'archive' }) },
      { method: 'POST', url: 'https://example.test/api/v1/sites/mysite/lifecycle', body: JSON.stringify({ action: 'restore' }) },
    ]);
  });

  it('release_publishing_domain posts the release with the same admin effect as archive_site', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ released: true, released_hosts: ['example.com'] }));
    const tool = find(domainTools, 'release_publishing_domain');
    await tool.handler({ dry_run: true } as never, { client, siteId });
    await tool.handler({ confirm_website_host: 'example.com', reason: 'Moved' } as never, { client, siteId });
    expect(calls).toEqual([
      { method: 'POST', url: 'https://example.test/api/v1/sites/mysite/publishing/domains/release', body: JSON.stringify({ dry_run: true }) },
      { method: 'POST', url: 'https://example.test/api/v1/sites/mysite/publishing/domains/release', body: JSON.stringify({ confirm_website_host: 'example.com', reason: 'Moved' }) },
    ]);
    expect(effectFor('release_publishing_domain')).toBe('admin');
    expect(effectFor('release_publishing_domain')).toBe(effectFor('archive_site'));
    expect(tool.description).toContain('remove_domain');
  });

  it('get_site_deletion_inventory reads and delete_site confirms the deletion of the selected site', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ status: 'in_progress', audit_id: 'a1', remaining_documents: 12 }, 202));
    await find(siteTools, 'get_site_deletion_inventory').handler({} as never, { client, siteId });
    const result = await find(siteTools, 'delete_site').handler({ confirm_site_id: 'mysite', confirm_digest: 'sha256:abc', reason: 'Done' } as never, { client, siteId });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain('in_progress');
    expect(calls).toEqual([
      { method: 'GET', url: 'https://example.test/api/v1/sites/mysite/deletion', body: null },
      { method: 'POST', url: 'https://example.test/api/v1/sites/mysite/deletion', body: JSON.stringify({ confirm_site_id: 'mysite', confirm_digest: 'sha256:abc', reason: 'Done' }) },
    ]);
    expect(effectFor('delete_site')).toBe('admin');
    expect(effectFor('get_site_deletion_inventory')).toBe('read');
    expect(find(siteTools, 'delete_site').description).toMatch(/explicitly confirmed/);
  });

  it('delete_site refuses locally when the confirmation names another site', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({}));
    const result = await find(siteTools, 'delete_site').handler({ confirm_site_id: 'other-site', confirm_digest: 'sha256:abc' } as never, { client, siteId });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain('Nothing was deleted');
    expect(calls).toEqual([]);
  });

  it('purge_site_media treats a 207 partial purge as a result, not an error', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ records: 2, records_removed: 1, records_retained: 1, failed: [{ media_id: 'm' }] }, 207));
    const result = await find(mediaTools, 'purge_site_media').handler({} as never, { client, siteId });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toContain('records_retained');
    expect(calls[0].method).toBe('POST');
    expect(calls[0].url).toBe('https://example.test/api/v1/sites/mysite/media/purge');
  });

  it('get_media_upload_status reads the upload pre-flight', async () => {
    const { client, siteId, calls } = setup(() => jsonResponse({ enabled: false, reason: 'Not connected' }));
    await find(mediaTools, 'get_media_upload_status').handler({} as never, { client, siteId });
    expect(calls).toEqual([{ method: 'GET', url: 'https://example.test/api/v1/sites/mysite/media/upload-status', body: null }]);
  });
});

it('retries verification with the same job and version without requesting a build', async () => {
  const { client, siteId, calls } = setup(() => jsonResponse({ job_id: 'same-job', verification_only: true }, 202));
  await find(deployTools, 'retry_deploy_verification').handler({ job_id: 'same-job', version: 'main' } as never, { client, siteId });
  expect(calls).toEqual([{ method: 'POST', url: 'https://example.test/api/v1/sites/mysite/deploy?version=main', body: JSON.stringify({ retry_verification_job_id: 'same-job' }) }]);
});


describe('clone_page route and presentation preservation', () => {
  it.each([
    ['/offers/summer/', 'autumn', '/offers/autumn'],
    ['/offers/summer', undefined, '/offers/hosterbjudande'],
    ['/', 'copy', '/copy'],
    [undefined, 'copy', undefined],
  ])('clones %s without reusing the source route', async (path, slug, expectedPath) => {
    const source = { path, parent: 'offers', custom_css: '.offer{color:red}', language: 'sv',
      image_sizes_default: '50vw', content_mode: 'blocks', blocks: [], template: 'offer',
      content_type: 'offer', fields: { price: 100 }, status: 'published', canonical_url: 'https://old.test/', json_ld: '{}' };
    const { client, siteId, calls } = setup(req => jsonResponse(req.method === 'GET' ? { page: source } : { page: { id: 'copy' } }));
    const result = await find(pageTools, 'clone_page').handler({ source_page_id: 'source', title: 'Hösterbjudande', slug, version: 'design' } as never, { client, siteId });
    expect(result.isError).toBeFalsy();
    const body = JSON.parse(calls[1].body!);
    expect(body.path).toBe(expectedPath);
    expect(body).toMatchObject({ parent: 'offers', custom_css: source.custom_css, language: 'sv', image_sizes_default: '50vw', template: 'offer', fields: { price: 100 }, status: 'draft' });
    expect(body).not.toHaveProperty('canonical_url');
    expect(body).not.toHaveProperty('json_ld');
    expect(calls.every(call => call.url.endsWith('?version=design'))).toBe(true);
  });
});

describe('migration feedback inputs', () => {
  it('accepts and forwards bounded WordPress discovery options', async () => {
    const ctx = setup(() => jsonResponse({ added: 2 }));
    const tool = find(migrationTools, 'import_sitemap');
    const input = { url:'https://source.example/sitemap.xml',include_wordpress:true,crawl_pages:10 };
    const parsed = z.object(tool.inputSchema!).parse(input);
    await tool.handler(parsed,ctx);
    expect(JSON.parse(ctx.calls[0].body!)).toEqual(input);
    expect(z.object(tool.inputSchema!).safeParse({...input,crawl_pages:51}).success).toBe(false);
  });
  it('forwards explicit saved-only publication confirmation', async () => {
    const ctx = setup(() => jsonResponse({ job_id:'job' }));
    const tool = find(deployTools,'trigger_deploy');
    const parsed = z.object(tool.inputSchema!).parse({allow_unsaved:true});
    await tool.handler(parsed,ctx);
    expect(JSON.parse(ctx.calls[0].body!)).toEqual({allow_unsaved:true});
  });
  it('forwards accepting missing media only as an explicit boolean and explains media_missing', async () => {
    const ctx = setup(() => jsonResponse({ job_id:'job', accept_missing_media:true }));
    const tool = find(deployTools,'trigger_deploy');
    const schema = z.object(tool.inputSchema!);
    expect(schema.safeParse({accept_missing_media:'true'}).success).toBe(false);
    expect(String((tool.inputSchema!.accept_missing_media as z.ZodTypeAny).description)).toMatch(/media_missing[\s\S]*missing_media[\s\S]*dry_run/);
    expect(find(deployTools,'get_deploy_status').description).toContain('job.failure.missing_media');
    await tool.handler(schema.parse({accept_missing_media:true}),ctx);
    expect(JSON.parse(ctx.calls[0].body!)).toEqual({accept_missing_media:true});
  });
  it('forwards the live-domain acknowledgement only as an explicit boolean', async () => {
    const ctx = setup(() => jsonResponse({ job_id:'job', production:true, live_domains:['https://moveria.es'], targets:['https://moveria.es','https://site-0.sites.moveria.com'] }));
    const tool = find(deployTools,'trigger_deploy');
    const schema = z.object(tool.inputSchema!);
    expect(schema.safeParse({confirm_live_domains:'true'}).success).toBe(false);
    expect(tool.description).toContain('confirm_live_domains: true');
    const result = await tool.handler(schema.parse({confirm_live_domains:true}),ctx);
    expect(JSON.parse(ctx.calls[0].body!)).toEqual({confirm_live_domains:true});
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({ production:true, targets:['https://moveria.es','https://site-0.sites.moveria.com'] });
  });
  it('returns the live-domain refusal with its targets to the agent', async () => {
    const refusal = { code:'live_domain_confirmation_required', error:'This site is live at https://moveria.es.', production:true, live_domains:['https://moveria.es'], targets:['https://moveria.es'] };
    const ctx = setup(() => jsonResponse(refusal, 409));
    const result = await find(deployTools,'trigger_deploy').handler({} as never,ctx);
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content[0] as { text: string }).text)).toMatchObject({ status:409, body:refusal });
  });
});
