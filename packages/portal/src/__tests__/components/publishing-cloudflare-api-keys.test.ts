// @vitest-environment happy-dom
// An installation without Cloudflare sign-in connects with API keys. The Cloudflare card then follows the
// connection: not connected with the key form open, or connected, never "Unavailable" beside a working connection.
import { afterEach, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import PublishingConnections from '../../components/PublishingConnections';

let root: Root | undefined;
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; document.body.innerHTML = ''; vi.unstubAllGlobals(); });

const account = { id: 'a'.repeat(32), name: 'Test account' };
const notOffered = { code: 'publisher_oauth_misconfigured', who: 'publisher',
  message: 'Sign-in with Cloudflare is not offered on this Typeroll installation. Connect with a Cloudflare API token instead.',
  action: { kind: 'contact_publisher', label: 'What the publisher must change', url: 'https://typeroll.com/docs/guides/cloudflare-troubleshooting/#publisher_oauth_misconfigured' } };
const diagnosis = (extra: Record<string, unknown>) => ({ version: 1, checked_at: '2026-12-23T10:00:00.000Z', hosting_group_id: 'default', revision: 'one', attempted_by: null,
  blockers: [], accounts: [], selection_expires_at: null, sign_in_started_at: null, recheck_available: false, primary_action: null, ...extra });

/** The Publishing status as the server sends it. */
function status(options: { connected: boolean; signIn?: boolean; encryption?: boolean; mediaReady?: boolean; publicBucket?: string | null; authMethod?: 'api_token' | 'oauth' }) {
  const signIn = options.signIn ?? false;
  return { github: { status: 'disconnected' }, github_choices: [], github_setup: { available: false }, cloudflare_setup: { available: signIn }, encryption_available: options.encryption ?? true,
    cloudflare: options.connected
      ? { status: 'connected', revision: 'one', credentials_saved: true, auth_method: options.authMethod ?? 'api_token', media_ready: options.mediaReady ?? true, permission_issue: null,
        cloudflare: { account_id: account.id, account_name: account.name, bucket: 'private-originals', public_bucket: options.publicBucket === undefined ? 'public-images' : options.publicBucket } }
      : { status: 'disconnected', revision: 'one', credentials_saved: false, cloudflare: null, permission_issue: null },
    cloudflare_diagnosis: options.connected
      ? diagnosis({ outcome: 'connected', recheck_available: true, accounts: [{ ...account, usable: true, blockers: [] }] })
      : signIn ? diagnosis({ outcome: 'sign_in_required', primary_action: { kind: 'sign_in', label: 'Connect Cloudflare' } })
        : diagnosis({ outcome: 'unavailable', primary_action: notOffered.action, blockers: [notOffered] }),
    media_transfer: { state: 'ready', message: 'Files are copied and verified in your Cloudflare account.' } };
}

async function render(data: ReturnType<typeof status>) {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(data)));
  const container = document.createElement('div'); document.body.append(container); root = createRoot(container);
  await act(async () => root!.render(createElement(PublishingConnections)));
  const card = container.querySelector<HTMLElement>('[aria-labelledby="cloudflare-title"]')!;
  const keys = () => [...card.querySelectorAll('details')].find(node => /API( and R2)? keys/.test(node.querySelector(':scope > summary')?.textContent ?? ''))!;
  return { container, card, keys, statusText: () => card.querySelector('.publishing-card__status')?.textContent };
}

it('reads a verified API key connection as connected, with the missing sign-in as a note', async () => {
  const { card, keys, statusText } = await render(status({ connected: true }));
  expect(card.dataset.state).toBe('ready');
  expect(statusText()).toContain('Connected to Test account');
  expect(card.querySelector('.publishing-card__check')).not.toBeNull();
  expect(card.textContent).not.toMatch(/Unavailable|not configured correctly/);
  expect(card.querySelector('[data-cloudflare-sign-in-note]')?.textContent).toBe('Sign-in with Cloudflare is not offered on this installation. This connection uses API keys.');
  expect(keys().querySelector('summary')?.textContent).toBe('Rotate API and R2 keys');
  expect(keys().open).toBe(false);
});

it('opens the API key form where there is no connection and no Cloudflare sign-in', async () => {
  const { card, keys, statusText } = await render(status({ connected: false }));
  expect(statusText()).toBe('Not connected');
  expect(card.querySelector('[data-cloudflare-summary]')?.textContent).toBe('Sign-in with Cloudflare is not offered on this installation. Connect with API keys below.');
  expect(keys().querySelector('summary')?.textContent).toBe('Connect with API keys');
  expect(keys().open).toBe(true);
  expect(keys().querySelector('#cf-token')).not.toBeNull();
  // The form lists what the token needs: the account permissions, the zone permissions of domains and the optional ones.
  const permissions = keys().querySelector('[data-cloudflare-token-permissions]')!;
  expect(permissions.querySelector('summary')?.textContent).toBe('All token permissions and what they are for');
  for (const name of ['Account → Cloudflare Pages: Edit', 'Zone → Zone: Read', 'Zone → DNS: Edit', 'Zone → Cache Purge: Purge', 'Zone → Single Redirect: Edit', 'Zone → Config Rules: Edit', 'Zone → Transform Rules: Edit']) expect(permissions.textContent).toContain(name);
  // The operator's page is not the next step; it stays under Details.
  expect(card.querySelector('.cloudflare-connection__actions')).toBeNull();
});

it('stays unavailable where API keys cannot be stored either', async () => {
  const { card, keys, statusText } = await render(status({ connected: false, encryption: false }));
  expect(statusText()).toBe('Unavailable');
  expect(keys().open).toBe(false);
  expect(card.querySelector('.cloudflare-connection__actions a')?.textContent).toContain('What the publisher must change');
});

it('keeps Connect Cloudflare first where sign-in is offered, as in Typeroll Cloud', async () => {
  const { card, keys, statusText } = await render(status({ connected: false, signIn: true }));
  expect(statusText()).toBe('Not connected');
  expect([...card.querySelectorAll('button')].map(node => node.textContent)).toContain('Connect Cloudflare');
  expect(keys().querySelector('summary')?.textContent).toBe('Connect with API keys instead');
  expect(keys().open).toBe(false);
  expect(card.querySelector('[data-cloudflare-sign-in-note]')).toBeNull();
});

it('says why Media storage asks an API key connection for R2 keys again', async () => {
  const { container } = await render(status({ connected: true, mediaReady: false }));
  const media = container.querySelector<HTMLElement>('[aria-labelledby="media-title"]')!;
  expect(media.textContent).toContain('Finish R2 setup');
  const why = media.querySelector('[data-r2-keys-again]')!;
  expect(why.textContent).toContain('checked against private-originals only');
  expect(why.textContent).toContain('paste the same keys again');
});

it('asks a connection made with Cloudflare sign-in for its R2 keys without that explanation', async () => {
  const { container } = await render(status({ connected: true, signIn: true, mediaReady: false, authMethod: 'oauth' }));
  const media = container.querySelector<HTMLElement>('[aria-labelledby="media-title"]')!;
  expect(media.textContent).toContain('Finish R2 setup');
  expect(media.querySelector('[data-r2-keys-again]')).toBeNull();
});
