// The portal's deploy route offers the same upload retry as POST /api/v1/sites/{siteId}/deploy
// ({ retry_upload_job_id }), behind the same publish capability, and tells the UI who may publish.
import { beforeEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { ConnectionError } from '../../lib/publishing/connections';

const access = vi.hoisted(() => vi.fn());
const retryUpload = vi.hoisted(() => vi.fn());
vi.mock('../../lib/access', async original => ({ ...(await original<typeof import('../../lib/access')>()), requireSiteAccess: access }));
vi.mock('../../lib/deploy/availability', () => ({ refreshDeploymentAvailability: async (_org: string, _site: string, job: unknown) => job }));
vi.mock('../../lib/publishing/upload-retry', () => ({ retryPublicationUpload: retryUpload }));
import { GET, POST } from '../../pages/api/sites/[siteId]/deploy';

const context = (permission: string, extra: Record<string, unknown> = {}) =>
  ({ ok: true, value: { access: 'organization', permission, owner_org_id: 'org', site: { id: 'site' }, versionId: 'main', session: { uid: 'user' }, ...extra } });
const post = (body: unknown) => POST({ cookies: {}, params: { siteId: 'site' }, locals: {}, request: new Request('https://portal.test/api/sites/site/deploy', { method: 'POST', body: JSON.stringify(body) }) } as any);
const get = () => GET({ cookies: {}, params: { siteId: 'site' }, locals: {} } as any);

beforeEach(async () => { makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks(); });

it('retries the upload of the named job with the same function as the API', async () => {
  access.mockResolvedValue(context('admin'));
  retryUpload.mockResolvedValue({ job_id: 'job-1', upload_only: true, parts: 3, uploaded_parts: 1 });
  const response = await post({ retry_upload_job_id: 'job-1' });
  expect(response.status).toBe(202);
  expect(await response.json()).toMatchObject({ job_id: 'job-1', upload_only: true });
  expect(retryUpload).toHaveBeenCalledWith('org', 'site', 'job-1', 'main');
});

it('passes a refusal on with its code, and refuses mixed or malformed requests', async () => {
  access.mockResolvedValue(context('admin'));
  retryUpload.mockRejectedValue(new ConnectionError('The build engine changed since this upload, so the kept site cannot be uploaded by it. Publish again.', 409, 'upload_retry_engine_changed'));
  const refused = await post({ retry_upload_job_id: 'job-1' });
  expect(refused.status).toBe(409);
  expect(await refused.json()).toEqual({ error: expect.stringMatching(/Publish again/), code: 'upload_retry_engine_changed' });
  expect((await post({ retry_upload_job_id: 'job-1', retry_verification_job_id: 'job-1' })).status).toBe(400);
  expect((await post({ retry_upload_job_id: 7 })).status).toBe(400);
});

it('needs publish, like every publication', async () => {
  access.mockResolvedValue(context('write'));
  const response = await post({ retry_upload_job_id: 'job-1' });
  expect(response.status).toBe(403);
  expect(await response.json()).toMatchObject({ code: 'capability_required', capability: 'publish' });
  expect(retryUpload).not.toHaveBeenCalled();
});

it('tells the portal whether this person may publish', async () => {
  access.mockResolvedValue(context('admin'));
  expect((await (await get()).json()).can_publish).toBe(true);
  access.mockResolvedValue(context('write'));
  expect((await (await get()).json()).can_publish).toBe(false);
  access.mockResolvedValue(context('write', { granted_capabilities: ['publish'] }));
  expect((await (await get()).json()).can_publish).toBe(true);
  access.mockResolvedValue(context('admin', { site: { id: 'site', lifecycle: { status: 'archived' } } }));
  expect((await (await get()).json()).can_publish).toBe(false);
});
