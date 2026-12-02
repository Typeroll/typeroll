import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { finalizeDirectUpload } from '../../lib/builds/upload';

// A synthetic direct upload receipt and provider; no request leaves the test.
const html = Buffer.from('<h1>Synthetic</h1>');
const receipt = { format: 1, files: { 'index.html': { sha256: createHash('sha256').update(html).digest('hex'), size: html.length } },
  manifest: { '/index.html': 'a'.repeat(32) }, controls: {} } as any;
const target = { account: 'a'.repeat(32), project: 'typeroll-synthetic', branch: 'main', commit: 'b'.repeat(40) };
const root = `/accounts/${target.account}/pages/projects/${target.project}`;
const accepted = { id: 'accepted', project_name: target.project, environment: 'production', deployment_trigger: { metadata: { commit_hash: target.commit, branch: 'main' } } };

function provider(history: any[]) {
  return vi.fn(async (route: string, options?: any) => {
    if (options?.method === 'POST') return { id: 'created' };
    if (route.startsWith(`${root}/deployments?`)) return history;
    throw new Error(`unexpected ${route}`);
  });
}

describe('finalizeDirectUpload', () => {
  it('creates the deployment at once when no earlier attempt can have reached the POST', async () => {
    const client = provider([accepted]);
    expect(await finalizeDirectUpload(client as any, target, receipt, { recover: false })).toEqual({ id: 'created' });
    expect(client.mock.calls.map(([route, options]) => [route, options?.method])).toEqual([[`${root}/deployments`, 'POST']]);
  });

  it('returns a deployment an earlier attempt created instead of creating a duplicate', async () => {
    const client = provider([{ ...accepted, id: 'skipped', is_skipped: true }, accepted]);
    expect(await finalizeDirectUpload(client as any, target, receipt, { recover: true })).toMatchObject({ id: 'accepted' });
    expect(client.mock.calls.some(([, options]) => options?.method === 'POST')).toBe(false);
  });

  it('searches by default, and creates the deployment only when none matches', async () => {
    const client = provider([{ ...accepted, deployment_trigger: { metadata: { commit_hash: 'c'.repeat(40), branch: 'main' } } }]);
    expect(await finalizeDirectUpload(client as any, target, receipt)).toEqual({ id: 'created' });
    expect(client.mock.calls.map(([route, options]) => [route, options?.method])).toEqual([[`${root}/deployments?per_page=25&page=1`, undefined], [`${root}/deployments`, 'POST']]);
  });

  it('validates the receipt before any provider request', async () => {
    const client = provider([]);
    await expect(finalizeDirectUpload(client as any, target, { ...receipt, manifest: {} }, { recover: false })).rejects.toThrow();
    expect(client).not.toHaveBeenCalled();
  });
});
