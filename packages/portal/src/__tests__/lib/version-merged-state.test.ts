// A merged branch stays in the version list (portal picker, API, MCP read the
// same list) and says that it was merged: `last_merged_at` on its record.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';
import { getStore } from '../../lib/datastore';
import { listSiteVersions, vstore } from '../../lib/version-store';
import { promoteBranch } from '../../lib/version-promote';
import { currentVersions, versionMeta } from '../../components/VersionPicker';

const ORG = 'merged-state-test', SITE = 'site', BRANCH = 'redesign';
const branch = async () => (await listSiteVersions(ORG, SITE)).find(version => version.id === BRANCH);

beforeEach(async () => {
  makeTmpFixtures(); await resetDatastore();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  await getStore().setDoc(paths.version(ORG, SITE, BRANCH), { name: 'Redesign', kind: 'branch', base_version_id: 'main', created_at: '2026-01-01T00:00:00Z', robots_blocked: true });
  await getStore().setDoc(paths.page(ORG, SITE, 'home'), { title: 'Home', slug: 'home', status: 'published', blocks: [] });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a merged branch', () => {
  it('is listed without last_merged_at before any merge', async () => {
    expect(await branch()).toMatchObject({ id: BRANCH, kind: 'branch' });
    expect(await branch()).not.toHaveProperty('last_merged_at');
  });

  it('stays in the list after a merge, with when it was merged', async () => {
    await vstore.writePage(ORG, SITE, BRANCH, 'home', { title: 'New home' }, { actor: 'portal', actorId: 'tester' });
    const applied = await promoteBranch(ORG, SITE, BRANCH, 'main', 'tester');
    expect(applied.totalChanges).toBe(1);
    expect((await listSiteVersions(ORG, SITE)).map(version => version.id)).toEqual(['main', BRANCH]);
    expect(await branch()).toMatchObject({ id: BRANCH, name: 'Redesign', kind: 'branch', base_version_id: 'main', robots_blocked: true, last_merged_at: '2026-01-01T12:00:00.000Z' });
    // Main carries no merge state of its own.
    expect((await listSiteVersions(ORG, SITE))[0]).not.toHaveProperty('last_merged_at');
  });

  it('is not marked by a merge that applied nothing', async () => {
    expect((await promoteBranch(ORG, SITE, BRANCH, 'main', 'tester')).totalChanges).toBe(0);
    expect(await branch()).not.toHaveProperty('last_merged_at');
  });

  it('creates no version record for a branch id that has none', async () => {
    await promoteBranch(ORG, SITE, 'ghost', 'main', 'tester');
    expect(await getStore().getDoc(paths.version(ORG, SITE, 'ghost'))).toBeNull();
  });
});

describe('the version picker', () => {
  it('says that a branch was merged', () => {
    expect(versionMeta({ kind: 'main' })).toBe('production');
    expect(versionMeta({ kind: 'branch' })).toBe('branch');
    expect(versionMeta({ kind: 'branch', robots_blocked: true })).toBe('branch · robots-blocked');
    expect(versionMeta({ kind: 'branch', robots_blocked: true, last_merged_at: '2026-01-01T12:00:00.000Z' })).toBe('branch · merged · robots-blocked');
  });

  it('reads its list from the versions API, and keeps what it has when that cannot be read', async () => {
    const asked: string[] = [];
    const versions = [{ id: 'main', name: 'Main', kind: 'main' }, { id: BRANCH, name: 'Redesign', kind: 'branch', last_merged_at: '2026-01-01T12:00:00.000Z' }];
    expect(await currentVersions('my site', (async (url: RequestInfo | URL) => { asked.push(String(url)); return Response.json({ versions }); }) as typeof fetch)).toEqual(versions);
    expect(asked).toEqual(['/api/sites/my%20site/versions']);
    expect(await currentVersions('site', (async () => Response.json({ error: 'no' }, { status: 403 })) as typeof fetch)).toBeNull();
    expect(await currentVersions('site', (async () => Response.json({ versions: [] })) as typeof fetch)).toBeNull();
    expect(await currentVersions('site', (async () => { throw new Error('offline'); }) as typeof fetch)).toBeNull();
  });
});
