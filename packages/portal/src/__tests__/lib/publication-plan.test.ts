import { beforeEach, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';

const mocks = vi.hoisted(() => ({ outlook: vi.fn(), impact: vi.fn(), targets: vi.fn(), activity: vi.fn(), unsaved: vi.fn() }));
vi.mock('../../lib/publishing/build-outlook', () => ({ publicationBuildOutlook: mocks.outlook }));
vi.mock('../../lib/publishing/impact-preview', () => ({ previewPublicationImpact: mocks.impact }));
vi.mock('../../lib/publishing/publication-targets', () => ({ publicationTargets: mocks.targets }));
vi.mock('../../lib/builds/activity', () => ({ buildActivity: mocks.activity }));
vi.mock('../../lib/deploy/unsaved', () => ({ unsavedPublicationTargets: mocks.unsaved }));
const { publicationPlan } = await import('../../lib/publishing/publication-plan');

const engine = { provider: 'cloudflare', node_version: '22.23.1', required_node_version: '22.23.5', update_reason: 'capability_missing', auto_update: false, blocks_publication: true };
const impact = (classification: string, changes: any[] = []) => ({ comparison: 'verified_snapshot', classification, total: changes.length, changes, platform_changes: [] });
beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore(); vi.clearAllMocks();
  mocks.outlook.mockResolvedValue({ would_fail: false, blockers: [], notes: [], build_engine: { ...engine, node_version: '22.23.5', update_reason: null, blocks_publication: false } });
  mocks.impact.mockResolvedValue(impact('page_content_only', [{ kind: 'page', id: 'home', action: 'changed', fields: ['blocks'] }]));
  mocks.targets.mockResolvedValue({ production: false, live_domains: [], targets: ['https://site-1.sites.example.com'] });
  mocks.activity.mockResolvedValue({ active_jobs: [], awaiting_approval: [] });
  mocks.unsaved.mockResolvedValue([]);
});

it('is ready with one step when nothing blocks or slows the publication', async () => {
  expect(await publicationPlan('org', 'site', 'main')).toMatchObject({ verdict: 'ready', blockers: [], notes: [], steps: [{ code: 'publish', tool: 'trigger_deploy' }], estimate: null });
});

// autopilot-sverige-ab-4 (2026-11-16): a new Core needing Node.js 22.23.4+, an engine on 22.23.1, two unexplained configuration changes and a live domain.
it('blocks on the engine and lists every step left, in order', async () => {
  mocks.outlook.mockResolvedValue({ would_fail: true, blockers: [{ code: 'build_engine_update_required', message: 'The build engine runs Node.js 22.23.1; this Typeroll builds with Node.js 22.23.5.', settings_url: '/x' }], notes: [], build_engine: engine });
  mocks.impact.mockResolvedValue(impact('site_wide', [{ kind: 'page', id: 'event', action: 'changed', fields: ['blocks'] }, { kind: 'configuration', id: 'extensions', action: 'changed', fields: ['value'] }]));
  mocks.targets.mockResolvedValue({ production: true, live_domains: ['https://www.example.se'], targets: ['https://www.example.se'] });
  mocks.unsaved.mockResolvedValue([{ kind: 'page', id: 'draft', updated_at: '2026-11-16T10:00:00Z' }]);
  mocks.activity.mockResolvedValue({ active_jobs: [{ job_id: 'other-job', site_id: 'other', kind: 'publication', status: 'running' }], awaiting_approval: [] });
  const plan = await publicationPlan('org', 'site', 'main', { owner: true });
  expect(plan).toMatchObject({ verdict: 'blocked', build_engine: { node_version: '22.23.1', required_node_version: '22.23.5' }, unsaved: 1, builds_ahead: [{ job_id: 'other-job' }],
    blockers: [{ code: 'build_engine_update_required', message: expect.stringContaining('22.23.1') }] });
  expect(plan.steps.map(step => step.code)).toEqual(['unsaved_content', 'build_engine_update_required', 'review_configuration', 'confirm_live_domains', 'publish']);
  expect(plan.steps[1]).toMatchObject({ tool: 'setup_organization_build_engine' });
  expect(plan.notes.map(note => note.code)).toEqual(['other_builds_running', 'site_wide_build']);
});

it('estimates from the site’s own recent publications and says what makes this one longer', async () => {
  const store = getStore();
  const job = (id: string, start: string, minutes: number, extra = {}) => store.setDoc(paths.deploy('org', 'site', id), { id, version_id: 'main', environment: 'production', status: 'succeeded', started_at: start, finished_at: new Date(Date.parse(start) + minutes * 60_000).toISOString(), ...extra });
  await job('a', '2026-11-10T10:00:00Z', 4); await job('b', '2026-11-11T10:00:00Z', 6); await job('c', '2026-11-12T10:00:00Z', 30);
  await job('dry', '2026-11-13T10:00:00Z', 1, { dry_run: true });
  await job('branch', '2026-11-13T11:00:00Z', 1, { version_id: 'redesign' });
  mocks.outlook.mockResolvedValue({ would_fail: false, blockers: [], notes: [{ code: 'build_engine_update_first', message: 'updates the engine first' }], build_engine: engine });
  expect((await publicationPlan('org', 'site', 'main')).estimate).toEqual({ typical_minutes: 6, based_on_publications: 3, longer_because: ['build_engine_update_first'] });
});

it('blocks when content cannot be compared, without leaking why, and only notes a running publication', async () => {
  mocks.activity.mockResolvedValue({ active_jobs: [{ job_id: 'mine', site_id: 'site', kind: 'publication', status: 'running' }], awaiting_approval: [] });
  mocks.impact.mockRejectedValue(Error('private source payload'));
  const plan = await publicationPlan('org', 'site', 'main');
  expect(plan.blockers.map(blocker => blocker.code)).toEqual(['content_comparison_failed']);
  // A further publication waits its turn, so a running one blocks nothing.
  expect(plan.notes.map(note => note.code)).toContain('publication_running');
  expect(plan.builds_ahead).toEqual([]);
  expect(JSON.stringify(plan)).not.toContain('private source');
});

const sharedCase = async () => {
  mocks.activity.mockResolvedValue({ active_jobs: [
    { job_id: 'other-site-job', site_id: 'other', kind: 'publication', status: 'running' },
    { job_id: 'own-preparation', site_id: 'site', kind: 'media_preparation', status: 'queued' },
  ], awaiting_approval: [] });
  const changedBy = [{ source: 'api', at: '2026-11-16T10:00:00Z', action: 'PUT', route: '/api/v1/sites/site/extensions/x', actor_id: 'owner-user', summary: 'PUT through an API key (tr_abc).' }];
  mocks.impact.mockResolvedValue(impact('site_wide', [{ kind: 'configuration', id: 'extensions', action: 'changed', fields: ['value'], details: [{ path: 'installations[x].version' }], changed_by: changedBy }]));
};

it('shows the owner organization every build ahead and who changed the configuration', async () => {
  await sharedCase();
  const plan = await publicationPlan('org', 'site', 'main', { owner: true });
  expect(plan.builds_ahead.map(job => job.job_id)).toEqual(['other-site-job', 'own-preparation']);
  expect(plan.impact!.changes[0]).toMatchObject({ changed_by: [{ actor_id: 'owner-user' }] });
  expect(plan.steps.find(step => step.code === 'review_configuration')!.message).toContain('changed_by');
});

it.each([['a caller that is not the owner organization', { owner: false }], ['a caller whose ownership is not stated', undefined]])('shows %s only this site’s builds and no configuration actors', async (_name, viewer) => {
  await sharedCase();
  const plan = await publicationPlan('org', 'site', 'main', viewer);
  expect(plan.builds_ahead).toEqual([{ job_id: 'own-preparation', site_id: 'site', kind: 'media_preparation', status: 'queued' }]);
  expect(plan.impact!.changes[0]).toMatchObject({ id: 'extensions', details: [{ path: 'installations[x].version' }] });
  expect(plan.impact!.changes[0]).not.toHaveProperty('changed_by');
  const serialized = JSON.stringify(plan);
  for (const leaked of ['other-site-job', 'owner-user', 'tr_abc', 'changed_by']) expect(serialized).not.toContain(leaked);
});

it('estimates from the latest publications on a site with a long history', async () => {
  const store = getStore(), first = Date.parse('2026-11-10T10:00:00Z');
  for (let i = 0; i < 60; i++) {
    const started = first + i * 3_600_000, minutes = i < 55 ? 40 : 5;
    await store.setDoc(paths.deploy('org', 'site', `job${String(i).padStart(3, '0')}`), { version_id: 'main', environment: 'production', status: 'succeeded', started_at: new Date(started).toISOString(), finished_at: new Date(started + minutes * 60_000).toISOString() });
  }
  expect((await publicationPlan('org', 'site', 'main')).estimate).toMatchObject({ typical_minutes: 5, based_on_publications: 5 });
});
