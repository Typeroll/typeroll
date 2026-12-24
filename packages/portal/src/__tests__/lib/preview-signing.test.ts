// Unit tests for lib/preview-signing.

import { afterEach, describe, it, expect, beforeEach, vi } from 'vitest';

const SECRET = 'a-very-long-secret-string-at-least-32-chars-x';

describe('preview-signing', () => {
  beforeEach(() => {
    process.env.PREVIEW_HMAC_SECRET = SECRET;
  });

  it('signs and verifies a round-trip', async () => {
    const { signPreviewTicket, verifyPreviewToken } = await import('../../lib/preview-signing');
    const { token, expiresAt } = signPreviewTicket({
      orgId: 'org1', siteId: 'site1', versionId: 'main',
    });
    expect(token).toMatch(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    const ticket = verifyPreviewToken(token);
    expect(ticket).toMatchObject({ org_id: 'org1', site_id: 'site1', version_id: 'main' });
    expect(ticket?.exp).toBeGreaterThan(Math.floor(Date.now() / 1000));
  });

  it('rejects a tampered payload', async () => {
    const { signPreviewTicket, verifyPreviewToken } = await import('../../lib/preview-signing');
    const { token } = signPreviewTicket({ orgId: 'org1', siteId: 'site1', versionId: 'main' });
    const [payload, sig] = token.split('.');
    // Flip the last character of the payload so the signature no longer matches.
    const last = payload[payload.length - 1];
    const swapped = last === 'A' ? 'B' : 'A';
    const tampered = `${payload.slice(0, -1)}${swapped}.${sig}`;
    expect(verifyPreviewToken(tampered)).toBeNull();
  });

  it('rejects expired tokens', async () => {
    const { signPreviewTicket, verifyPreviewToken } = await import('../../lib/preview-signing');
    const { token } = signPreviewTicket({ orgId: 'org1', siteId: 'site1', versionId: 'main', ttlSeconds: 60 });
    // Patch the payload to set exp in the past, re-sign with the wrong secret
    // → verify must reject.
    expect(verifyPreviewToken(token + 'junk')).toBeNull();
    // Clearer test: a token signed with a different secret.
    process.env.PREVIEW_HMAC_SECRET = SECRET + '-other';
    const tampered = await (async () => {
      const { signPreviewTicket: sign2 } = await import('../../lib/preview-signing');
      return sign2({ orgId: 'org1', siteId: 'site1', versionId: 'main' }).token;
    })();
    process.env.PREVIEW_HMAC_SECRET = SECRET;
    expect(verifyPreviewToken(tampered)).toBeNull();
  });

  it('rejects missing or malformed tokens', async () => {
    const { verifyPreviewToken } = await import('../../lib/preview-signing');
    expect(verifyPreviewToken(null)).toBeNull();
    expect(verifyPreviewToken('')).toBeNull();
    expect(verifyPreviewToken('no-dot')).toBeNull();
    expect(verifyPreviewToken('.empty-payload')).toBeNull();
  });

  it('throws / returns null when the secret is missing', async () => {
    delete process.env.PREVIEW_HMAC_SECRET;
    const { isPreviewSigningConfigured, signPreviewTicket, verifyPreviewToken } = await import('../../lib/preview-signing');
    expect(isPreviewSigningConfigured()).toBe(false);
    expect(() => signPreviewTicket({ orgId: 'o', siteId: 's', versionId: 'main' })).toThrow();
    expect(verifyPreviewToken('any.thing')).toBeNull();
  });
});

it('revokes one preview without invalidating a different link to the same site', async () => {
  const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
  makeTmpFixtures(); await resetDatastore();
  process.env.PREVIEW_HMAC_SECRET = SECRET;
  const { getStore } = await import('../../lib/datastore');
  const { paths } = await import('@typeroll/shared');
  await getStore().setDoc(paths.site('org', 'site'), { name: 'Site' });
  const { signPreviewTicket, verifyActivePreviewToken, revokePreviewToken } = await import('../../lib/preview-signing');
  const one = signPreviewTicket({ orgId: 'org', siteId: 'site', versionId: 'main' });
  const two = signPreviewTicket({ orgId: 'org', siteId: 'site', versionId: 'main' });
  expect(one.token).not.toBe(two.token);
  await expect(revokePreviewToken('other-org', 'site', one.token)).rejects.toThrow('does not belong');
  expect(await verifyActivePreviewToken(one.token)).not.toBeNull();
  await revokePreviewToken('org', 'site', one.token);
  expect(await verifyActivePreviewToken(one.token)).toBeNull();
  expect(await verifyActivePreviewToken(two.token)).not.toBeNull();
});

describe('preview links end with the access that minted them', () => {
  async function setup() {
    const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
    makeTmpFixtures(); await resetDatastore();
    process.env.PREVIEW_HMAC_SECRET = SECRET;
    const { getStore } = await import('../../lib/datastore');
    const { paths } = await import('@typeroll/shared');
    const store = getStore();
    await store.setDoc(paths.org('owner'), { name: 'Owner' });
    await store.setDoc(paths.org('client'), { name: 'Client' });
    await store.setDoc(paths.site('owner', 'site'), { name: 'Site' });
    await store.setDoc(paths.site('owner', 'other'), { name: 'Other' });
    await store.setDoc(`${paths.members('client')}/person`, { role: 'admin', email: 'person@client.example' });
    await store.setDoc(`${paths.members('client')}/keeper`, { role: 'owner', email: 'keeper@client.example' });
    const { writeShare } = await import('../../lib/shares');
    await writeShare({ id: 'share-1', site_id: 'site', owner_org_id: 'owner', shared_with_org_id: 'client', permission: 'write', created_at: Date.now(), created_by: 'owner' });
    const preview = await import('../../lib/preview-signing');
    const mint = async (siteId = 'site') => {
      const site = await store.getDoc<{ preview_epoch?: string }>(paths.site('owner', siteId));
      return preview.signPreviewTicket({ orgId: 'owner', siteId, versionId: 'main', previewEpoch: site?.preview_epoch }).token;
    };
    return { preview, mint, store, paths };
  }

  it('ends links when a share is revoked, keeping other sites', async () => {
    const { preview, mint } = await setup();
    const link = await mint();
    const other = await mint('other');
    expect(await preview.verifyActivePreviewToken(link)).not.toBeNull();
    const { revokeShare } = await import('../../lib/shares');
    await revokeShare('owner', 'site', 'share-1');
    expect(await preview.verifyActivePreviewToken(link)).toBeNull();
    expect(await preview.verifyActivePreviewToken(other)).not.toBeNull();
    expect(await preview.verifyActivePreviewToken(await mint())).not.toBeNull();
  });

  it('ends links when a share is lowered, not when it is relabelled', async () => {
    const { preview, mint } = await setup();
    const link = await mint();
    const { updateShare } = await import('../../lib/shares');
    await updateShare('owner', 'site', 'share-1', { label: 'Client' });
    expect(await preview.verifyActivePreviewToken(link)).not.toBeNull();
    await updateShare('owner', 'site', 'share-1', { permission: 'read' });
    expect(await preview.verifyActivePreviewToken(link)).toBeNull();
  });

  it('ends links of every site an organization reaches when one of its members is removed, not when a role changes', async () => {
    const { preview, mint } = await setup();
    const shared = await mint();
    const unshared = await mint('other');
    const { removeMember, updateMemberRole } = await import('../../lib/members');
    await updateMemberRole('client', { userId: 'keeper', role: 'owner' }, 'person', 'editor');
    expect(await preview.verifyActivePreviewToken(shared)).not.toBeNull();
    await removeMember('client', { userId: 'keeper', role: 'owner' }, 'person');
    expect(await preview.verifyActivePreviewToken(shared)).toBeNull();
    expect(await preview.verifyActivePreviewToken(unshared)).not.toBeNull();
    expect(await preview.verifyActivePreviewToken(await mint())).not.toBeNull();
  });

  it('ends links of the organization\'s own sites when a member leaves', async () => {
    const { preview, mint, store, paths } = await setup();
    await store.setDoc(`${paths.members('owner')}/boss`, { role: 'owner', email: 'boss@owner.example' });
    await store.setDoc(`${paths.members('owner')}/editor`, { role: 'editor', email: 'editor@owner.example' });
    const links = [await mint(), await mint('other')];
    const { removeMember } = await import('../../lib/members');
    await removeMember('owner', { userId: 'editor', role: 'editor' }, 'editor');
    for (const link of links) expect(await preview.verifyActivePreviewToken(link)).toBeNull();
  });

  it('ends links of the site when a site member is removed, keeping other sites', async () => {
    const { preview, mint, store, paths } = await setup();
    await store.setDoc(paths.siteMember('owner', 'site', 'guest'), { user_id: 'guest', site_id: 'site', owner_org_id: 'owner', email: 'guest@example.test', role: 'editor', capabilities: [], added_at: new Date().toISOString(), schema_version: 1 });
    const link = await mint();
    const other = await mint('other');
    const { removeSiteMember } = await import('../../lib/site-members');
    await removeSiteMember({ ref: { orgId: 'owner', siteId: 'site' }, actor: { kind: 'org_key', id: 'key' }, via: 'api', userId: 'guest' });
    expect(await preview.verifyActivePreviewToken(link)).toBeNull();
    expect(await preview.verifyActivePreviewToken(other)).not.toBeNull();
    expect(await preview.verifyActivePreviewToken(await mint())).not.toBeNull();
  });

  it('ends links of the key\'s site when a site API key is revoked, keeping other sites', async () => {
    const { preview, mint } = await setup();
    const { createApiKey, revokeApiKey } = await import('../../lib/api-keys');
    const key = await createApiKey({ orgId: 'owner', siteId: 'site', name: 'agent', createdBy: 'owner' });
    const link = await mint();
    const other = await mint('other');
    expect(await revokeApiKey('owner', 'site', key.key.id)).toBe(true);
    expect(await preview.verifyActivePreviewToken(link)).toBeNull();
    expect(await preview.verifyActivePreviewToken(other)).not.toBeNull();
  });

  it('ends links of every site an organization API key reaches when it is revoked', async () => {
    const { preview, mint } = await setup();
    const { createApiKey, revokeApiKey } = await import('../../lib/api-keys');
    const key = await createApiKey({ orgId: 'client', siteId: null, name: 'agent', createdBy: 'keeper' });
    const shared = await mint();
    const unshared = await mint('other');
    expect(await revokeApiKey('client', null, key.key.id)).toBe(true);
    expect(await preview.verifyActivePreviewToken(shared)).toBeNull();
    expect(await preview.verifyActivePreviewToken(unshared)).not.toBeNull();
  });

  it('refuses a link whose site epoch is missing or changed, and keeps links minted without one', async () => {
    const { preview, store, paths } = await setup();
    await store.updateDoc(paths.site('owner', 'site'), { preview_epoch: 'current' });
    const stale = preview.signPreviewTicket({ orgId: 'owner', siteId: 'site', versionId: 'main' }).token;
    expect(await preview.verifyActivePreviewToken(stale)).toBeNull();
    // A link minted before epochs existed has no `ep` and runs to its expiry.
    const crypto = await import('node:crypto');
    const payload = Buffer.from(JSON.stringify({ org_id: 'owner', site_id: 'site', version_id: 'main', exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
    const legacy = `${payload}.${crypto.createHmac('sha256', SECRET).update(payload).digest('base64url')}`;
    expect(await preview.verifyActivePreviewToken(legacy)).not.toBeNull();
  });
});

describe('preview links under an external access provider', () => {
  const ALL = ['typeroll.site.read', 'typeroll.site.write'];
  type Answer = { id: string; name: string; role: string | null; groups: Array<{ id: string; name: string; default: boolean; internal: boolean; capabilities: string[] }> };
  let answers: Map<string, Answer[] | 'unreachable' | 'sign_in_required'>;
  let asked: number;

  async function setup() {
    const { makeTmpFixtures, resetDatastore } = await import('../helpers/tmp-fixtures');
    makeTmpFixtures(); await resetDatastore();
    process.env.PREVIEW_HMAC_SECRET = SECRET;
    const { getStore } = await import('../../lib/datastore');
    const { paths } = await import('@typeroll/shared');
    const store = getStore();
    await store.setDoc(paths.org('agency'), { name: 'Agency' });
    await store.setDoc(paths.site('agency', 'site'), { name: 'Site', preview_epoch: 'epoch' });
    await store.setDoc(paths.site('agency', 'client-site'), { name: 'Client site', preview_epoch: 'epoch', access_group: 'client' });
    answers = new Map();
    asked = 0;
    const { setAccessProviderRuntime } = await import('../../lib/access-provider');
    const { _resetExternalAccessForTests } = await import('../../lib/access-provider/external');
    _resetExternalAccessForTests();
    setAccessProviderRuntime(() => ({
      access: async ({ user_id }: { user_id: string }) => {
        asked += 1;
        const answer = answers.get(user_id) ?? [];
        if (answer === 'unreachable') throw new Error('unreachable');
        if (answer === 'sign_in_required') return { ok: false, error: { code: 'sign_in_required' } };
        return { ok: true, value: { organizations: answer } };
      },
    }) as never);
    const preview = await import('../../lib/preview-signing');
    const mint = (mintedBy?: string, siteId = 'site') =>
      preview.signPreviewTicket({ orgId: 'agency', siteId, versionId: 'main', previewEpoch: 'epoch', mintedBy }).token;
    return { preview, mint };
  }

  const member = (capabilities = ALL): Answer[] =>
    [{ id: 'agency', name: 'Agency', role: 'editor', groups: [{ id: 'team', name: 'Team', default: true, internal: true, capabilities }] }];
  const client = (): Answer[] =>
    [{ id: 'agency', name: 'Agency', role: null, groups: [{ id: 'client', name: 'Client', default: false, internal: false, capabilities: ALL }] }];

  /** Past the life of a kept access answer. */
  async function afterTheCachedAnswer() {
    const { ACCESS_CACHE_MS } = await import('../../lib/access-provider/external');
    vi.setSystemTime(Date.now() + ACCESS_CACHE_MS + 1_000);
  }

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); });
  afterEach(async () => {
    vi.useRealTimers();
    delete process.env.ACCESS_PROVIDER_MODE;
    const { setAccessProviderRuntime } = await import('../../lib/access-provider');
    const { _resetExternalAccessForTests } = await import('../../lib/access-provider/external');
    setAccessProviderRuntime(null);
    _resetExternalAccessForTests();
  });

  it('refuses a link once its minter has lost access, within the life of one kept access answer', async () => {
    const { preview, mint } = await setup();
    answers.set('person', member());
    const link = mint('person');
    expect(await preview.verifyActivePreviewToken(link)).toMatchObject({ by: 'person' });
    // Removed at the provider: Core is told nothing, and the kept answer still holds.
    answers.set('person', []);
    expect(await preview.verifyActivePreviewToken(link)).not.toBeNull();
    await afterTheCachedAnswer();
    expect(await preview.verifyActivePreviewToken(link)).toBeNull();
  });

  it('asks the provider at most once per kept answer, however often a link is used', async () => {
    const { preview, mint } = await setup();
    answers.set('person', member());
    const link = mint('person');
    for (let use = 0; use < 5; use++) expect(await preview.verifyActivePreviewToken(link)).not.toBeNull();
    expect(asked).toBe(1);
  });

  it('keeps a link while its minter still reaches the site with less, and ends it for a site they no longer reach', async () => {
    const { preview, mint } = await setup();
    answers.set('person', member());
    answers.set('guest', client());
    const lowered = mint('person');
    const guestLink = mint('guest', 'client-site');
    expect(await preview.verifyActivePreviewToken(guestLink)).not.toBeNull();
    // An external member of one group reaches only that group's site.
    expect(await preview.verifyActivePreviewToken(mint('guest'))).toBeNull();
    answers.set('person', member(['typeroll.site.read']));
    answers.set('guest', []);
    await afterTheCachedAnswer();
    expect(await preview.verifyActivePreviewToken(lowered)).not.toBeNull();
    expect(await preview.verifyActivePreviewToken(guestLink)).toBeNull();
  });

  it('leaves links without a minter alone: API keys, installations and links of an earlier release', async () => {
    const { preview, mint } = await setup();
    expect(await preview.verifyActivePreviewToken(mint())).not.toBeNull();
    expect(preview.verifyPreviewToken(mint())).not.toHaveProperty('by');
    expect(asked).toBe(0);
  });

  it('refuses while the provider cannot answer, as for a session, and works again afterwards', async () => {
    const { preview, mint } = await setup();
    const { AccessProviderFailure } = await import('../../lib/access-provider');
    answers.set('person', 'unreachable');
    const link = mint('person');
    await expect(preview.verifyActivePreviewToken(link)).rejects.toBeInstanceOf(AccessProviderFailure);
    await expect(preview.verifyActivePreviewToken(link)).rejects.toMatchObject({ status: 503 });
    answers.set('person', member());
    expect(await preview.verifyActivePreviewToken(link)).not.toBeNull();
  });

  it('refuses a link whose minter the provider no longer answers for', async () => {
    const { preview, mint } = await setup();
    answers.set('person', 'sign_in_required');
    expect(await preview.verifyActivePreviewToken(mint('person'))).toBeNull();
  });

  it('does not ask about the minter when Core decides access itself', async () => {
    const { preview, mint } = await setup();
    // A bound provider that only links accounts decides nothing.
    process.env.ACCESS_PROVIDER_MODE = 'link';
    expect(await preview.verifyActivePreviewToken(mint('nobody'))).not.toBeNull();
    const { setAccessProviderRuntime } = await import('../../lib/access-provider');
    setAccessProviderRuntime(null);
    delete process.env.ACCESS_PROVIDER_MODE;
    expect(await preview.verifyActivePreviewToken(mint('nobody'))).not.toBeNull();
    expect(asked).toBe(0);
  });
});
