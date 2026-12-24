import { test, expect, type Page } from '@playwright/test';
import { authenticatePersona } from './helpers/auth';
import { gotoReady } from './helpers/ready';
import { CORE_SITE, e2eStore } from './helpers/store';

// Moving a site to another Organization with its live domain: proposed on a
// page of the site, followed on a page of the transfer. The proposal runs
// against the real portal; the later steps are synthetic answers, because
// they change accounts at Cloudflare. Nothing leaves the test.
const org = 'e2e-core', receiver = 'e2e-move-receiver', site = 'e2e-move-site';
const transferId = '11111111-2222-4333-8444-555555555555';

test.beforeEach(() => { if ((process.env.TYPEROLL_E2E_TARGET ?? 'local') !== 'local') test.skip(true, 'Synthetic fixture only supports local execution'); });

async function fits(page: Page) {
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `at ${width}px`).toBe(true);
  }
  await page.setViewportSize({ width: 390, height: 844 });
}

test('an owner reads what moves on a page, proposes the move with the domain and lands on its own page', async ({ page }) => {
  const source = await e2eStore.read(CORE_SITE);
  await e2eStore.set(`organizations/${org}/sites/${site}`, { ...source, name: 'Moving site', slug: site, publishing_mode: 'customer_git', domain: 'moving.example', domain_status: 'live' });
  await e2eStore.set(`organizations/${org}/sites/${site}/publishing/domains`, { revision: 'r1', desired: { website_host: 'moving.example', media_host: null, media_path_prefix: '' }, active: { website_host: 'moving.example', media_host: null, media_path_prefix: '' }, media_aliases: [], dns_mode: 'automatic', state: 'live' });
  await e2eStore.set(`organizations/${receiver}`, { name: 'Receiving company' });
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, `/app/sites/${site}/settings?section=advanced`);
  await page.getByRole('link', { name: 'Move the site together with moving.example' }).click();
  await expect(page).toHaveURL(new RegExp(`/app/sites/${site}/move$`));
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Move Moving site to another Organization');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.getByLabel('Receiving Organization').fill('no-such-organization-e2e');
  await expect(page.getByLabel(/Move moving\.example too/)).toBeChecked();
  await page.getByRole('button', { name: 'Show what moves' }).click();
  // Whether an Organization the owner does not work in exists is not said before the move is sent.
  await expect(page.getByRole('heading', { name: 'Resolve first' })).toHaveCount(0);
  await page.getByLabel('I approve this as an owner.').check();
  await page.getByRole('button', { name: 'Send to the receiver' }).click();
  await expect(page.getByRole('alert')).toContainText('There is no Organization "no-such-organization-e2e"');
  await expect(page).toHaveURL(new RegExp(`/app/sites/${site}/move$`));

  // A changed choice needs a new inventory: what is approved is what was shown.
  await page.getByLabel('Receiving Organization').fill(receiver);
  await expect(page.getByRole('heading', { name: 'Review' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Show what moves' }).click();
  await expect(page.getByText('The live domain moving.example moves first.')).toBeVisible();
  await fits(page);
  const send = page.getByRole('button', { name: 'Send to the receiver' });
  await expect(send).toBeDisabled();
  await page.getByLabel('I approve this as an owner.').check();
  await send.click();
  await expect(page).toHaveURL(/\/app\/settings\/transfers\/[0-9a-f-]{36}$/);
  await expect(page.locator('[data-site-move-summary]')).toHaveText('Waiting for Receiving company to accept.');
  await fits(page);

  // The list links to the page and offers no second way to act on it.
  await page.getByRole('link', { name: 'Site transfers', exact: true }).last().click();
  const row = page.locator('[data-transfer-row]').filter({ hasText: 'Moving site' });
  await expect(row.getByRole('link', { name: 'Open the move' })).toBeVisible();
  await row.getByRole('link', { name: 'Open the move' }).click();
  await page.getByText('Stop or go back').click();
  await page.getByLabel('End this. The site and its domain stay with the sender.').check();
  await page.getByRole('button', { name: 'Cancel the transfer' }).click();
  await expect(page.locator('[data-site-move-summary]')).toHaveText('The transfer ended. The site and its domain stayed where they were.');
});

const inventory = { moves: [{ kind: 'content', message: 'Pages move with the site.' }], stays: [], revoked: [], needs_reconnect: [], blockers: [], digest: 'sha256:1' };
const transfer = (extra: Record<string, unknown> = {}) => ({ id: transferId, status: 'executing', direction: 'outgoing', digest: 'sha256:1', inventory, expires_at: '2027-01-05T00:00:00Z', source: { site_id: site, site_name: 'Moving site', organization_id: org },
  target: { organization_name: 'Receiving company', site_id: site }, execution: { step: 'move_domain', notes: [], waiting: null }, cancellable: true, cancel_requested: null, cleanup: null, domain: {}, ...extra });
const zone = { name: 'moving.example', target_name_servers: ['cat.ns.cloudflare.com', 'dan.ns.cloudflare.com'], plan: null, applied: null, registrar: { registrar: 'cloudflare' } };
const plan = { digest: 'p1', warnings: [], missing: ['MX moving.example → mx.mail.example', 'TXT moving.example → v=DKIM1'], manual: [{ item: 'Email Routing', reason: 'Enable it in the new zone.' }],
  items: [{ action: 'switch', record: { type: 'CNAME', name: 'moving.example', content: 'typeroll-aaaaaaaaaaaaaaaaaaaaaaaa.pages.dev', proxied: true } }, { action: 'copy', record: { type: 'TXT', name: 'moving.example', content: `v=DKIM1; p=${'A'.repeat(200)}` } }] };
const migration = (extra: Record<string, unknown> = {}) => ({ state: 'ready', mode: 'zone_moves', error: null, warnings: [], leftovers: [], source: { website_host: 'moving.example' }, copy: { unique: 4, cursor: 4 }, zone, activation_gap: [], proof: null, ...extra });
const gap = [{ code: 'validate_pages_domain', hosts: ['moving.example'], message: 'Expect a possible short interruption.' }, { code: 'edge_certificate', hosts: ['www.moving.example'], message: 'www.moving.example has no certificate until Cloudflare issues one.' }];
const owner = { your_roles: { sender_owner: true, receiver_manager: true } };

test('each step of the move has one action, names what visitors may meet and asks before it changes the live site', async ({ page }) => {
  let view: Record<string, unknown> = { migration: migration(), next_action: 'create_zone', next_step: 'create_zone', decided_by: 'receiver_manager', you_decide: false, your_roles: { sender_owner: true, receiver_manager: false }, transfer: transfer() };
  const posts: Array<Record<string, unknown>> = [];
  const answers: Record<string, Record<string, unknown>> = {};
  await page.route(`**/api/orgs/*/site-transfers/${transferId}/domain**`, async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      posts.push(body);
      view = answers[String(body.action)] ?? view;
    }
    await route.fulfill({ json: view });
  });
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, `/app/settings/transfers/${transferId}`);
  const now = page.getByLabel('Now'), summary = page.locator('[data-site-move-summary]');

  // Someone else decides: no button, and who does.
  await expect(now.getByText('An owner or administrator of Receiving company decides this step.')).toBeVisible();
  await expect(now.getByRole('button')).toHaveCount(0);

  view = { ...view, you_decide: true, ...owner };
  await page.reload();
  answers.create_zone = { ...view, next_action: 'review_dns' };
  await now.getByRole('button', { name: 'Add the domain' }).click();
  answers.review_dns = { ...view, next_action: 'apply_dns', migration: migration({ zone: { ...zone, plan } }) };
  await now.getByRole('button', { name: 'Read the DNS records' }).click();
  await expect(page.getByLabel('DNS records').getByText('Points at the new hosting')).toBeVisible();
  await fits(page);
  await expect(now.getByText('The new zone lacks 2 records.')).toBeVisible();
  await expect(now.getByRole('button', { name: 'Copy the records' })).toBeDisabled();
  await now.getByLabel('I take care of this.').check();
  const ready = { ...view, next_action: 'approve', decided_by: 'sender_owner', migration: migration({ zone: { ...zone, plan, applied: {} }, activation_gap: gap }) };
  answers.apply_dns = ready;
  await now.getByRole('button', { name: 'Copy the records' }).click();

  await expect(summary).toHaveText('Everything is ready. Approve moving moving.example.');
  await expect(now.getByText('www.moving.example has no certificate until Cloudflare issues one.')).toBeVisible();
  await expect(now.getByText('Treat this step as final.')).toBeVisible();
  const approve = now.getByRole('button', { name: 'Approve the move' });
  await now.getByLabel('I approve this change to the live site.').check();
  await expect(approve).toBeDisabled();
  await now.getByLabel('I accept this.').check();
  answers.approve = { ...ready, next_action: 'expect_activation', decided_by: 'either_manager', migration: migration({ state: 'armed', zone: { ...zone, plan, applied: {} }, activation_gap: gap }), pending_zone_expires_at: '2027-01-20T00:00:00Z', rollback_available: true };
  await fits(page);
  await approve.click();
  await expect(now.getByText('accept it under Domain Registration → Manage domains within 5 days')).toBeVisible();
  await expect(now.getByText('Cloudflare deletes the prepared zone on 20 Jan 2027')).toBeVisible();
  await expect(page.getByRole('listitem').filter({ hasText: 'Move the domain' })).toHaveAttribute('aria-current', 'step');

  const proven = { ...ready, next_action: 'hand_over', migration: migration({ state: 'proven', zone: { ...zone, plan, applied: {} }, proof: { ok: true, items: [{ id: 'dns', ok: true, required: true, message: 'DNS sends moving.example to the new project.' }] } }), rollback_available: true };
  answers.expect_activation = proven;
  await now.getByRole('button', { name: 'The move is accepted' }).click();
  await expect(summary).toHaveText('moving.example is served by the new account. Hand the site over when you are ready.');
  await expect(page.getByText('Cancel the transfer')).toHaveCount(0);
  await expect(now.getByRole('button', { name: 'Hand over the site' })).toBeDisabled();
  await now.getByLabel('I approve handing over the site.').check();
  answers.hand_over = { ...proven, next_action: 'wait', next_step: 'Moving.', transfer: transfer({ status: 'completed', direction: 'incoming', execution: { step: 'done', notes: [], waiting: null }, cancellable: false, cleanup: { serving_released: null } }) };
  await now.getByRole('button', { name: 'Hand over the site' }).click();
  await expect(summary).toHaveText('The site is yours. Publish it once, so nothing depends on the sender any more.');
  await expect(now.getByRole('link', { name: 'Open the site' })).toBeVisible();
  await fits(page);

  expect(posts).toEqual([
    { action: 'create_zone' }, { action: 'review_dns' }, { action: 'apply_dns', plan_digest: 'p1', acknowledge_manual_items: true },
    { action: 'approve', confirm_live_domains: true, accept_activation_gap: true }, { action: 'expect_activation' }, { action: 'hand_over', confirm_live_domains: true },
  ]);
});

test('the receiver chooses its hosting, reads what is missing and accepts on the page; a refused step says why', async ({ page }) => {
  const pending = transfer({ status: 'pending', direction: 'incoming', execution: null, cancellable: false });
  let ready = false;
  let accepted: Record<string, unknown> | null = null;
  await page.route(`**/api/orgs/*/site-transfers/${transferId}/domain**`, route => route.fulfill({ json: { migration: null, next_action: ready ? 'accept' : 'resolve_blockers', next_step: 'x', decided_by: 'receiver_manager', you_decide: true, transfer: pending,
    ...(route.request().url().includes('hosting_group_id=') ? { check: { ready, mode: 'zone_moves', blockers: ready ? [] : [{ code: 'target_connection_required', message: 'Connect Cloudflare for Hosting Group Default first.' }], warnings: [], steps: ['Typeroll copies the live site.'] } } : {}) } }));
  await page.route(`**/api/orgs/*/site-transfers/${transferId}`, route => route.fulfill({ json: { requirements: { site_id: site, site_id_available: false, suggested_site_id: `${site}-2`, hosting_groups: [{ id: 'default', name: 'Default' }, { id: 'group-b', name: 'Shops' }] } } }));
  await page.route(`**/api/orgs/*/site-transfers/${transferId}/accept`, route => { accepted = route.request().postDataJSON() as Record<string, unknown>; return route.fulfill({ status: 409, json: { error: 'The site changed since the transfer was proposed.', code: 'site_transfer_inventory_changed' } }); });
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, `/app/settings/transfers/${transferId}`);
  const now = page.getByLabel('Now');
  await expect(now.getByRole('listitem')).toHaveText('Connect Cloudflare for Hosting Group Default first.');
  await expect(now.getByRole('button', { name: 'Accept and start' })).toHaveCount(0);
  await fits(page);
  ready = true;
  await now.getByRole('button', { name: 'Check again' }).click();
  await now.getByLabel('Hosting Group').selectOption('group-b');
  await expect(now.getByLabel(/Site id here/)).toHaveValue(`${site}-2`);
  await now.getByLabel('I have read what moves and accept it for Receiving company.').check();
  await now.getByRole('button', { name: 'Accept and start' }).click();
  await expect(now.getByRole('alert')).toHaveText('The site changed since the transfer was proposed.');
  expect(accepted).toEqual({ confirm_digest: 'sha256:1', hosting_group_id: 'group-b', new_site_id: `${site}-2` });
});

test('a site with a media host of its own: the receiver chooses whether the whole domain moves, and what stays behind is accepted by name', async ({ page }) => {
  const host = 'media.moving.example', website = 'shop.moving.example', stays = `${host} stays with the sender, because the zone does not move. Images and live lists keep answering there.`;
  let accepted: Record<string, unknown> | null = null;
  const posts: Array<Record<string, unknown>> = [];
  await page.route(`**/api/orgs/*/site-transfers/${transferId}/domain**`, route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'POST') posts.push(route.request().postDataJSON() as Record<string, unknown>);
    if (accepted) return route.fulfill({ json: { migration: migration({ mode: 'dns_switch', zone: null, source: { website_host: website }, activation_gap: [{ code: 'media_host_stays', hosts: [host], message: stays }] }), next_action: 'approve', next_step: 'x', decided_by: 'sender_owner', you_decide: true, ...owner, transfer: transfer() } });
    const mode = url.searchParams.get('domain_mode') ?? 'zone_moves';
    return route.fulfill({ json: { migration: null, next_action: 'accept', next_step: 'x', decided_by: 'receiver_manager', you_decide: true, transfer: transfer({ status: 'pending', direction: 'incoming', execution: null, cancellable: false }),
      ...(url.searchParams.has('hosting_group_id') ? { check: { ready: true, mode, modes: { zone_moves: true, dns_switch: true }, media_hosts: { hosts: [host], move: mode === 'zone_moves' }, zone: { name: 'moving.example' }, source: { website_host: website }, blockers: [],
        warnings: mode === 'dns_switch' ? [{ code: 'media_host_stays', message: stays }] : [], steps: ['Typeroll copies the live site.'] } } : {}) } });
  });
  await page.route(`**/api/orgs/*/site-transfers/${transferId}`, route => route.fulfill({ json: { requirements: { site_id: site, site_id_available: true, hosting_groups: [{ id: 'default', name: 'Default' }] } } }));
  await page.route(`**/api/orgs/*/site-transfers/${transferId}/accept`, route => { accepted = route.request().postDataJSON() as Record<string, unknown>; return route.fulfill({ json: {} }); });
  await authenticatePersona(page, 'owner');
  await page.setViewportSize({ width: 390, height: 844 });
  await gotoReady(page, `/app/settings/transfers/${transferId}`);
  const now = page.getByLabel('Now');
  await expect(now.getByLabel(`The whole domain. ${host} keeps working.`)).toBeChecked();
  await expect(now.getByText(stays)).toHaveCount(0);
  const agree = now.getByLabel('I have read what moves and accept it for Receiving company.');
  await agree.check();
  // Another choice is another thing to accept.
  await now.getByLabel(`Only ${website}. ${host} stays with the sender.`).check();
  await expect(now.getByText(stays)).toBeVisible();
  await expect(agree).not.toBeChecked();
  await fits(page);
  await agree.check();
  await now.getByRole('button', { name: 'Accept and start' }).click();
  await expect(page.locator('[data-site-move-summary]')).toHaveText(`The copy is ready. Approve switching ${website} to it.`);
  expect(accepted).toEqual({ confirm_digest: 'sha256:1', hosting_group_id: 'default', domain_mode: 'dns_switch' });
  await expect(now.getByText(stays)).toBeVisible();
  await now.getByLabel('I approve this change to the live site.').check();
  await expect(now.getByRole('button', { name: 'Approve the switch' })).toBeDisabled();
  await now.getByLabel(/^I accept this\./).check();
  await fits(page);
  await now.getByRole('button', { name: 'Approve the switch' }).click();
  await expect.poll(() => posts).toEqual([{ action: 'approve', confirm_live_domains: true, accept_validation_window: true, accept_activation_gap: true }]);
});
