/**
 * An update that adds an optional permission, as an administrator meets it on
 * the Extensions page: the permission waits with its description and the
 * app's reason, approving it saves the grant and reconnects the app, and an
 * app whose provider refused is shown as not connected. Everything is really
 * read and written; only the provider's answer is arranged in the store,
 * since a test never reaches a network. The fixture app declares a
 * provisioning address in a reserved range, so its real delivery fails
 * before any connection is attempted.
 */
import { expect, test, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { answerConfirmation } from './helpers/confirm';
import { gotoReady } from './helpers/ready';
import { CORE_SITE, e2eStore } from './helpers/store';

const DEVELOPER = 'organizations/e2e-apps', STUDIO = 'inst_studio', RELAY = 'inst_relay', STUDIO_APP = 'org.example.studio', RELAY_APP = 'org.example.relay';
const at = '2026-12-01T10:00:00.000Z', page_url = '/app/sites/e2e-core-site/settings/extensions';
const base = { schema_version: 3, version: '1.1.0', runtime_compatibility: '>=0.50.0 <1.0.0', distribution: 'private', contract: 1,
  developer: { name: 'Example developer', support_url: 'https://example.com', privacy_url: 'https://example.com' },
  api: { base_url: 'https://198.18.0.1/v1', authentication: 'signed_installation', routes: [] }, auth: { provisioning_url: 'https://198.18.0.1/provision' } };
const studio = { ...base, id: STUDIO_APP, name: 'Example studio', permissions: [
  { scope: 'media:read', reason: 'Read the pictures a job prepares.' },
  { scope: 'originals:write', reason: 'Keep the originals people choose to save.', optional: true },
] };
const relay = { ...base, id: RELAY_APP, name: 'Example relay', permissions: [{ scope: 'content:read', reason: 'Read what visitors see.' }] };
const installation = (id: string) => `${CORE_SITE}/extension_installations/${id}`;
const credential = (scopes: string[], extra: object = {}) => ({ installation_id: STUDIO, prefix: 'e2eprefx', secret_hash: 'e2e', scopes, created_at: at, ...extra });

async function arrange() {
  await e2eStore.deleteTree(installation(STUDIO), installation(RELAY));
  for (const [id, manifest, extra] of [[STUDIO, studio, {}], [RELAY, relay, { last_provisioning: { status: 'failed', at, code: 'provider_refused', http_status: 403 } }]] as const) await e2eStore.setMany([
    [`${DEVELOPER}/extensions/${manifest.id}`, { developer_org_id: 'e2e-apps', name: manifest.name, distribution: 'private', status: 'active', allowed_site_ids: ['e2e-core/e2e-core-site'], trusted_origins: [], client_id: id, created_at: at, updated_at: at }],
    [`${DEVELOPER}/extensions/${manifest.id}/versions/1.1.0`, { extension_id: manifest.id, version: '1.1.0', schema_version: 3, manifest, manifest_sha256: '', status: 'published', compatibility: manifest.runtime_compatibility, created_at: at, created_by: 'e2e' }],
    [installation(id), { extension_id: manifest.id, developer_org_id: 'e2e-apps', initial_version: '1.0.0', version: '1.0.0', contract: 1, release_policy: 'automatic', owner_org_id: 'e2e-core', site_id: 'e2e-core-site', status: 'enabled',
      granted_scopes: [manifest.permissions[0]!.scope], public_config: {}, installed_by: 'e2e', installed_at: at, updated_at: at, ...extra }],
  ]);
  // The studio was connected before its update asked for more; the relay's provider refused, so it holds no credential.
  await e2eStore.set(`${installation(STUDIO)}/credentials/cred_first`, credential(['media:read']));
}

/** What an accepting provider leaves behind: a credential that carries the grant, the earlier one on its way out. */
async function providerAccepts(page: Page) {
  await page.route(`**/api/sites/e2e-core-site/extensions/${STUDIO}/connect`, async route => {
    const stored = await e2eStore.read(installation(STUDIO));
    await e2eStore.setMany([
      [`${installation(STUDIO)}/credentials/cred_first`, credential(['media:read'], { grace_until: '2099-01-01T00:00:00.000Z' })],
      [`${installation(STUDIO)}/credentials/cred_second`, credential(stored.granted_scopes, { prefix: 'e2esecnd', created_at: '2026-12-02T10:00:00.000Z' })],
      [installation(STUDIO), { ...stored, last_provisioning: { status: 'connected', at: '2026-12-02T10:00:00.000Z' } }],
    ]);
    await route.fulfill({ json: { status: 'connected', credential_prefix: 'e2esecnd' } });
  });
}

test.afterAll(async () => {
  await e2eStore.deleteTree(installation(STUDIO), installation(RELAY), `${DEVELOPER}/extensions/${STUDIO_APP}`, `${DEVELOPER}/extensions/${RELAY_APP}`);
});

for (const width of [390, 1280]) test(`an optional permission is approved, reconnected after a refusal and revoked at ${width}px`, async ({ page }, info) => {
  await arrange();
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width, height: 900 });
  await gotoReady(page, page_url);
  const card = (name: string) => page.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

  // The provider refused the relay: it is not called active, and says what kind of answer came.
  const broken = card('Example relay');
  await expect(broken.locator('.extensions__status')).toHaveText('Not connected');
  await expect(broken.getByRole('group', { name: 'Connection of Example relay' })).toContainText('The provider refused the connection (HTTP 403). The app cannot reach this site until it is connected.');
  await expect(broken.getByRole('button', { name: 'Reconnect Example relay' })).toBeEnabled();
  await expect(broken.getByRole('link', { name: 'Open Example relay settings' })).toBeVisible();

  // The studio works, and its update asks for one more permission.
  const app = card('Example studio');
  await expect(app.locator('.extensions__status')).toHaveText('Active');
  const waiting = app.getByRole('region', { name: 'Permissions waiting for approval' });
  await expect(waiting.getByRole('listitem')).toHaveCount(1);
  const request = waiting.getByRole('listitem');
  await expect(request).toContainText('originals:write');
  await expect(request).toContainText('Optional');
  await expect(request).toContainText('Sensitive');
  await expect(request).toContainText('Store large original files');
  await expect(request).toContainText('Why the app asks: Keep the originals people choose to save.');
  await page.screenshot({ path: info.outputPath(`waiting-${width}.png`), fullPage: true });
  expect(await fits()).toBe(true);

  // Approving saves the grant; the delivery fails, which is said plainly and can be retried.
  await request.getByRole('button', { name: 'Approve originals:write for Example studio' }).click();
  const notice = page.locator('.extensions__notice');
  await expect(notice).toContainText('originals:write is approved for Example studio, but reconnecting the app failed: The address the app declares for connecting is not a reachable public HTTPS address. The app cannot use the permission until it is reconnected.');
  await expect(notice).toBeFocused();
  expect((await e2eStore.read(installation(STUDIO))).granted_scopes).toEqual(['media:read', 'originals:write']);
  await expect(app.locator('.extensions__status')).toHaveText('Reconnect needed');
  await page.screenshot({ path: info.outputPath(`reconnect-needed-${width}.png`), fullPage: true });
  await expect(app.getByRole('group', { name: 'Connection of Example studio' })).toContainText('originals:write is approved, but the app was last connected without it and cannot use it yet.');
  await expect(waiting).toHaveCount(0);
  expect(await fits()).toBe(true);

  await providerAccepts(page);
  await notice.getByRole('button', { name: 'Retry' }).click();
  await expect(notice).toContainText('Example studio is connected.');
  await expect(app.locator('.extensions__status')).toHaveText('Active');
  await expect(app.getByRole('group', { name: 'Connection of Example studio' })).toHaveCount(0);

  // Granted now, with the same description, and it can be taken back.
  await app.getByText('Permissions and management').click();
  const revoke = app.getByRole('button', { name: 'Revoke originals:write from Example studio' });
  await expect(app.getByRole('listitem').filter({ has: page.getByRole('button', { name: 'Revoke originals:write from Example studio' }) })).toContainText('Store large original files');
  await expect(app.getByRole('button', { name: /^Revoke media:read/ })).toHaveCount(0);
  expect(await fits()).toBe(true);
  await revoke.click();
  await answerConfirmation(page, 'Revoke permission');
  await expect(notice).toContainText('originals:write is revoked from Example studio.');
  expect((await e2eStore.read(installation(STUDIO))).granted_scopes).toEqual(['media:read']);
  await expect(app.getByRole('region', { name: 'Permissions waiting for approval' }).getByRole('listitem')).toContainText('originals:write');
  await expect(app.locator('.extensions__status')).toHaveText('Active');
});
