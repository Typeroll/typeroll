// Who may deactivate a build agent: the Organization's owners and admins, in the portal and with an organization API key.
import { beforeEach, expect, it, vi } from 'vitest';

const admin = vi.hoisted(() => vi.fn());
const key = vi.hoisted(() => vi.fn());
const setActive = vi.hoisted(() => vi.fn(async () => ({ id: 'agent', status: 'deactivated' })));
vi.mock('../../lib/publishing/http', async original => ({ ...await original<typeof import('../../lib/publishing/http')>(), publishingAdmin: admin }));
vi.mock('../../lib/api-auth', async original => ({ ...await original<typeof import('../../lib/api-auth')>(), requireAnyApiKey: key }));
vi.mock('../../lib/builds/agents', async original => ({ ...await original<typeof import('../../lib/builds/agents')>(), setBuildAgentActive: setActive }));
const portal = await import('../../pages/api/orgs/publishing/build-agents/[agentId]');
const api = await import('../../pages/api/v1/publishing/build-agents/[agentId]');

const agentId = `ba${'a'.repeat(24)}`;
const context = (body: unknown, id = agentId) => ({ request: new Request('https://portal.test/x', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), params: { agentId: id } }) as never;
beforeEach(() => { vi.clearAllMocks(); });

it('changes the agent of the administrator\'s own Organization', async () => {
  admin.mockResolvedValue({ ok: true, value: { orgId: 'org', userId: 'person' } });
  expect((await portal.POST(context({ active: false }))).status).toBe(200);
  expect(setActive).toHaveBeenCalledWith('org', agentId, false, 'person');
  expect((await portal.POST(context({ active: 'no' }))).status).toBe(400);
  expect((await portal.POST(context({ active: false }, '../x'))).status).toBe(404);
  expect(setActive).toHaveBeenCalledTimes(1);
});

it('refuses everyone else in the portal', async () => {
  admin.mockResolvedValue({ ok: false, response: new Response(null, { status: 403 }) });
  expect((await portal.POST(context({ active: true }))).status).toBe(403);
  expect(setActive).not.toHaveBeenCalled();
});

it('needs an organization API key, not a Site\'s', async () => {
  const token = { tokenOrgId: 'org', tokenSiteId: null, orgId: 'org', siteId: null, keyPrefix: 'trk', personalUserId: undefined, path: '/api/v1/publishing/build-agents', request: new Request('https://portal.test/x') };
  key.mockResolvedValue({ ok: true, value: token });
  expect((await api.POST(context({ active: true }))).status).toBe(200);
  expect(setActive).toHaveBeenCalledWith('org', agentId, true, 'api_key:trk');
  expect((await api.POST(context({}))).status).toBe(400);
  key.mockResolvedValue({ ok: true, value: { ...token, tokenSiteId: 'site' } });
  expect((await api.POST(context({ active: true }))).status).toBe(403);
  key.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
  expect((await api.POST(context({ active: true }))).status).toBe(401);
  expect(setActive).toHaveBeenCalledTimes(1);
});
