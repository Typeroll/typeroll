// WordPress migration redirects pass the same pattern check as a rule saved
// under Redirects. A helper-plugin rule whose path embeds a newline
// ("/a\n/admin /evil 200") is skipped with a warning instead of being stored,
// so it can never add a rule to the published `_redirects` file. Offline:
// the helper's answer is a stubbed fetch.

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { pagesRedirectsFile, paths, type Redirect } from '@typeroll/shared';
import { getStore } from '../../lib/datastore';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { migrationWorkflow } from '../../lib/workflows/migration';

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('skips migrated redirects with an embedded newline or other invalid path, with a warning', async () => {
  const store = getStore();
  const rule = (from: unknown, to: unknown) => ({ from, to, status_code: 301, source: 'redirection', regex: false, action_type: 'url', match_type: 'url' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ redirects: [
    rule('/plain', '/target'),
    rule('/a\n/admin /evil 200', '/b'),
    rule('/c', '/d\n/admin /evil 200'),
    rule('/tab\there', '/target'),
    rule('/nul\u0000', '/target'),
    rule('/mid*star', '/target'),
    rule({ not: 'a path' }, '/target'),
  ], sources: { redirection: 7 }, total: 7 })));
  const logs: string[] = [];
  const result = await migrationWorkflow.steps.find(step => step.name === 'generate_redirects')!.run({
    orgId: 'org', siteId: 'site', workflowId: 'import', store, config: {},
    state: { wp_url: 'https://wp.example', helper_api_key: 'test-only-key', slug_map: { '/old\n/admin /evil 200': '/new' } },
    log: (line: string) => logs.push(line), setProgress: () => {},
  });

  const stored = await store.listDocs<Redirect>(paths.redirects('org', 'site', 'main'));
  expect(stored.map(r => [r.from_path, r.to_path])).toEqual([['/plain', '/target']]);
  expect(result).toMatchObject({ results: { redirects_from_wp: 1, redirects_from_slug_map: 0, redirects_skipped_invalid: 7 } });
  const warning = logs.find(line => line.startsWith('Warning: skipped 7 redirect rule(s)'));
  expect(warning).toBeDefined();
  expect(warning).toContain(JSON.stringify('/a\n/admin /evil 200'));
  expect(warning).not.toContain('\n');

  const lines = pagesRedirectsFile(stored).split('\n').filter(Boolean);
  expect(lines).toContain('/plain /target/ 301');
  expect(lines.some(line => line.includes('/admin') || line.includes('/evil'))).toBe(false);
});
