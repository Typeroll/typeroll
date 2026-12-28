// A publication started with a person's own connection says who that person
// is (triggered_by_name) beside the machine-readable triggered_by, which keeps
// the connection's public prefix. No key material is stored.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { paths, type DeployJob } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const enqueue = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../lib/deploy/queue', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/deploy/queue')>(),
  getDeployQueue: () => ({ enqueue }),
}));
vi.mock('../../lib/publishing/readiness', async importOriginal => ({
  ...await importOriginal<typeof import('../../lib/publishing/readiness')>(),
  publishingReadiness: async () => ({ ready: true, mode: 'customer_git', required: [] }),
}));

import { getStore } from '../../lib/datastore';
import { withAccessRequest } from '../../lib/organization-access';
import { createApiKey, createPersonalConnection } from '../../lib/api-keys';
import { rememberOrganization } from '../../lib/organization-session';
import { customerTriggeredBy } from '../../lib/publishing/customer-messages';
import { POST as deploy } from '../../pages/api/v1/sites/[siteId]/deploy';
import { GET as listDeploys } from '../../pages/api/v1/sites/[siteId]/deploys/index';
import { ADMIN_USER, EDITOR_USER, OWNER, SITE, addSiteMember, seedOwner } from './site-members-fixtures';

type Handler = (context: never) => Promise<Response>;
const GUEST = { userId: 'guest-user', email: 'guest@client.example' };

async function call(handler: Handler, token: string, path: string, body?: unknown): Promise<Response> {
  const request = new Request(`https://portal.test/api/v1/sites/${SITE}/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Typeroll-Organization': OWNER, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return withAccessRequest(request, async () => handler({ request, params: { siteId: SITE }, cookies: { get: () => undefined }, locals: {} } as never));
}
async function publish(token: string, body: Record<string, unknown> = {}): Promise<DeployJob> {
  const response = await call(deploy as Handler, token, 'deploy', body);
  expect(response.status).toBeLessThan(300);
  const { job_id } = await response.json() as { job_id: string };
  const job = await getStore().getDoc<DeployJob>(paths.deploy(OWNER, SITE, job_id));
  expect(JSON.stringify(job)).not.toContain(token);
  return job!;
}
const personal = async (userId: string) => (await createPersonalConnection(userId, 'app', 'api_token', {})).token;

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  enqueue.mockClear();
  await seedOwner();
  for (const person of [ADMIN_USER, EDITOR_USER]) await rememberOrganization(person.userId, OWNER);
});

describe('triggered_by_name', () => {
  it('names the person of a personal connection and keeps the connection in triggered_by', async () => {
    await getStore().updateDoc(`${paths.members(OWNER)}/${ADMIN_USER.userId}`, { display_name: 'Anna Andersson' });
    const job = await publish(await personal(ADMIN_USER.userId));
    expect(job.triggered_by).toMatch(/^api-key:/);
    expect(job.triggered_by_name).toBe('Anna Andersson');
    expect(customerTriggeredBy(job.triggered_by, job.triggered_by_name)).toBe('Anna Andersson, through the API');

    const listed = await (await call(listDeploys as Handler, await personal(ADMIN_USER.userId), 'deploys')).json() as { jobs: DeployJob[] };
    expect(listed.jobs.map(entry => entry.triggered_by_name)).toEqual(['Anna Andersson']);
  });

  it('falls back to the email, also for a dry run and for somebody invited to the Site only', async () => {
    const dryRun = await publish(await personal(ADMIN_USER.userId), { dry_run: true });
    expect(dryRun.triggered_by_name).toBe(ADMIN_USER.email);
    await addSiteMember(GUEST, 'editor', ['publish']);
    const guest = await publish(await personal(GUEST.userId), { dry_run: true });
    expect(guest.triggered_by).toMatch(/^api-key:/);
    expect(guest.triggered_by_name).toBe(GUEST.email);
  });

  it('gives a key that belongs to no person no name', async () => {
    const { token } = await createApiKey({ orgId: OWNER, siteId: SITE, name: 'ci', createdBy: 'admin@owner.example' });
    const job = await publish(token, { dry_run: true });
    expect(job.triggered_by).toMatch(/^api-key:/);
    expect(job.triggered_by_name).toBeUndefined();
    expect(customerTriggeredBy(job.triggered_by, job.triggered_by_name)).toBe('started through the API');
  });
});
