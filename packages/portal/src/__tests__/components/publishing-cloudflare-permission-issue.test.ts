// @vitest-environment happy-dom
// A Cloudflare connection whose credentials cannot write Workers Scripts is not shown as a plain
// "Connected ✓": the card names the missing permission and the one step for its auth method.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PublishingConnections from '../../components/PublishingConnections';

let root: Root | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

function status(authMethod: 'api_token' | 'oauth', permissionIssue: boolean) {
  return { github: { status: 'disconnected' }, github_choices: [], github_setup: { available: false }, cloudflare_setup: { available: true },
    cloudflare: { status: 'connected', revision: 'one', credentials_saved: true, auth_method: authMethod, media_ready: true,
      cloudflare: { account_id: 'a'.repeat(32), account_name: 'Test account', bucket: 'private', public_bucket: 'public' },
      permission_issue: permissionIssue ? { missing_permissions: ['workers_scripts_write'], missing_permission_labels: ['Workers Scripts: Edit'], checked_at: '2026-12-15T10:00:00.000Z',
        source: 'build_engine', http_status: 403, auth_method: authMethod,
        action: authMethod === 'oauth' ? { kind: 'approve_permissions', label: 'Approve in Cloudflare' } : { kind: 'rotate_api_token', label: 'Rotate API and R2 keys' },
        message: 'Cloudflare denied build engine setup at Workers Scripts (HTTP 403).' } : null },
    media_transfer: permissionIssue && authMethod === 'api_token'
      ? { state: 'error', code: 'media_transfer_permission_required', message: 'Cloudflare denied media transfer setup at Workers Scripts (HTTP 403). The Cloudflare API token of this connection lacks Workers Scripts: Edit.' }
      : { state: 'ready', message: 'Files are copied and verified in your Cloudflare account.' } };
}

async function render(data: ReturnType<typeof status>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const request = vi.fn(async (url: string, init?: RequestInit) => Response.json(init?.method === 'POST' ? { authorization_url: '' } : data));
  vi.stubGlobal('fetch', request);
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(PublishingConnections)));
  const card = container.querySelector<HTMLElement>('[aria-labelledby="cloudflare-title"]')!;
  return { container, card, request, button: (label: string) => [...container.querySelectorAll('button')].find(node => node.textContent === label) };
}

it('shows an API token connection without Workers Scripts: Edit as connected with the missing permission and opens key rotation', async () => {
  const { card, button } = await render(status('api_token', true));
  expect(card.dataset.state).toBe('error');
  expect(card.querySelector('.publishing-card__status')?.textContent).toBe('Connected to Test account — missing Workers Scripts: Edit');
  expect(card.querySelector('.publishing-card__check')).toBeNull();
  expect(card.querySelector('[data-cloudflare-permission-issue]')?.textContent).toContain('Cloudflare denied build engine setup at Workers Scripts');
  expect(button('Approve in Cloudflare')).toBeUndefined();
  const rotate = button('Rotate API and R2 keys with a token that includes Workers Scripts: Edit')!;
  const details = [...card.querySelectorAll('details')].find(node => node.querySelector('summary')?.textContent === 'Rotate API and R2 keys')!;
  expect(details.open).toBe(false);
  await act(async () => rotate.click());
  expect(details.open).toBe(true);
  // The media transfer error names the token, not the OAuth approval that API token connections do not have.
  expect(button('Allow media transfers in Cloudflare')).toBeUndefined();
  expect(button('Rotate API and R2 keys')).toBeDefined();
});

it('offers the Cloudflare approval for an OAuth connection without Workers Scripts', async () => {
  const { card, request, button } = await render(status('oauth', true));
  expect(card.querySelector('.publishing-card__status')?.textContent).toBe('Connected to Test account — missing Workers Scripts: Edit');
  expect(button('Rotate API and R2 keys with a token that includes Workers Scripts: Edit')).toBeUndefined();
  await act(async () => button('Approve in Cloudflare')!.click());
  const post = request.mock.calls.find(([url, init]) => url === '/api/orgs/publishing/cloudflare' && init?.method === 'POST');
  expect(JSON.parse(String(post?.[1]?.body))).toMatchObject({ action: 'start' });
});

it('keeps the plain connected status when no permission was found missing', async () => {
  const { card } = await render(status('api_token', false));
  expect(card.dataset.state).toBe('ready');
  expect(card.querySelector('.publishing-card__status')?.textContent).toContain('Connected to Test account');
  expect(card.querySelector('.publishing-card__check')).not.toBeNull();
  expect(card.querySelector('[data-cloudflare-permission-issue]')).toBeNull();
});
