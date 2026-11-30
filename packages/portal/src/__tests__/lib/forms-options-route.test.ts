// The public live-options endpoint calls the app that owns a form's choices.
// Limits apply per client address (IPv6 grouped by /64) and per form.

import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

process.env.AUTH_TRUST_PROXY_HOPS = '1';
const live = vi.hoisted(() => vi.fn(async () => ({})));
vi.mock('../../lib/extensions/form-contract', () => ({ liveOptions: live }));
vi.mock('../../lib/organization-access', () => ({ assertOrganizationAccess: vi.fn(async () => {}) }));

const ORG = 'orgone';
const SITE = 'mysite';

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); live.mockClear();
  process.env.FORMS_HMAC_SECRET = 'test-secret-test-secret-test-secret-1234';
  const { getStore } = await import('../../lib/datastore');
  for (const id of ['first', 'second'])
    await getStore().setDoc(`${paths.forms(ORG, SITE)}/${id}`, { name: id, steps: [], created_at: new Date().toISOString() });
});

async function post(formId: string, address: string): Promise<number> {
  const { signFormToken } = await import('../../lib/forms-signing');
  const { POST } = await import('../../pages/api/forms/options');
  const request = new Request('http://localhost/api/forms/options', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': address },
    body: JSON.stringify({ token: signFormToken(ORG, SITE, formId) }),
  });
  return (await POST({ request } as never) as Response).status;
}

it('limits one IPv6 /64 as one client', async () => {
  for (let i = 0; i < 60; i++) expect(await post('first', `2001:db8:1:2::${(i + 1).toString(16)}`)).toBe(200);
  expect(await post('first', '2001:db8:1:2:ffff::1')).toBe(429);
  expect(await post('first', '2001:db8:1:3::1')).toBe(200);
});

it('limits refreshes per form across addresses', async () => {
  for (let i = 0; i < 300; i++) expect(await post('first', `198.51.${i >> 8}.${i & 255}`)).toBe(200);
  expect(await post('first', '203.0.113.1')).toBe(429);
  expect(await post('second', '203.0.113.1')).toBe(200);
  expect(live).toHaveBeenCalledTimes(301);
});
