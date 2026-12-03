// The unsubscribe confirmation page is served with `Referrer-Policy:
// no-referrer`, so a browser posts its form with `Origin: null`. The CSRF
// layer must let exactly that POST through to the route, whose token is the
// authorization; an unknown token must still record nothing.
import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { enforceCsrf } from '../../lib/csrf';
import { queueOptoutPath, queueRecipientDigest } from '../../lib/email/optouts';

const org = 'unsubscribe-org', site = 'unsubscribe-site';
const scope = { orgId: org, siteId: site, installationId: 'app-one' };
const token = 'b'.repeat(43);
const recipient = queueRecipientDigest(scope, 'newsletter', 'reader@example.test');
const endpoint = 'https://portal.example.test/api/public/email/unsubscribe';

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('PORTAL_PUBLIC_URL', 'https://portal.example.test');
  await getStore().setDoc(paths.site(org, site), { name: 'Synthetic site', slug: site });
  await getStore().setDoc(`mail_queue_unsubscribe/${createHash('sha256').update(token).digest('hex')}`, { ...scope, group: 'newsletter', recipient_digest: recipient });
});
afterEach(() => { vi.unstubAllEnvs(); });

/** Run the request through the CSRF layer, then the route, as the middleware does. */
async function post(t: string, init: { method?: string; origin?: string | null; path?: string } = {}) {
  const url = new URL(init.path ?? endpoint);
  const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded' };
  if (init.origin !== undefined && init.origin !== null) headers.origin = init.origin;
  const request = new Request(url, { method: init.method ?? 'POST', headers, body: new URLSearchParams({ t }) });
  const rejected = enforceCsrf({ request, url });
  if (rejected) return rejected;
  const { POST } = await import('../../pages/api/public/email/unsubscribe');
  return POST({ request } as never) as Promise<Response>;
}

describe('unsubscribe confirmation and CSRF', () => {
  it('accepts the confirmation POST with Origin: null and records the opt-out', async () => {
    const res = await post(token, { origin: 'null' });
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('You are unsubscribed');
    expect(await getStore().getDoc(queueOptoutPath(scope, recipient))).toMatchObject({ group: 'newsletter', installation_id: 'app-one' });
  });

  it('accepts the confirmation POST without an Origin header', async () => {
    expect((await post(token)).status).toBe(200);
    expect(await getStore().getDoc(queueOptoutPath(scope, recipient))).toBeTruthy();
  });

  it('records nothing for an unknown or malformed token', async () => {
    expect((await post('c'.repeat(43), { origin: 'null' })).status).toBe(404);
    expect((await post('not-a-token', { origin: 'null' })).status).toBe(404);
    expect(await getStore().listDocs(`${paths.site(org, site)}/mail_queue_optouts`)).toEqual([]);
  });

  it('keeps the exemption to an exact path and POST', async () => {
    expect((await post(token, { origin: 'null', method: 'PUT' })).status).toBe(403);
    expect((await post(token, { origin: 'null', path: `${endpoint}/other` })).status).toBe(403);
    expect((await post(token, { origin: 'null', path: 'https://portal.example.test/api/public/email/unsubscribe-all' })).status).toBe(403);
  });
});
