// The publication plan and impact routes name the owner organization's other
// builds and change actors (changed_by). Only callers acting for the owning
// organization see them; a site shared in, or a credential minted through a
// share, sees only this site's builds and each change without changed_by.
import { beforeEach, expect, it, vi } from 'vitest';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const mocks = vi.hoisted(() => ({ apiOwner: vi.fn(), sessionOwner: { value: true }, impact: vi.fn(), activity: vi.fn() }));
vi.mock('../../lib/api-auth', () => ({
  requireApiKey: async () => ({ ok: true, value: { orgId: 'owner-org', siteId: 'site', versionId: 'main' } }),
  isApiSiteOwner: mocks.apiOwner,
  apiResponse: (_: unknown, value: unknown) => Response.json(value),
  apiError: (error: string, status: number) => Response.json({ error }, { status }),
}));
vi.mock('../../lib/access', () => ({
  requireSiteAccess: async () => ({ ok: true, value: { site: { id: 'site' }, versionId: 'main', owner_org_id: 'owner-org', is_owner: mocks.sessionOwner.value, permission: 'admin' } }),
  json: (data: unknown, status = 200) => Response.json(data, { status }),
}));
vi.mock('../../lib/publishing/impact-preview', () => ({ previewPublicationImpact: mocks.impact }));
vi.mock('../../lib/publishing/publication-targets', () => ({ publicationTargets: async () => ({ production: false, live_domains: [], targets: ['https://site.sites.example.com'] }) }));
vi.mock('../../lib/publishing/build-outlook', () => ({ publicationBuildOutlook: async () => ({ would_fail: false, blockers: [], notes: [], build_engine: null }) }));
vi.mock('../../lib/builds/activity', () => ({ buildActivity: mocks.activity }));
vi.mock('../../lib/deploy/unsaved', () => ({ unsavedPublicationTargets: async () => [] }));
vi.mock('../../lib/builds/selection', () => ({ buildEngineRuntime: async () => null }));

import { GET as apiPlan } from '../../pages/api/v1/sites/[siteId]/publishing/plan';
import { GET as apiImpact } from '../../pages/api/v1/sites/[siteId]/publishing/impact';
import { GET as portalChanges } from '../../pages/api/sites/[siteId]/changes-since-deploy';

const changedBy = [{ source: 'api', at: '2026-11-16T10:00:00Z', action: 'PUT', route: '/api/v1/sites/site/extensions/x', actor_id: 'owner-user', summary: 'PUT through an API key (tr_abc).' }];
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  mocks.impact.mockImplementation(async () => ({ comparison: 'verified_snapshot', classification: 'site_wide', total: 1, platform_changes: [],
    changes: [{ kind: 'configuration', id: 'extensions', action: 'changed', fields: ['value'], details: [{ path: 'installations[x].version' }], changed_by: changedBy }] }));
  mocks.activity.mockResolvedValue({ awaiting_approval: [], active_jobs: [
    { job_id: 'other-site-job', site_id: 'other', kind: 'publication', status: 'running' },
    { job_id: 'own-preparation', site_id: 'site', kind: 'media_preparation', status: 'queued' },
  ] });
});
const call = (route: any, path: string) => route({ request: new Request(`https://portal.example${path}`), url: new URL(`https://portal.example${path}`), params: { siteId: 'site' }, cookies: {}, locals: {} }) as Promise<Response>;
const asOwner = (owner: boolean) => { mocks.apiOwner.mockResolvedValue(owner); mocks.sessionOwner.value = owner; };
const routes = {
  plan: () => call(apiPlan, '/api/v1/sites/site/publishing/plan'),
  impact: () => call(apiImpact, '/api/v1/sites/site/publishing/impact'),
  portalChanges: () => call(portalChanges, '/api/sites/site/changes-since-deploy?plan=1'),
};

it('shows the owning organization every build ahead and who changed the configuration', async () => {
  asOwner(true);
  const plan = await (await routes.plan()).json();
  expect(plan.builds_ahead.map((job: { job_id: string }) => job.job_id)).toEqual(['other-site-job', 'own-preparation']);
  expect(plan.impact.changes[0].changed_by).toEqual(changedBy);
  expect((await (await routes.impact()).json()).changes[0].changed_by).toEqual(changedBy);
  const changes = await (await routes.portalChanges()).json();
  expect(changes.plan.builds_ahead).toHaveLength(2);
  expect(changes.changes[0].changed_by).toEqual(changedBy); expect(changes.impact.changes[0].changed_by).toEqual(changedBy);
});

it('shows a caller outside the owning organization only this site’s builds and no change actors', async () => {
  asOwner(false);
  const plan = await (await routes.plan()).json();
  expect(plan.builds_ahead).toEqual([{ job_id: 'own-preparation', site_id: 'site', kind: 'media_preparation', status: 'queued' }]);
  expect(plan.impact.changes[0]).toMatchObject({ id: 'extensions', details: [{ path: 'installations[x].version' }] });
  const impact = await (await routes.impact()).json();
  expect(impact.changes[0]).toMatchObject({ id: 'extensions', details: [{ path: 'installations[x].version' }] });
  const changes = await (await routes.portalChanges()).json();
  expect(changes.total).toBe(1);
  expect(changes.plan.builds_ahead.map((job: { job_id: string }) => job.job_id)).toEqual(['own-preparation']);
  for (const body of [plan, impact, changes]) {
    const serialized = JSON.stringify(body);
    for (const leaked of ['changed_by', 'owner-user', 'tr_abc', 'other-site-job']) expect(serialized).not.toContain(leaked);
  }
});

it('answers the Publish menu with the changes and the plan from one comparison', async () => {
  asOwner(true);
  const changes = await (await routes.portalChanges()).json();
  expect(mocks.impact).toHaveBeenCalledOnce();
  expect(changes).toMatchObject({ total: 1, plan: { verdict: 'ready_with_notes', notes: [{ code: 'other_builds_running' }, { code: 'site_wide_build' }] } });
  // The comparison is already in `impact`.
  expect(changes.plan).not.toHaveProperty('impact');
  // The plan is asked for explicitly; other callers only want the changes.
  expect(await (await call(portalChanges, '/api/sites/site/changes-since-deploy')).json()).not.toHaveProperty('plan');
});

it('still says what blocks the publication when the content cannot be compared', async () => {
  asOwner(true); mocks.impact.mockRejectedValue(new Error('invalid template'));
  const response = await routes.portalChanges();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: expect.stringContaining('could not be compared'), plan: { verdict: 'blocked', blockers: [{ code: 'content_comparison_failed' }] } });
});
