// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PublishingConnections from '../../components/PublishingConnections';
let root: Root;
afterEach(async () => { if (root) await act(async () => root.unmount()); document.body.innerHTML = ''; vi.unstubAllGlobals(); });
it('asks a personal account to reconnect when repository authorization is missing, with one button', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const data = { github: { status: 'connected', revision: 'one', github: { owner: 'synthetic-person', account_type: 'User', repository_creation_state: 'reconnect_required' } },
    cloudflare: { status: 'disconnected' }, github_setup: { available: true, install_url: 'https://github.com/apps/synthetic/installations/new' },
    github_choices: [{ owner: 'synthetic-person', installation_id: '34', account_type: 'User' }, { owner: 'synthetic-company', installation_id: '35', account_type: 'Organization' }] };
  const request = vi.fn(async (url: string, _init?: RequestInit) => Response.json(url.includes('/permissions') ? { revision: 'one', state: 'up_to_date', message: 'Permissions are up to date.' } : data));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingConnections)));
  const card = container.querySelector('[aria-labelledby="github-title"]')!;
  // Connected, the status line names the account once; the body adds no second "Connected" line.
  expect(card.querySelector('.publishing-card__status')?.textContent).toBe('Connected to @synthetic-person · Needs attention');
  expect(card.querySelector('[data-github-change]')?.textContent).toBe('Change');
  expect(card.querySelector('.publishing-card__body')?.textContent).not.toContain('Connected');
  // Renewal is explained in the card, not in a page-level alert, and other accounts are not offered while connected.
  expect(card.querySelector('[data-github-reason]')?.textContent).toBe('Reconnect @synthetic-person so Typeroll can keep creating repositories.');
  expect(card.textContent).not.toContain('synthetic-company');
  expect(container.querySelector('[role="alert"]')).toBeNull();
  const button = [...card.querySelectorAll('button')].find(node => node.textContent === 'Reconnect @synthetic-person')!;
  expect(button).toBeDefined();
  await act(async () => button.click());
  expect(request.mock.calls.some(([url, init]) => url === '/api/orgs/publishing/github' && init?.method === 'POST')).toBe(true);
});

it('reports verified media progress and automatically shows completion without a manual refresh', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  const data = { github: { status: 'disconnected' }, github_choices: [], github_setup: { available: false },
    cloudflare: { status: 'connected', revision: 'one', media_ready: true,
      cloudflare: { account_id: 'a'.repeat(32), account_name: 'Test account', bucket: 'private', public_bucket: 'public' } },
    media_migration: { state: 'running', phase: 'copying', copied_files: 1000, pending_files: 0, error: null } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(data)));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  try {
    await act(async () => root.render(createElement(PublishingConnections)));
    expect(container.textContent).toContain('files copied and verified');
    expect(container.textContent).toContain('You can close this page');
    expect(container.textContent).not.toContain('0 remaining');
    data.media_migration = { ...data.media_migration, state: 'complete', copied_files: 1001 };
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    expect(container.textContent).toContain('Originals moved to your R2 storage');
    expect(container.textContent).not.toContain('Refresh migration status');
  } finally { vi.useRealTimers(); }
});

it('never shows a migration that set files aside as moved, lists those files and offers a retry', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const data = { github: { status: 'disconnected' }, github_choices: [], github_setup: { available: false },
    cloudflare: { status: 'connected', revision: 'one', media_ready: true,
      cloudflare: { account_id: 'a'.repeat(32), account_name: 'Test account', bucket: 'private', public_bucket: 'public' } },
    media_migration: { state: 'complete_with_failures', ok: false, phase: 'copying', copied_files: 40, pending_files: 0, failed_files: 99, failed_media_total: 99,
      error: '99 files could not be copied and were skipped. Fix or delete them, then retry media migration.',
      failed_media: [{ site_id: 'moveria-de', media_id: 'm1', filename: 'hero.jpg', source_host: 'moveria.de', code: 'media_transfer_resources_exceeded', message: 'The Workers plan stopped the copy.', transient: true }] } };
  const request = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(data));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingConnections)));
  expect(container.textContent).not.toContain('Originals moved to your R2 storage');
  expect(container.textContent).toContain('Some media could not be moved');
  expect(container.textContent).toContain('99 could not be copied');
  expect(container.textContent).toContain('hero.jpg (moveria-de, from moveria.de)');
  expect(container.textContent).toContain('The first 1 are shown');
  const retry = [...container.querySelectorAll('button')].find(node => node.textContent === 'Retry files that could not be copied')!;
  await act(async () => retry.click());
  expect(request.mock.calls.some(([url, init]) => url === '/api/orgs/publishing/media-migration' && init?.method === 'POST')).toBe(true);
});

it('does not promise automatic retries for set-aside files while other transfers run', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const data = { github: { status: 'disconnected' }, github_choices: [], github_setup: { available: false },
    cloudflare: { status: 'connected', revision: 'one', media_ready: true,
      cloudflare: { account_id: 'a'.repeat(32), account_name: 'Test account', bucket: 'private', public_bucket: 'public' } },
    media_migration: { state: 'running', phase: 'copying', copied_files: 100, pending_files: 1, failed_files: 2,
      error: '2 files could not be copied and were skipped.', failed_media: [] } };
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(data)));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root.render(createElement(PublishingConnections)));
  expect(container.textContent).toContain('Some files were set aside and are not retried automatically');
  expect(container.textContent).toContain('other transfers continue automatically');
  expect(container.textContent).not.toContain('Retrying the transfer automatically.');
});
