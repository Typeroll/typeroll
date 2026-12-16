// @vitest-environment happy-dom
// The publication receipt in the portal: Recent deploys shows what a succeeded publication verified,
// the changed pages, what remains to check, and loads the published file list page by page.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import DeployHistory from '../../components/DeployHistory';
import { PublicationReceiptView, receiptHeadline } from '../../components/PublicationReceiptView';
import { publicationReceipt } from '../../lib/publishing/publication-receipt';
import type { DeployJob } from '@typeroll/shared';

let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });
async function mount(component: ReturnType<typeof createElement>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(component));
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
  return container;
}

const job = {
  id: 'job-1', version_id: 'main', environment: 'production', status: 'succeeded', started_at: '2026-12-16T09:00:00.000Z', finished_at: '2026-12-16T09:40:00.000Z', deploy_url: 'https://www.example.com',
  render_report: { format: 1, mode: 'partial', rendered: 2, reused: 8, total: 10, removed: 0, reason: 'changed' },
  seo_report: { version: 1, publication_id: 'pub-2', artifact_tree_sha256: 'a', source_sha256: 'b', configuration_sha256: 'c', checked_pages: 10, passed: true, error_count: 0, warning_count: 0, errors: [], warnings: [] },
  link_check: { checked_at: '2026-12-16T09:01:00.000Z', checked_links: 120, unique_internal_links: 10, routes: 10, errors: 0, warnings: 0 },
  published_files: { format: 1, recorded_at: '2026-12-16T09:20:00.000Z', pages: 10, files: 40, bytes: 1000, file_redirects: 0, redirect_rules: 0, removed: 0, previous_publication_id: 'pub-1',
    candidate_checks: 5, public_probes: 4, changes: { added_pages: 1, changed_pages: 1, removed_pages: 0, added_files: 0, changed_files: 0, removed_files: 0 } },
  changed_pages: { compared: true, previous_publication_id: 'pub-1', total: 2, added: 1, changed: 1, removed: 0, truncated: false, pages: [{ path: '/new/', change: 'added' }, { path: '/about/', change: 'changed' }] },
  static_verifications: [{ origin: 'https://www.example.com', scope: 'public', checked: 4, checked_at: '2026-12-16T09:38:00.000Z' }],
  git_publication: { publication_id: 'pub-2', website_host: 'www.example.com', candidate_verified_id: 'dep', candidate_prepared_at: '2026-12-16T09:31:00.000Z' },
} as unknown as DeployJob;

it('shows each check, the changed pages and the remaining checks of a succeeded publication', async () => {
  const receipt = publicationReceipt(job)!;
  expect(receiptHeadline(receipt)).toBe('Verified by Typeroll: 4 of 5 checks · 2 pages changed');
  const container = await mount(createElement(PublicationReceiptView, { siteId: 'site', receipt }));
  expect(container.querySelector('[data-check="media"]')?.getAttribute('data-status')).toBe('not_recorded');
  expect(container.querySelector('[data-check="published_files"]')?.textContent).toContain('Published files: Verified');
  expect([...container.querySelectorAll('[data-changed-pages] a')].map(link => link.getAttribute('href'))).toEqual(['https://www.example.com/new/', 'https://www.example.com/about/']);
  expect(container.querySelector('[data-remaining-checks]')?.textContent).toContain('Look at the pages (7 items)');
});

it('loads the published files from Recent deploys, with Changed only and Load more', async () => {
  const fetchMock = vi.fn(async (url: string) => {
    if (url === '/api/sites/site/deploy') return new Response(JSON.stringify({ jobs: [{ ...job, publication_receipt: publicationReceipt(job) }], latest_job: null, can_publish: true }));
    const query = new URL(url, 'https://portal.example').searchParams;
    if (query.get('changed_only') === 'true') return new Response(JSON.stringify({ total: 2, compared: true, next_cursor: null, files: [{ path: '/about/', kind: 'page', size: 210, sha256: 'c'.repeat(64), change: 'changed' }, { path: '/new/', kind: 'page', size: 70, sha256: 'd'.repeat(64), change: 'added' }] }));
    if (query.get('cursor')) return new Response(JSON.stringify({ total: 2, compared: true, next_cursor: null, files: [{ path: '/b.css', kind: 'file', size: 2048, sha256: 'b'.repeat(64), change: 'unchanged' }] }));
    return new Response(JSON.stringify({ total: 2, compared: true, next_cursor: 'L2EuY3Nz', files: [{ path: '/a.css', kind: 'file', size: 10, sha256: 'a'.repeat(64), change: 'unchanged' }] }));
  });
  vi.stubGlobal('fetch', fetchMock);
  const container = await mount(createElement(DeployHistory, { siteId: 'site' }));
  expect(container.querySelector('[data-publication-receipt] summary')?.textContent).toBe('Verified by Typeroll: 4 of 5 checks · 2 pages changed');
  const show = [...container.querySelectorAll('button')].find(button => button.textContent === 'Show published files')!;
  await act(async () => { show.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(fetchMock).toHaveBeenLastCalledWith('/api/sites/site/deploys/job-1/files?limit=200', { cache: 'no-store' });
  const more = [...container.querySelectorAll('button')].find(button => button.textContent === 'Load more')!;
  await act(async () => { more.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(fetchMock).toHaveBeenLastCalledWith('/api/sites/site/deploys/job-1/files?limit=200&cursor=L2EuY3Nz', { cache: 'no-store' });
  expect([...container.querySelectorAll('[data-published-files] tbody tr')].map(row => row.firstElementChild?.textContent)).toEqual(['/a.css', '/b.css']);
  expect(container.querySelector('[data-published-files] tbody tr:last-child')?.textContent).toContain('2.0 KB');
  const changedOnly = container.querySelector<HTMLInputElement>('[data-published-files] input[type="checkbox"]')!;
  await act(async () => { changedOnly.click(); await new Promise(resolve => setTimeout(resolve, 0)); });
  expect(fetchMock).toHaveBeenLastCalledWith('/api/sites/site/deploys/job-1/files?limit=200&changed_only=true', { cache: 'no-store' });
  expect([...container.querySelectorAll('[data-published-files] tbody tr')].map(row => row.firstElementChild?.textContent)).toEqual(['/about/', '/new/']);
});
