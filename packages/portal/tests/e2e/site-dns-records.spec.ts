import { test, expect, type Page } from '@playwright/test';
import type { SiteDnsAuditView, SiteDnsRecord, SiteDnsStatus } from '@typeroll/shared';
import { authenticatePersona } from './helpers/auth';
import { answerConfirmation, confirmation } from './helpers/confirm';
import { gotoReady } from './helpers/ready';
import { PORTAL_ORIGIN as origin } from './helpers/store';

// The site DNS records page (components/SiteDnsRecords.tsx). The page itself
// checks the DNS actor on the server (owner: manage; site_editor: a site
// member with `dns`, edit); every /api/sites/{siteId}/dns call is answered
// here, so no Cloudflare zone is needed.
const site = 'e2e-core-site';
const zone = 'example.com';
const dnsPage = `/app/sites/${site}/settings/dns`;
const DNS_API = new RegExp(`/api/sites/${site}/dns(?:[/?]|$)`);

const hex = (n: number) => n.toString(16).padStart(32, '0');

function record(partial: Partial<SiteDnsRecord> & Pick<SiteDnsRecord, 'type' | 'name' | 'content'>): SiteDnsRecord {
  const fqdn = partial.name === '@' ? zone : `${partial.name}.${zone}`;
  return {
    id: hex(1), fqdn, priority: null, data: null, ttl: 1, proxied: false, proxiable: ['A', 'AAAA', 'CNAME'].includes(partial.type),
    comment: null, protection: null, editable: true, version: 'v1', modified_on: '2026-12-01T10:00:00Z', ...partial,
  };
}

const RECORDS = (): SiteDnsRecord[] => [
  record({ id: hex(1), type: 'A', name: 'www', content: '203.0.113.10', proxied: true, version: 'v-www' }),
  record({ id: hex(2), type: 'MX', name: '@', content: 'mx1.old.net', priority: 10, version: 'v-mx', comment: 'Mail provider' }),
  record({ id: hex(3), type: 'TXT', name: '@', content: 'v=spf1 include:_spf.example.net ~all', editable: false,
    protection: { kind: 'organization', reason: 'The SPF record is managed by your organization.', rule_id: 'rule-spf' } }),
  record({ id: hex(4), type: 'CNAME', name: 'shop', content: 'shop.pages.dev', proxied: true, editable: false,
    protection: { kind: 'typeroll', reason: 'The website is published at this address.' } }),
  record({ id: hex(5), type: 'NS', name: '@', content: 'ada.ns.cloudflare.com', editable: false, proxiable: false,
    protection: { kind: 'unsupported', reason: 'NS records are shown for reference and cannot be changed here.' } }),
  record({ id: hex(6), type: 'CAA', name: '@', content: '0 issue "letsencrypt.org"', data: { flags: 0, tag: 'issue', value: 'letsencrypt.org' },
    protection: { kind: 'admin_only', reason: 'CAA records decide who may issue certificates for the domain. Organization owners and administrators change them.' } }),
];

const QUOTA = { plan: 'free' as const, used: 12, limit: 200, source: 'cloudflare' as const, level: 'ok' as const, reserve: 5 };

function availableStatus(overrides: Partial<SiteDnsStatus> = {}): SiteDnsStatus {
  return {
    state: 'available', message: 'DNS records for this domain are managed here.', action: null, enabled: true, access: 'manage',
    website_host: `shop.${zone}`, zone: { name: zone, status: 'active', plan: 'free', name_servers: ['ada.ns.cloudflare.com'] },
    scope: 'zone', scope_host: null, quota: QUOTA, settings_revision: 'rev-1',
    rules: [], organization_rules: [{ id: 'org-rule', name: '_dmarc', types: ['TXT'], reason: 'The DMARC policy is managed by your organization.', created_at: '2026-11-01T00:00:00Z', created_by: 'owner' }],
    enabled_at: '2026-11-01T00:00:00Z', enabled_by: 'owner', ...overrides,
  };
}

const AUDIT: SiteDnsAuditView[] = [{
  id: '0002', action: 'record_updated', result: 'applied', code: null, via: 'portal', record_id: hex(1),
  actor: { kind: 'org_member', id: 'owner', email: 'owner@e2e.typeroll.local' },
  before: { type: 'A', name: `www.${zone}`, content: '203.0.113.1', ttl: 1, proxied: true, comment: null },
  after: { type: 'A', name: `www.${zone}`, content: '203.0.113.10', ttl: 1, proxied: true, comment: null },
  reason: null, at: '2026-12-01T10:00:00Z',
}, {
  id: '0001', action: 'record_created', result: 'refused', code: 'dns_record_protected', via: 'api', record_id: null,
  actor: { kind: 'site_member', id: 'someone', email: 'helper@example.org' },
  before: null, after: { type: 'TXT', name: zone, content: 'v=spf1 -all' }, reason: null, at: '2026-11-30T09:00:00Z',
}];

interface Call { method: string; path: string; search: URLSearchParams; body: Record<string, unknown> | null }
type Reply = { status?: number; json: unknown; headers?: Record<string, string> };

interface DnsMock {
  status: SiteDnsStatus;
  records: SiteDnsRecord[];
  calls: Call[];
  /** Answer a call differently; return undefined for the default answer. */
  override?: (call: Call) => Reply | undefined;
}

/** Answers every /api/sites/{site}/dns call from mutable state and records the requests. */
async function mockDns(page: Page, status: SiteDnsStatus, records: SiteDnsRecord[] = RECORDS()): Promise<DnsMock> {
  const mock: DnsMock = { status, records, calls: [] };
  await page.route(DNS_API, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.slice(`/api/sites/${site}/dns`.length) || '/';
    const raw = request.postData();
    const call: Call = { method: request.method(), path, search: url.searchParams, body: raw ? JSON.parse(raw) as Record<string, unknown> : null };
    mock.calls.push(call);
    const custom = mock.override?.(call);
    if (custom) return route.fulfill({ status: custom.status ?? 200, json: custom.json, headers: custom.headers });
    const recordMatch = /^\/records\/([0-9a-f]{32})$/.exec(path);
    if (path === '/' && call.method === 'GET') return route.fulfill({ json: mock.status });
    if (path === '/records' && call.method === 'GET') {
      return route.fulfill({ json: { records: mock.records, quota: mock.status.quota, zone, scope: mock.status.scope, scope_host: mock.status.scope_host } });
    }
    if (path === '/audit') return route.fulfill({ json: { entries: AUDIT } });
    if (path === '/access') {
      return route.fulfill({ json: { people: [
        { user_id: 'owner', email: 'owner@e2e.typeroll.local', display_name: 'E2E owner', level: 'manage', source: 'organization_role', role: 'owner', since: '2026-01-01T00:00:00Z' },
        { user_id: 'typeroll-e2e-site-editor', email: 'site_editor@e2e.typeroll.local', display_name: null, level: 'edit', source: 'site_member', role: 'editor', since: '2026-11-01T00:00:00Z' },
      ] } });
    }
    if (path === '/records' && call.method === 'POST') {
      const body = call.body ?? {};
      const created = record({ id: hex(99), type: String(body.type), name: String(body.name), content: String(body.content ?? ''), priority: typeof body.priority === 'number' ? body.priority : null, version: 'v-new' });
      mock.records = [...mock.records, created];
      return route.fulfill({ status: 201, json: { record: created, previous: null } });
    }
    if (recordMatch && call.method === 'PATCH') {
      const before = mock.records.find(item => item.id === recordMatch[1])!;
      const after = { ...before, content: String(call.body?.content ?? before.content), version: 'v-saved' };
      mock.records = mock.records.map(item => item.id === before.id ? after : item);
      return route.fulfill({ json: { record: after, previous: { id: before.id, type: before.type, name: before.fqdn, content: before.content, ttl: before.ttl, proxied: before.proxied, comment: before.comment } } });
    }
    if (recordMatch && call.method === 'DELETE') {
      const before = mock.records.find(item => item.id === recordMatch[1])!;
      mock.records = mock.records.filter(item => item.id !== before.id);
      return route.fulfill({ json: { record: null, previous: { id: before.id, type: before.type, name: before.fqdn, content: before.content, ttl: before.ttl, proxied: before.proxied, ...(before.priority !== null ? { priority: before.priority } : {}), comment: before.comment } } });
    }
    return route.fulfill({ status: 404, json: { error: `Unexpected ${call.method} ${path}`, code: 'not_found' } });
  });
  return mock;
}

/** The form on the pages that add and change a record. */
const form = (page: Page) => page.locator('[data-dns-record-page]');
const group = (page: Page, id: 'yours' | 'typeroll' | 'organization') => page.locator(`[data-dns-group="${id}"]`);
const row = (page: Page, id: string) => page.locator(`[data-dns-record="${id}"]`);

test('groups records and keeps protected records read-only', async ({ page }) => {
  await mockDns(page, availableStatus());
  await authenticatePersona(page, 'owner');
  await gotoReady(page, `/app/sites/${site}/settings?section=publishing`);
  await page.getByRole('link', { name: 'Open DNS records →' }).click();
  await expect(page).toHaveURL(`${origin}${dnsPage}`);

  await expect(page.getByRole('heading', { name: zone, exact: true })).toBeVisible();
  await expect(page.getByText('12 of 200 records used')).toBeVisible();

  const yours = group(page, 'yours');
  await expect(yours.getByRole('heading', { name: /Your records/ })).toBeVisible();
  await expect(row(page, hex(1))).toContainText('203.0.113.10');
  await expect(row(page, hex(1))).toContainText('Proxied');
  await expect(row(page, hex(2))).toContainText('Priority 10 · mx1.old.net');
  await expect(row(page, hex(2))).toContainText('Mail provider');
  // CAA is editable for owners and administrators.
  await expect(yours.locator(`[data-dns-record="${hex(6)}"]`)).toContainText('issue “letsencrypt.org”');
  await expect(yours.getByRole('link', { name: 'Edit CAA @' })).toBeVisible();

  const typeroll = group(page, 'typeroll');
  await expect(typeroll).toContainText('The website is published at this address.');
  await expect(typeroll).toContainText('NS records are shown for reference');
  await expect(typeroll.getByRole('button', { name: /^(Delete|Pin) / })).toHaveCount(0);
  await expect(typeroll.getByRole('link', { name: /^Edit / })).toHaveCount(0);

  const organization = group(page, 'organization');
  await expect(organization).toContainText('The SPF record is managed by your organization.');
  await expect(organization.getByRole('button', { name: /^Delete / })).toHaveCount(0);
  await expect(organization.getByRole('link', { name: /^Edit / })).toHaveCount(0);

  // Organization settings for owners: organization-wide rules read-only, who has access.
  const settings = page.locator('[data-dns-organization-settings]');
  await expect(settings.locator('[data-dns-organization-rules]')).toContainText('The DMARC policy is managed by your organization.');
  await expect(settings.locator('[data-dns-access]')).toContainText('site_editor@e2e.typeroll.local');

  const log = page.locator('[data-dns-log]');
  await expect(log.locator('[data-dns-log-entry]').first()).toContainText('Changed a record');
  await expect(log.locator('[data-dns-log-entry]').first()).toContainText(`A www.${zone} 203.0.113.1`);
  await expect(log.locator('[data-dns-log-entry]').nth(1)).toContainText('Refused · dns_record_protected');
  await expect(log.locator('[data-dns-log-entry]').nth(1)).toContainText('helper@example.org');
});

test('adds an MX record and shows a field error from the server on the field', async ({ page }) => {
  const mock = await mockDns(page, availableStatus());
  let refuse = true;
  mock.override = call => {
    if (call.method !== 'POST' || !refuse) return undefined;
    refuse = false;
    return { status: 400, json: { error: 'Enter a valid host name, for example mail.example.com, without https:// or a path.', code: 'dns_record_invalid', details: { field: 'content' } } };
  };
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  await page.getByRole('link', { name: 'Add record' }).click();
  await expect(page).toHaveURL(`${origin}${dnsPage}/new`);
  const dialog = form(page);
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Type').selectOption('MX');
  await dialog.getByLabel('Name').fill('mail');
  await expect(dialog.getByText(`.${zone}`)).toBeVisible();
  await dialog.getByLabel('Priority').fill('20');
  await dialog.getByLabel('Mail server').fill('https://mx2.example.net');
  await dialog.getByRole('button', { name: 'Add record' }).click();
  await expect(dialog.getByLabel('Mail server')).toHaveAttribute('aria-invalid', 'true');
  await expect(dialog.getByText('Enter a valid host name', { exact: false })).toBeVisible();

  await dialog.getByLabel('Mail server').fill('mx2.example.net');
  await dialog.getByRole('button', { name: 'Add record' }).click();
  await expect(dialog).toHaveCount(0);
  const posts = mock.calls.filter(call => call.method === 'POST');
  expect(posts).toHaveLength(2);
  expect(posts[1].body).toEqual({ type: 'MX', name: 'mail', ttl: 1, content: 'mx2.example.net', priority: 20 });
  await expect(page.getByRole('status').filter({ hasText: 'Added MX record mail.' })).toBeVisible();
  await expect(row(page, hex(99))).toContainText('Priority 20 · mx2.example.net');
});

test('a changed record is not overwritten silently: the current value is shown', async ({ page }) => {
  const mock = await mockDns(page, availableStatus());
  const current = record({ id: hex(1), type: 'A', name: 'www', content: '203.0.113.99', proxied: true, version: 'v-current' });
  let conflict = true;
  mock.override = call => {
    if (call.method !== 'PATCH' || !conflict) return undefined;
    conflict = false;
    mock.records = mock.records.map(item => item.id === current.id ? current : item);
    return { status: 409, json: { error: 'Someone changed this record after you loaded it. Review the current value and try again.', code: 'dns_record_version_conflict', details: { current } } };
  };
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  await page.getByRole('link', { name: 'Edit A www' }).click();
  await expect(page).toHaveURL(`${origin}${dnsPage}/${hex(1)}`);
  // The address stands on its own: a reload opens the same record.
  await page.reload();
  const dialog = form(page);
  await expect(dialog.getByLabel('Type')).toBeDisabled();
  await dialog.getByLabel('IPv4 address').fill('203.0.113.20');
  await dialog.getByRole('button', { name: 'Save record' }).click();

  const alert = dialog.locator('[data-dns-conflict]');
  await expect(alert).toContainText('Someone changed this record after you opened it.');
  await expect(alert).toContainText('203.0.113.99');
  const patches = () => mock.calls.filter(call => call.method === 'PATCH');
  expect(patches()[0].body).toMatchObject({ record_version: 'v-www', type: 'A', name: 'www', content: '203.0.113.20', proxied: true });

  // Saving again is a deliberate replacement of the current version.
  await dialog.getByRole('button', { name: 'Save record' }).click();
  await expect(page).toHaveURL(`${origin}${dnsPage}`);
  expect(patches()[1].body).toMatchObject({ record_version: 'v-current', content: '203.0.113.20' });
  await expect(page.locator('[data-dns-undo]')).toContainText(`Previous value: A www.${zone} 203.0.113.99`);
});

test('deletes after confirmation and Restore only pre-fills the form', async ({ page }) => {
  const mock = await mockDns(page, availableStatus());
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  await page.getByRole('button', { name: 'Delete MX @' }).click();
  const confirm = page.getByRole('dialog', { name: 'Delete this record?' });
  await expect(confirm).toContainText('MX');
  await expect(confirm).toContainText(zone);
  await expect(confirm).toContainText('Priority 10 · mx1.old.net');
  await confirm.getByRole('button', { name: 'Delete record' }).click();
  await expect(confirm).toHaveCount(0);

  const deletes = mock.calls.filter(call => call.method === 'DELETE');
  expect(deletes).toHaveLength(1);
  expect(deletes[0].path).toBe(`/records/${hex(2)}`);
  expect(deletes[0].search.get('record_version')).toBe('v-mx');
  await expect(row(page, hex(2))).toHaveCount(0);

  const undo = page.locator('[data-dns-undo]');
  await expect(undo).toContainText(`Record deleted. Previous value: MX ${zone} Priority 10 · mx1.old.net`);
  await undo.getByRole('link', { name: 'Restore' }).click();
  await expect(page).toHaveURL(`${origin}${dnsPage}/new?restore=1`);
  const restored = form(page);
  await expect(restored.getByLabel('Type')).toHaveValue('MX');
  await expect(restored.getByLabel('Name')).toHaveValue('@');
  await expect(restored.getByLabel('Priority')).toHaveValue('10');
  await expect(restored.getByLabel('Mail server')).toHaveValue('mx1.old.net');
  await expect(restored.getByLabel('Note (optional)')).toHaveValue('Mail provider');
  expect(mock.calls.filter(call => call.method === 'POST')).toHaveLength(0);
  await restored.getByRole('link', { name: 'Cancel' }).click();
  await expect(page).toHaveURL(`${origin}${dnsPage}`);
  expect(mock.calls.filter(call => call.method === 'POST')).toHaveLength(0);
});

test('warns in words when the domain is close to its record limit', async ({ page }) => {
  await mockDns(page, availableStatus({ quota: { ...QUOTA, used: 165, level: 'warning' } }));
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  const quota = page.locator('[data-dns-quota="warning"]');
  await expect(quota).toContainText('165 of 200 records used');
  await expect(quota).toContainText('The domain is close to its record limit.');
  await expect(quota.getByRole('meter')).toHaveAttribute('aria-valuenow', '165');
});

test('a domain managed elsewhere shows the explanation and no records', async ({ page }) => {
  const mock = await mockDns(page, availableStatus({
    state: 'dns_external', enabled: true, zone: null, quota: null,
    message: 'example.com is not in a Cloudflare account your organization connected, so its DNS is managed elsewhere.',
    action: 'Change the records where the domain’s DNS is hosted, or ask your organization to connect that Cloudflare account.',
  }));
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  const card = page.locator('[data-dns-unavailable]');
  await expect(card).toContainText('its DNS is managed elsewhere');
  await expect(card).toContainText('ask your organization to connect that Cloudflare account');
  await expect(page.locator('[data-dns-record]')).toHaveCount(0);
  await expect(page.locator('[data-dns-group]')).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Add record' })).toHaveCount(0);
  expect(mock.calls.some(call => call.path === '/records')).toBe(false);
});

test('an organization administrator turns DNS management on for the scope shown', async ({ page }) => {
  const mock = await mockDns(page, availableStatus({
    state: 'dns_not_enabled', enabled: false, quota: null, settings_revision: null, scope: 'subtree', scope_host: `shop.${zone}`,
    message: 'DNS records for this site are not managed in Typeroll yet.',
    action: 'An owner or administrator of the organization can turn on DNS management for this site.',
  }));
  mock.override = call => {
    if (call.method !== 'PUT') return undefined;
    mock.status = availableStatus({ scope: 'subtree', scope_host: `shop.${zone}`, settings_revision: 'rev-2' });
    return { json: mock.status };
  };
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  const enable = page.locator('[data-dns-enable]');
  await expect(enable).toContainText(`this site manages shop.${zone} and the names below it`);
  await expect(page.locator('[data-dns-record]')).toHaveCount(0);
  await enable.getByRole('button', { name: 'Turn on DNS management' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'DNS management is turned on.' })).toBeVisible();
  const puts = mock.calls.filter(call => call.method === 'PUT');
  expect(puts).toHaveLength(1);
  expect(puts[0].path).toBe('/settings');
  expect(puts[0].body).toEqual({ revision: null, enabled: true, scope: 'subtree' });
  await expect(row(page, hex(1))).toBeVisible();
});

test('on a 375 px phone the records are stacked cards without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  const records = RECORDS();
  records.push(record({ id: hex(7), type: 'TXT', name: 'selector1._domainkey', version: 'v-dkim',
    content: `v=DKIM1; k=rsa; p=${'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA'.repeat(6)}` }));
  await mockDns(page, availableStatus(), records);
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  await expect(row(page, hex(7))).toBeVisible();
  const noOverflow = () => page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return root.scrollWidth <= root.clientWidth;
  });
  expect(await noOverflow()).toBe(true);
  // One column: type, name and value stack inside the card.
  const columns = await row(page, hex(1)).evaluate(element => getComputedStyle(element).gridTemplateColumns.split(' ').length);
  expect(columns).toBe(1);
  const box = await row(page, hex(7)).boundingBox();
  expect(box!.x + box!.width).toBeLessThanOrEqual(375);

  await page.getByRole('link', { name: 'Add record' }).click();
  const dialog = form(page);
  await dialog.getByLabel('Type').selectOption('SRV');
  const dialogBox = await dialog.boundingBox();
  expect(dialogBox!.x).toBeGreaterThanOrEqual(0);
  expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(375);
  expect(await noOverflow()).toBe(true);
});

test('on a 390 px phone a site member reads, adds and edits records without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const records = RECORDS().map(item => item.type === 'CAA' ? { ...item, editable: false } : item);
  records.push(record({ id: hex(8), type: 'TXT', name: '_dmarc', version: 'v-dmarc',
    content: `v=DMARC1; p=quarantine; rua=mailto:${'dmarc-reports'.repeat(4)}@example.com; ruf=mailto:forensics@example.com; fo=1` }));
  await mockDns(page, availableStatus({ access: 'edit' }), records);
  await authenticatePersona(page, 'site_editor');
  await gotoReady(page, dnsPage);
  await expect(row(page, hex(8))).toBeVisible();
  const fits = () => page.evaluate(() => {
    const root = document.scrollingElement ?? document.documentElement;
    return root.scrollWidth <= root.clientWidth;
  });
  expect(await fits()).toBe(true);
  for (const id of [hex(1), hex(8)]) {
    const box = await row(page, id).boundingBox();
    expect(box!.x).toBeGreaterThanOrEqual(0);
    expect(box!.x + box!.width).toBeLessThanOrEqual(390);
  }
  await expect(page.locator('.dns-quota')).toBeVisible();
  await page.getByRole('link', { name: 'Edit A www' }).click();
  const edit = form(page);
  await expect(edit).toBeVisible();
  const editBox = await edit.boundingBox();
  expect(editBox!.x).toBeGreaterThanOrEqual(0);
  expect(editBox!.x + editBox!.width).toBeLessThanOrEqual(390);
  expect(await fits()).toBe(true);
  await edit.getByRole('link', { name: 'Cancel' }).click();
  await expect(edit).toBeHidden();
  await page.getByRole('link', { name: 'Add record' }).click();
  const add = form(page);
  await add.getByLabel('Type').selectOption('MX');
  const addBox = await add.boundingBox();
  expect(addBox!.x + addBox!.width).toBeLessThanOrEqual(390);
  expect(await fits()).toBe(true);
});

test('organization owners edit the default protection rules on Account → Site DNS', async ({ page }) => {
  let protection = { revision: 'org-rev-1', rules: [] as Array<Record<string, unknown>>, updated_at: null as string | null, updated_by: null as string | null };
  const puts: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/orgs\/[^/]+\/dns$/, async route => {
    const request = route.request();
    if (request.method() === 'PUT') {
      const body = request.postDataJSON() as Record<string, unknown>;
      puts.push(body);
      const preset = [
        { id: 'p1', name: '@', types: ['MX'], reason: 'E-mail is managed by your organization.' },
        { id: 'p2', name: '@', types: ['TXT'], content_prefix: 'v=spf1', reason: 'E-mail is managed by your organization.' },
        { id: 'p3', name: '*._domainkey', reason: 'E-mail is managed by your organization.' },
        { id: 'p4', name: '_dmarc', types: ['TXT'], reason: 'E-mail is managed by your organization.' },
      ];
      const rules = body.apply_preset === 'email' ? [...protection.rules, ...preset]
        : (body.rules as Array<Record<string, unknown>>).map((rule, index) => ({ id: rule.id ?? `r${index}`, ...rule }));
      protection = { revision: `org-rev-${puts.length + 1}`, rules, updated_at: '2026-12-10T10:00:00Z', updated_by: 'owner' };
      return route.fulfill({ json: protection });
    }
    return route.fulfill({ json: {
      sites: [{ site_id: site, site_name: 'Core site', enabled: true, zone_name: zone, scope: 'zone', last_state: 'available',
        last_quota: QUOTA, last_checked_at: null, last_change_at: '2026-12-01T10:00:00Z', people_with_dns: 2 }],
      protection,
    } });
  });
  await authenticatePersona(page, 'owner');
  await gotoReady(page, '/app/settings/dns');
  await expect(page.locator(`[data-org-dns-site="${site}"]`)).toContainText('12 of 200 records');
  await page.locator('[data-org-dns-email-preset]').click();
  await expect(page.getByRole('status').filter({ hasText: 'E-mail records are protected on every site.' })).toBeVisible();
  expect(puts[0]).toEqual({ revision: 'org-rev-1', apply_preset: 'email' });
  await expect(page.locator('[data-org-dns-rules] li')).toHaveCount(4);
  await page.getByRole('textbox', { name: 'Name' }).fill('mail');
  await page.getByLabel('Reason people see').fill('Mail server');
  await page.getByRole('button', { name: 'Add rule' }).click();
  await expect(page.locator('[data-org-dns-rules] li')).toHaveCount(5);
  expect(puts[1]).toMatchObject({ revision: 'org-rev-2', rules: expect.arrayContaining([expect.objectContaining({ name: 'mail', reason: 'Mail server' })]) });
  await page.getByRole('button', { name: 'Remove rule mail' }).click();
  await expect(page.locator('[data-org-dns-rules] li')).toHaveCount(4);
  expect(puts[2]).toMatchObject({ revision: 'org-rev-3' });
});

test('Account → Site DNS is not for organization editors', async ({ page }) => {
  await authenticatePersona(page, 'editor');
  const response = await page.goto('/app/settings/dns');
  expect(response!.status()).toBe(403);
});

test('a site member with DNS access edits records but not CAA or the organization settings', async ({ page }) => {
  const records = RECORDS().map(item => item.type === 'CAA' ? { ...item, editable: false } : item);
  const mock = await mockDns(page, availableStatus({ access: 'edit' }), records);
  await authenticatePersona(page, 'site_editor');
  await gotoReady(page, `/app/sites/${site}/settings?section=publishing`);
  await expect(page.locator('[data-site-dns-card]')).toBeVisible();
  await gotoReady(page, dnsPage);
  await expect(page.getByRole('link', { name: 'Edit A www' })).toBeVisible();
  await expect(group(page, 'organization')).toContainText('Organization owners and administrators change them.');
  await expect(page.getByRole('link', { name: 'Edit CAA @' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Pin / })).toHaveCount(0);
  await expect(page.locator('[data-dns-organization-settings]')).toHaveCount(0);
  await page.getByRole('link', { name: 'Add record' }).click();
  const options = await form(page).getByLabel('Type').locator('option').allTextContents();
  expect(options.some(option => option.startsWith('CAA'))).toBe(false);
  expect(mock.calls.some(call => call.path === '/access')).toBe(false);
});

test('an organization member without the owner or administrator role is sent back to settings', async ({ page }) => {
  await authenticatePersona(page, 'editor');
  await gotoReady(page, `/app/sites/${site}/settings?section=publishing`);
  await expect(page.locator('[data-site-dns-card]')).toHaveCount(0);
  await page.goto(dnsPage);
  await expect(page).toHaveURL(`${origin}/app/sites/${site}/settings?section=publishing`);
});

test('pins a record with the reason people see, and turns DNS management off after a confirmation', async ({ page }) => {
  const mock = await mockDns(page, availableStatus());
  mock.override = call => call.method === 'PUT' ? { json: mock.status } : undefined;
  await authenticatePersona(page, 'owner');
  await gotoReady(page, dnsPage);
  await page.getByRole('button', { name: 'Pin A www' }).click();
  const reason = confirmation(page).getByLabel('Reason people see');
  await expect(reason).toBeFocused();
  await reason.fill('');
  await confirmation(page).getByRole('button', { name: 'Pin record' }).click();
  await expect(confirmation(page).getByRole('alert')).toHaveText('Reason people see is required.');
  await reason.fill('Used by the shop.');
  await answerConfirmation(page, 'Pin record');
  await expect(page.getByRole('status').filter({ hasText: 'A www is pinned.' })).toBeInViewport();
  const puts = () => mock.calls.filter(call => call.method === 'PUT');
  expect(puts()[0]!.body).toMatchObject({ rules: expect.arrayContaining([expect.objectContaining({ name: 'www', record_id: hex(1), reason: 'Used by the shop.' })]) });
  await page.getByRole('button', { name: 'Turn off DNS management' }).click();
  await answerConfirmation(page, 'Cancel');
  expect(puts()).toHaveLength(1);
  await page.getByRole('button', { name: 'Turn off DNS management' }).click();
  await answerConfirmation(page, 'Turn off');
  await expect.poll(() => puts().length).toBe(2);
  expect(puts()[1]!.body).toMatchObject({ enabled: false });
});

test('the pages that add and change a record need DNS access', async ({ page }) => {
  await authenticatePersona(page, 'editor');
  for (const path of [`${dnsPage}/new`, `${dnsPage}/${hex(1)}`]) {
    await page.goto(path);
    await expect(page).toHaveURL(`${origin}/app/sites/${site}/settings?section=publishing`);
  }
});
