// Bulk application mail always checks an opt-out: without a delivery group it
// uses the default group. Transactional mail keeps its own rules.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { sendApplicationEmail } from '../../lib/email/delivery';
import { DEFAULT_DELIVERY_GROUP, queueOptoutPath, queueRecipientDigest } from '../../lib/email/optouts';

vi.mock('../../lib/scheduling/transport', () => ({ deliverCommitted: vi.fn() }));
const org = 'bulk-optout-org', site = 'bulk-optout-site';
const scope = { orgId: org, siteId: site, installationId: 'app-one' };
const input = { idempotency_key: 'bulk-optout-synthetic-0001', to: 'Reader@Example.test', subject: 'News', text: 'Synthetic content' };

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-only-bulk-optout-test-crypto-key');
  await getStore().setDoc(paths.org(org), { name: 'Synthetic organization' });
  await getStore().setDoc(paths.site(org, site), { name: 'Synthetic site', slug: site });
  await getStore().setDoc(paths.integrations(org, site), {
    email: { type: 'ses', from: 'Site <site@example.test>', config: {} },
    bulk_email: { daily_limit: 10, minimum_interval_minutes: 1 },
  });
  await getStore().setDoc(queueOptoutPath(scope, queueRecipientDigest(scope, DEFAULT_DELIVERY_GROUP, 'reader@example.test')), {});
});
afterEach(() => { vi.unstubAllEnvs(); });

it('refuses ungrouped bulk mail to a recipient who opted out of the default group, and still sends transactional mail', async () => {
  const send = vi.fn(async () => ({ ok: true as const }));
  await expect(sendApplicationEmail(scope, input, { send, category: 'bulk' })).rejects.toMatchObject({ status: 409 });
  expect(send).not.toHaveBeenCalled();
  await sendApplicationEmail(scope, { ...input, idempotency_key: 'transactional-synthetic-0001' }, { send });
  expect(send).toHaveBeenCalledOnce();
});

it('keeps a named group separate from the default group', async () => {
  const send = vi.fn(async () => ({ ok: true as const }));
  await sendApplicationEmail(scope, input, { send, category: 'bulk', deliveryGroup: 'newsletter' });
  expect(send).toHaveBeenCalledOnce();
});
