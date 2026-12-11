// Deleting a site in one step from Site settings › Advanced
// (lib/site-deletion-run.ts, /api/sites/{siteId}/deletion and the page
// script lib/site-deletion-form.ts). One confirmation by the site name runs
// archive → media purge → inventory → delete in bounded, resumable steps.
// These pin who may do it, that what one step cannot resolve stops it before
// anything changes, that media failures are retried a bounded number of times
// and then reported, and that a stopped run is finished by starting again.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { APIRoute } from 'astro';
import { MAIN_VERSION_ID, isArchivedSite, paths } from '@typeroll/shared';
import type { Site, SiteShare } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'orgone';
const SITE = 'demo-site';
const NAME = 'Acme demo';
const RECIPIENT = 'recipient';

const media = vi.hoisted(() => ({ failing: new Set<string>(), calls: [] as Array<{ after: string | null }> }));
vi.mock('../../lib/media-deletion', async original => {
  const actual = await original<typeof import('../../lib/media-deletion')>();
  return {
    ...actual,
    // The media store is the Organization's R2: simulated here. Records whose
    // objects "cannot be removed" are kept, as the real purge does.
    purgeSiteMedia: vi.fn(async (orgId: string, siteId: string, options: { limit?: number; after?: string | null } = {}) => {
      media.calls.push({ after: options.after ?? null });
      const { getStore } = await import('../../lib/datastore');
      const store = getStore();
      const all = (await store.listDocs(paths.media(orgId, siteId))).map(item => item.id).sort();
      const start = options.after ? all.findIndex(id => id > options.after!) : 0;
      const batch = all.slice(Math.max(0, start), Math.max(0, start) + (options.limit ?? all.length));
      const failed = batch.filter(id => media.failing.has(id));
      for (const id of batch) if (!media.failing.has(id)) await store.deleteDoc(`${paths.media(orgId, siteId)}/${id}`);
      const remaining = all.length - Math.max(0, start) - batch.length;
      return {
        records: batch.length, records_total: all.length, objects_deleted: batch.length - failed.length, records_removed: batch.length - failed.length,
        records_retained: failed.length, remaining, next: remaining ? batch[batch.length - 1] : null, complete: !failed.length && !remaining,
        failed: failed.map(id => ({ media_id: id, key: `${id}.png`, source: 'original', reason: 'R2 unavailable' })), public_copies: {}, warnings: [],
      };
    }),
  };
});

const session = vi.hoisted(() => ({ userId: 'owner', ownerOrg: true }));
vi.mock('../../lib/access', async original => {
  const actual = await original<typeof import('../../lib/access')>();
  return {
    ...actual,
    requireSiteAccess: async (_cookies: unknown, siteId: string) => {
      const { getStore } = await import('../../lib/datastore');
      const site = await getStore().getDoc<Site>(paths.site(ORG, siteId));
      if (!site) return { ok: false, response: actual.json({ error: 'Site not found' }, 404) };
      return { ok: true, value: { session: { userId: session.userId, orgId: session.ownerOrg ? ORG : RECIPIENT }, site: { ...site, id: siteId }, versionId: 'main', permission: 'admin', owner_org_id: ORG, is_owner: session.ownerOrg, design: true } };
    },
  };
});

const route = () => import('../../pages/api/sites/[siteId]/deletion');
async function store() { return (await import('../../lib/datastore')).getStore(); }

async function seed(site: Partial<Site> = {}, mediaCount = 3) {
  const s = await store();
  await s.setDoc(paths.org(ORG), { name: 'Org one' });
  await s.setDoc(`${paths.members(ORG)}/owner`, { role: 'owner', email: 'owner@example.test' });
  await s.setDoc(`${paths.members(ORG)}/admin`, { role: 'admin', email: 'admin@example.test' });
  await s.setDoc(paths.site(ORG, SITE), { name: NAME, created_at: '2026-01-01T00:00:00Z', hosting_adapter: 'cloudflare', ...site });
  await s.setDoc(paths.version(ORG, SITE, MAIN_VERSION_ID), { name: 'Main', kind: 'main', created_at: '2026-01-01' });
  await s.setDoc(paths.page(ORG, SITE, 'home'), { title: 'Home', slug: '' });
  await s.setDoc(paths.page(ORG, SITE, 'about'), { title: 'About', slug: 'about' });
  await s.setDoc(`${paths.forms(ORG, SITE)}/contact`, { name: 'Contact' });
  await s.setDoc(`${paths.submissions(ORG, SITE)}/sub-1`, { form: 'contact' });
  for (let i = 0; i < mediaCount; i++) await s.setDoc(`${paths.media(ORG, SITE)}/m${i}`, { filename: `m${i}.png` });
}

async function call(method: 'GET' | 'POST', body?: unknown): Promise<Response> {
  const handler = (await route())[method] as APIRoute;
  const request = new Request(`https://portal.test/api/sites/${SITE}/deletion`, {
    method, headers: body === undefined ? {} : { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  return handler({ request, params: { siteId: SITE }, cookies: {} as never, locals: {} as never } as never) as Promise<Response>;
}

/** The page script's loop, against the route itself. */
async function run(name = NAME, wait = async () => {}) {
  const { runDeletion } = await import('../../lib/site-deletion-form');
  const progress: string[] = [];
  const fetchImpl = (async (_url: string, init: RequestInit) => call('POST', JSON.parse(String(init.body)))) as unknown as typeof fetch;
  const result = await runDeletion({ url: `/api/sites/${SITE}/deletion`, name, fetchImpl, onProgress: text => progress.push(text), wait });
  return { result, progress };
}

async function currentSite() { return (await store()).getDoc<Site>(paths.site(ORG, SITE)); }

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  media.failing.clear();
  media.calls.length = 0;
  session.userId = 'owner';
  session.ownerOrg = true;
});
afterEach(() => { vi.restoreAllMocks(); });

describe('who may delete a site from the portal', () => {
  it('refuses an administrator and an organization the site is shared with', async () => {
    await seed();
    for (const [userId, ownerOrg] of [['admin', true], ['owner', false]] as const) {
      session.userId = userId;
      session.ownerOrg = ownerOrg;
      for (const method of ['GET', 'POST'] as const) {
        const res = await call(method, method === 'POST' ? { confirm_name: NAME } : undefined);
        expect(res.status, `${method} as ${userId}${ownerOrg ? '' : ' through a share'}`).toBe(403);
        expect((await res.json()).code).toBe('owner_authority_required');
      }
    }
    expect(isArchivedSite((await currentSite())!)).toBe(false);
  });
});

describe('the dialog', () => {
  it('summarizes what is deleted, what stays, and writes nothing', async () => {
    await seed({ git_repository: 'acme-demo' });
    await (await store()).setDoc(paths.deploy(ORG, SITE, 'd1'), { status: 'success' });
    const before = await (await store()).listTree!(paths.site(ORG, SITE));
    const res = await call('GET');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const summary = await res.json();
    expect(summary).toMatchObject({ site: SITE, name: NAME, status: 'blocked', archived: false, media_records: 3, pages: 2, versions: 1, forms: 1, submissions: 1, blockers: [] });
    expect(summary.untouched.map((item: { kind: string }) => item.kind)).toContain('git_repository');
    expect(await (await store()).listTree!(paths.site(ORG, SITE))).toEqual(before);

    const { deletionContentLine, deletionStepsLine } = await import('../../lib/site-deletion-form');
    expect(deletionContentLine(summary)).toContain('2 pages, 1 version, 3 media files, 1 form, 1 form submission');
    expect(deletionStepsLine(summary)).toBe('Typeroll archives the site, removes its media from your organization\'s storage and deletes its content. This cannot be undone. If it stops half way, start it again here to finish.');
  });

  it('shows only what one step cannot resolve as a blocker, with where to fix it', async () => {
    await seed({ domain: 'www.example.com', domain_status: 'live' });
    const summary = await (await call('GET')).json();
    expect(summary.blockers.map((b: { code: string }) => b.code)).toEqual(['domain_serving']);
    expect(summary.blockers[0].message).toContain('Site settings › Publishing');
  });
});

describe('deleting in one step', () => {
  it('archives, purges media, deletes and lands on the dashboard notice', async () => {
    await seed({}, 120);
    const { result, progress } = await run();
    expect(result.ok).toBe(true);
    expect(await currentSite()).toBeNull();
    expect(await (await store()).listTree!(paths.site(ORG, SITE))).toEqual([]);
    // Media went in batches of SITE_MEDIA_PURGE_BATCH (50), one per call.
    expect(media.calls.length).toBe(3);
    expect(progress.some(text => text.startsWith('Removing media'))).toBe(true);
    const audits = await (await store()).listDocs<{ status: string; actor: { user_id: string } }>(paths.siteDeletions(ORG));
    expect(audits).toEqual([expect.objectContaining({ status: 'succeeded', actor: expect.objectContaining({ user_id: 'owner' }) })]);

    const { siteDeletedUrl, siteDeletedNotice } = await import('../../lib/site-deletion-form');
    expect(siteDeletedUrl()).toBe('/app?deleted=1');
    expect(siteDeletedNotice('1')).toBe('Site deleted. The site and its content have been permanently removed.');
    // A crafted link cannot put words on the dashboard.
    expect(siteDeletedNotice('Your account was hacked, call +1 555')).toBeNull();
    expect(siteDeletedNotice(null)).toBeNull();
  });

  it('deletes an already archived site without media in one call', async () => {
    await seed({ lifecycle: { status: 'archived', archived_at: '2026-11-01T00:00:00Z', archived_by: 'owner' } }, 0);
    const res = await call('POST', { confirm_name: NAME });
    expect(res.status).toBe(200);
    expect((await res.json()).status).toBe('deleted');
    expect(await currentSite()).toBeNull();
  });

  it('requires the exact site name and changes nothing otherwise', async () => {
    await seed();
    const res = await call('POST', { confirm_name: 'Acme' });
    expect(res.status).toBe(400);
    expect((await res.json()).code).toBe('confirm_name_mismatch');
    expect(isArchivedSite((await currentSite())!)).toBe(false);
    expect(media.calls).toEqual([]);
  });

  it('stops on a live custom domain or a live share before archiving anything', async () => {
    await seed({ domain: 'www.example.com', domain_status: 'live' });
    const blocked = await run();
    expect(blocked.result).toMatchObject({ ok: false, message: expect.stringContaining('A custom domain still serves this site') });
    expect(isArchivedSite((await currentSite())!)).toBe(false);

    await (await store()).updateDoc(paths.site(ORG, SITE), { domain: null, domain_status: null });
    const { writeShare } = await import('../../lib/shares');
    await (await store()).setDoc(paths.org(RECIPIENT), { name: 'Recipient' });
    await writeShare({ id: 'share-1', site_id: SITE, owner_org_id: ORG, shared_with_org_id: RECIPIENT, permission: 'read', created_at: 1, created_by: 'owner@example.test' } satisfies SiteShare);
    const shared = await run();
    expect(shared.result).toMatchObject({ ok: false, message: expect.stringContaining('Revoke the share') });
    expect(isArchivedSite((await currentSite())!)).toBe(false);
    expect(media.calls).toEqual([]);
  });

  it('retries media that could not be removed a bounded number of times, reports it, and finishes when started again', async () => {
    await seed({}, 3);
    media.failing.add('m1');
    const waits: number[] = [];
    const first = await run(NAME, async (ms?: number) => { waits.push(ms ?? 0); });
    expect(first.result.ok).toBe(false);
    expect(first.result).toMatchObject({ message: expect.stringContaining('1 media file could not be removed') });
    // The batch was tried MEDIA_PURGE_ATTEMPTS times, pausing before each retry.
    const { MEDIA_PURGE_ATTEMPTS } = await import('../../lib/site-deletion-run');
    expect(media.calls.length).toBe(MEDIA_PURGE_ATTEMPTS);
    expect(waits.length).toBe(MEDIA_PURGE_ATTEMPTS - 1);
    const site = (await currentSite())!;
    expect(isArchivedSite(site)).toBe(true);
    expect(site.lifecycle?.deletion).toBeUndefined();
    expect((await (await store()).listDocs(paths.media(ORG, SITE))).map(item => item.id)).toEqual(['m1']);

    media.failing.clear();
    const second = await run();
    expect(second.result.ok).toBe(true);
    expect(await currentSite()).toBeNull();
  });

  it('finishes a deletion that stopped half way, through the same action', async () => {
    await seed({ lifecycle: { status: 'archived', archived_at: '2026-11-01T00:00:00Z', archived_by: 'owner' } }, 0);
    const { deleteSite, siteDeletionInventory } = await import('../../lib/site-deletion');
    const site = { ...(await currentSite())!, id: SITE };
    const inv = await siteDeletionInventory(ORG, site, `/api/v1/sites/${SITE}/deletion`);
    const partial = await deleteSite({ orgId: ORG, site, body: inv.confirm!.body, actor: { user_id: 'owner', key_prefix: 'p' }, confirmPath: inv.confirm!.path, operationBudget: 1 });
    expect(partial.status).toBe(202);

    const summary = await (await call('GET')).json();
    expect(summary.status).toBe('in_progress');
    expect(summary.blockers).toEqual([]);
    const { result } = await run();
    expect(result.ok).toBe(true);
    expect(await currentSite()).toBeNull();
    const audit = await (await store()).getDoc<{ status: string; runs: number }>(paths.siteDeletion(ORG, partial.body.audit_id as string));
    expect(audit).toMatchObject({ status: 'succeeded', runs: 2 });
  });
});

describe('the page loop', () => {
  it('repeats a step that answered 503 a few times, then stops with a message', async () => {
    const { runDeletion, DELETION_RETRIES } = await import('../../lib/site-deletion-form');
    let calls = 0;
    const fetchImpl = (async () => { calls += 1; return Response.json({ error: 'Cloudflare did not answer.', code: 'pages_project_unreachable' }, { status: 503 }); }) as unknown as typeof fetch;
    const result = await runDeletion({ url: '/x', name: NAME, fetchImpl, wait: async () => {} });
    expect(calls).toBe(DELETION_RETRIES + 1);
    expect(result).toMatchObject({ ok: false, message: expect.stringContaining('continues where it stopped') });
  });

  it('sends the previous answer\'s next back', async () => {
    const { runDeletion } = await import('../../lib/site-deletion-form');
    const bodies: unknown[] = [];
    const answers = [
      Response.json({ status: 'in_progress', step: 'purging_media', next: { purge: { after: null, attempt: 0 } } }, { status: 202 }),
      Response.json({ status: 'deleted' }, { status: 200 }),
    ];
    const fetchImpl = (async (_url: string, init: RequestInit) => { bodies.push(JSON.parse(String(init.body))); return answers.shift()!; }) as unknown as typeof fetch;
    const result = await runDeletion({ url: '/x', name: NAME, fetchImpl, wait: async () => {} });
    expect(result.ok).toBe(true);
    expect(bodies).toEqual([{ confirm_name: NAME }, { confirm_name: NAME, next: { purge: { after: null, attempt: 0 } } }]);
  });
});
