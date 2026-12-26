// The Organization's own AI key: write-only encrypted storage, verification
// with Anthropic (mocked fetch), Site access and resolution. There is no
// platform key and no environment fallback.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import type { OrganizationAiSettings } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const ORG = 'org-a';
const OTHER = 'org-b';
const FAKE_KEY = 'sk-ant-api03-FAKE-test-key-not-real-0000WXYZ';
const actor = { userId: 'owner-user', email: 'owner@example.test' };

function anthropicAnswers(status: number) {
  return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ data: [] }), { status }));
}

async function lib() { return import('../../lib/ai/organization-ai'); }
async function store() { return (await import('../../lib/datastore')).getStore(); }

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('ANTHROPIC_BASE_URL', '');
  const s = await store();
  for (const [org, site] of [[ORG, 'alpha'], [ORG, 'beta'], [OTHER, 'gamma']]) {
    await s.setDoc(paths.site(org, site), { name: site.toUpperCase(), created_at: '2026-01-01' });
  }
});
afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('storing the key', () => {
  it('verifies with Anthropic, stores it encrypted and bound to the organization, and never returns it', async () => {
    const { setAiKey, aiSettingsSummary } = await lib();
    const fetchImpl = anthropicAnswers(200);
    const summary = await setAiKey(ORG, actor, `  ${FAKE_KEY}  `, fetchImpl as never);

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('https://api.anthropic.com/v1/models?limit=1');
    expect((init!.headers as Record<string, string>)['x-api-key']).toBe(FAKE_KEY);
    expect((init!.headers as Record<string, string>)['anthropic-version']).toBe('2023-06-01');

    const stored = await (await store()).getDoc<OrganizationAiSettings>(paths.organizationAiSettings(ORG));
    expect(stored!.encrypted_api_key!.startsWith('v1.')).toBe(true);
    expect(JSON.stringify(stored)).not.toContain(FAKE_KEY);
    expect(stored).toMatchObject({ provider: 'anthropic', key_last4: 'WXYZ', key_set_by: 'owner-user', key_set_by_email: 'owner@example.test' });

    // A first key starts with no Sites selected.
    expect(summary).toMatchObject({ configured: true, key: { last4: 'WXYZ', verified: true }, site_access: { mode: 'selected', site_ids: [] } });
    expect(summary.sites.every((site) => !site.ai_enabled)).toBe(true);
    expect(JSON.stringify(summary)).not.toContain(FAKE_KEY);
    expect(JSON.stringify(summary)).not.toContain(stored!.encrypted_api_key!);
    expect(JSON.stringify(await aiSettingsSummary(ORG))).not.toContain('encrypted');
  });

  it('refuses a key Anthropic rejects and stores nothing', async () => {
    const { setAiKey, readAiSettings } = await lib();
    for (const status of [401, 403]) {
      await expect(setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(status) as never))
        .rejects.toMatchObject({ status: 422, code: 'ai_key_rejected' });
    }
    expect(await readAiSettings(ORG)).toBeNull();
  });

  it('refuses instead of storing an unverified key when Anthropic cannot be reached', async () => {
    const { setAiKey, readAiSettings } = await lib();
    const offline = vi.fn(async () => { throw new TypeError('fetch failed'); });
    const error = await setAiKey(ORG, actor, FAKE_KEY, offline as never).catch((e) => e);
    expect(error).toMatchObject({ status: 502, code: 'ai_key_unverified' });
    expect(error.message).not.toContain(FAKE_KEY);
    await expect(setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(529) as never)).rejects.toMatchObject({ code: 'ai_key_unverified' });
    expect(await readAiSettings(ORG)).toBeNull();
  });

  it('validates the input and requires encrypted secret storage', async () => {
    const { setAiKey } = await lib();
    const fetchImpl = anthropicAnswers(200);
    await expect(setAiKey(ORG, actor, '', fetchImpl as never)).rejects.toMatchObject({ code: 'api_key_required' });
    await expect(setAiKey(ORG, actor, 'short', fetchImpl as never)).rejects.toMatchObject({ code: 'api_key_invalid_format' });
    await expect(setAiKey(ORG, actor, 'sk-ant with spaces in the middle', fetchImpl as never)).rejects.toMatchObject({ code: 'api_key_invalid_format' });
    vi.stubEnv('INTEGRATIONS_SECRET_KEY', '');
    await expect(setAiKey(ORG, actor, FAKE_KEY, fetchImpl as never)).rejects.toMatchObject({ status: 503, code: 'encryption_unavailable' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('keeps Site access when the key is replaced and resets it when the key is removed', async () => {
    const { setAiKey, setAiSiteAccess, removeAiKey, readAiSettings } = await lib();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await setAiSiteAccess(ORG, actor, { mode: 'selected', site_ids: ['alpha'] });
    const replaced = await setAiKey(ORG, actor, `${FAKE_KEY.slice(0, -4)}NEW1`, anthropicAnswers(200) as never);
    expect(replaced.site_access).toEqual({ mode: 'selected', site_ids: ['alpha'] });
    expect(replaced.key!.last4).toBe('NEW1');
    const removed = await removeAiKey(ORG, actor);
    expect(removed).toMatchObject({ configured: false, key: null, site_access: { mode: 'selected', site_ids: [] } });
    expect((await readAiSettings(ORG))!.encrypted_api_key).toBeNull();
  });
});

describe('second check of the assistant’s changes', () => {
  it('is on by default, switches off and on, and is what the conversation reads', async () => {
    const { setAiKey, setAiReview, readAiSettings, aiSettingsSummary, settingsReviewChanges } = await lib();
    // Nothing stored yet: the summary still answers with the default.
    expect((await aiSettingsSummary(ORG)).review_changes).toBe(true);
    expect(settingsReviewChanges(null)).toBe(true);
    const first = await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    expect(first.review_changes).toBe(true);
    expect((await readAiSettings(ORG))!.review_changes).toBeUndefined();

    const off = await setAiReview(ORG, { userId: 'admin-user' }, { review_changes: false });
    expect(off.review_changes).toBe(false);
    const stored = (await readAiSettings(ORG))!;
    expect(stored).toMatchObject({ review_changes: false, updated_by: 'admin-user', key_last4: 'WXYZ' });
    // The exact expression lib/chat/conversations.ts sends with a turn.
    expect(stored.review_changes !== false).toBe(false);
    expect(settingsReviewChanges(stored)).toBe(false);
    // The key and the Site choice are untouched.
    expect(off).toMatchObject({ configured: true, key: { last4: 'WXYZ' }, site_access: { mode: 'selected', site_ids: [] } });

    const on = await setAiReview(ORG, actor, { review_changes: true });
    expect(on.review_changes).toBe(true);
    expect((await readAiSettings(ORG))!.review_changes).toBe(true);
  });

  it('needs a key and accepts only a boolean', async () => {
    const { setAiKey, setAiReview, readAiSettings } = await lib();
    await expect(setAiReview(ORG, actor, { review_changes: false })).rejects.toMatchObject({ status: 409, code: 'ai_key_required' });
    expect(await readAiSettings(ORG)).toBeNull();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    for (const input of [undefined, null, false, 'false', [], {}, { review_changes: 'false' }, { review_changes: 0 }, { review_changes: null }, { review_changes: false, site_access: { mode: 'all' } }]) {
      await expect(setAiReview(ORG, actor, input)).rejects.toMatchObject({ status: 400, code: 'invalid_review_changes' });
    }
    expect((await readAiSettings(ORG))!.review_changes).toBeUndefined();
  });

  it('is kept when the key is replaced, reset when it is removed, and separate per organization', async () => {
    const { setAiKey, setAiReview, setAiSiteAccess, removeAiKey, readAiSettings, aiSettingsSummary } = await lib();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await setAiKey(OTHER, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await setAiReview(ORG, actor, { review_changes: false });
    expect((await aiSettingsSummary(OTHER)).review_changes).toBe(true);
    // Choosing Sites does not touch it.
    expect((await setAiSiteAccess(ORG, actor, { mode: 'all' })).review_changes).toBe(false);

    const replaced = await setAiKey(ORG, actor, `${FAKE_KEY.slice(0, -4)}NEW1`, anthropicAnswers(200) as never);
    expect(replaced).toMatchObject({ review_changes: false, key: { last4: 'NEW1' }, site_access: { mode: 'all' } });
    expect((await readAiSettings(ORG))!.review_changes).toBe(false);

    const removed = await removeAiKey(ORG, actor);
    expect(removed.review_changes).toBe(true);
    expect((await readAiSettings(ORG))!.review_changes).toBeUndefined();
    // A new key after removal starts with the default again.
    expect((await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never)).review_changes).toBe(true);
  });
});

describe('model families', () => {
  async function models() { return import('../../lib/ai/models'); }

  it('defaults to Claude Sonnet and Haiku and lists the catalog\'s newest families with model and list price', async () => {
    const { aiSettingsSummary, setAiKey } = await lib();
    const { familyModel, modelFamilies } = await models();
    for (const summary of [await aiSettingsSummary(ORG), await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never)]) {
      expect(summary.models.assistant).toEqual({ family: 'claude-sonnet', model: familyModel('claude-sonnet').id, name: familyModel('claude-sonnet').name });
      expect(summary.models.review).toEqual({ family: 'claude-haiku', model: familyModel('claude-haiku').id, name: familyModel('claude-haiku').name });
      // Read from the catalog, never a list in the code: the families of each provider's newest generation.
      expect(summary.models.families.map((family) => family.id)).toEqual(modelFamilies().filter((family) => family.current).map((family) => family.id));
      expect(summary.models.families.map((family) => family.id)).toEqual(expect.arrayContaining(['claude-opus', 'claude-sonnet', 'claude-haiku', 'gpt-sol']));
      for (const family of summary.models.families) {
        const model = familyModel(family.id);
        expect(family).toMatchObject({ model: model.id, name: model.name, price: { input: model.price.input, output: model.price.output } });
        // Another provider's families are listed, and wait for that provider's key.
        expect(family.available).toBe(family.provider === 'anthropic');
        expect(family.price.input).toBeGreaterThan(0);
        expect(family.price.output).toBeGreaterThan(family.price.input);
      }
      expect(summary.providers).toEqual([{ id: 'openai', label: 'OpenAI', key_hint: 'OpenAI Platform', configured: false, key: null }]);
    }
  });

  it('takes the newest version of a family, never a dated snapshot, and keeps an older family valid', async () => {
    const { familyInfo, familyModel, modelFamilies } = await models();
    for (const family of modelFamilies()) expect(family.model.id).not.toMatch(/\d{8}$/);
    expect(familyModel('claude-sonnet').id).toMatch(/^claude-sonnet-\d+(-\d+)?$/);
    expect(familyModel('gpt-sol').id).toMatch(/^gpt-\d+(\.\d+)?-sol$/);
    // A family of an older generation is not offered, but a stored choice of it still resolves.
    const older = modelFamilies().find((family) => !family.current);
    if (older) expect(familyInfo(older.id)?.model.id).toBe(older.model.id);
  });

  it('adds another provider\'s key after checking it there, and lets its families be chosen', async () => {
    const { aiSettingsSummary, removeProviderKey, setAiKey, setAiModels, setProviderKey, resolveProviderKey } = await lib();
    const { assistantFamily } = await models();
    const OPENAI_KEY = 'sk-proj-SYNTHETIC-not-a-real-key-000000000000OAI9';
    await expect(setProviderKey(ORG, 'openai', actor, OPENAI_KEY, anthropicAnswers(200) as never)).rejects.toMatchObject({ status: 409, code: 'ai_key_required' });
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await expect(setAiModels(ORG, { assistant: 'gpt-sol' }, actor)).rejects.toMatchObject({ status: 409, code: 'ai_provider_key_required' });
    await expect(setProviderKey(ORG, 'mistral', actor, OPENAI_KEY, anthropicAnswers(200) as never)).rejects.toMatchObject({ status: 404, code: 'unknown_ai_provider' });
    await expect(setProviderKey(ORG, 'anthropic', actor, OPENAI_KEY, anthropicAnswers(200) as never)).rejects.toMatchObject({ code: 'unknown_ai_provider' });
    await expect(setProviderKey(ORG, 'openai', actor, 'short', anthropicAnswers(200) as never)).rejects.toMatchObject({ status: 400, code: 'api_key_invalid_format' });
    await expect(setProviderKey(ORG, 'openai', actor, OPENAI_KEY, anthropicAnswers(401) as never)).rejects.toMatchObject({ status: 422, code: 'ai_key_rejected' });
    await expect(setProviderKey(ORG, 'openai', actor, OPENAI_KEY, anthropicAnswers(500) as never)).rejects.toMatchObject({ status: 502, code: 'ai_key_unverified' });

    const fetchImpl = anthropicAnswers(200);
    const saved = await setProviderKey(ORG, 'openai', actor, OPENAI_KEY, fetchImpl as never);
    expect(String(fetchImpl.mock.calls[0]![0])).toBe('https://api.openai.com/v1/models');
    expect((fetchImpl.mock.calls[0]![1]!.headers as Record<string, string>).authorization).toBe(`Bearer ${OPENAI_KEY}`);
    expect(saved.providers[0]).toMatchObject({ id: 'openai', configured: true, key: { last4: 'OAI9' } });
    expect(JSON.stringify(saved)).not.toContain(OPENAI_KEY);
    expect(JSON.stringify(await (await store()).getDoc(paths.organizationAiSettings(ORG)))).not.toContain(OPENAI_KEY);
    expect(saved.models.families.find((family) => family.id === 'gpt-sol')?.available).toBe(true);
    await (await store()).updateDoc(paths.organizationAiSettings(ORG), { site_access: { mode: 'all', site_ids: [] } });
    expect(await resolveProviderKey({ orgId: ORG, siteId: 'alpha' }, 'openai')).toBe(OPENAI_KEY);
    expect(await resolveProviderKey({ orgId: OTHER, siteId: 'gamma' }, 'openai')).toBeNull();

    expect((await setAiModels(ORG, { assistant: 'gpt-sol' }, actor)).models.assistant.family).toBe('gpt-sol');
    // Replacing the Anthropic key keeps the other provider's key and the choice.
    expect((await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never)).models.assistant.family).toBe('gpt-sol');
    // Without its provider's key a family goes back to the default.
    const removed = await removeProviderKey(ORG, 'openai', actor);
    expect(removed.providers[0]).toMatchObject({ configured: false, key: null });
    expect(removed.models.assistant.family).toBe('claude-sonnet');
    const stored = await (await store()).getDoc<{ assistant_model_family?: string }>(paths.organizationAiSettings(ORG));
    expect(assistantFamily(stored)).toBe('claude-sonnet');
    expect((await aiSettingsSummary(ORG)).configured).toBe(true);
  });

  it('sets one or both, leaves the other alone, and is what the conversation resolves', async () => {
    const { setAiKey, setAiModels, readAiSettings } = await lib();
    const { assistantFamily, reviewFamily, familyModel } = await models();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    const first = await setAiModels(ORG, { assistant: 'claude-opus' }, { userId: 'admin-user' });
    expect(first.models.assistant).toEqual({ family: 'claude-opus', model: familyModel('claude-opus').id, name: familyModel('claude-opus').name });
    expect(first.models.review.family).toBe('claude-haiku');
    let stored = (await readAiSettings(ORG))!;
    expect(stored).toMatchObject({ assistant_model_family: 'claude-opus', updated_by: 'admin-user', key_last4: 'WXYZ' });
    expect(stored.review_model_family).toBeUndefined();

    const second = await setAiModels(ORG, { review: 'claude-sonnet' }, actor);
    expect(second.models).toMatchObject({ assistant: { family: 'claude-opus' }, review: { family: 'claude-sonnet', model: familyModel('claude-sonnet').id } });
    const both = await setAiModels(ORG, { assistant: 'claude-haiku', review: 'claude-opus' }, actor);
    expect(both.models).toMatchObject({ assistant: { family: 'claude-haiku' }, review: { family: 'claude-opus' } });
    stored = (await readAiSettings(ORG))!;
    expect([assistantFamily(stored), reviewFamily(stored)]).toEqual(['claude-haiku', 'claude-opus']);
    // The key, the Site choice and the second check are untouched.
    expect(both).toMatchObject({ configured: true, key: { last4: 'WXYZ' }, site_access: { mode: 'selected', site_ids: [] }, review_changes: true });
  });

  it('needs a key and accepts only known families', async () => {
    const { setAiKey, setAiModels, readAiSettings } = await lib();
    await expect(setAiModels(ORG, { assistant: 'claude-opus' }, actor)).rejects.toMatchObject({ status: 409, code: 'ai_key_required' });
    expect(await readAiSettings(ORG)).toBeNull();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    for (const input of [
      undefined, null, 'claude-opus', [], {}, { assistant: 'gpt' }, { assistant: 'Opus' }, { assistant: 'claude-opus-4-5' }, { review: null }, { review: 1 },
      { assistant: 'claude-opus', review: 'best' }, { assistant: 'claude-opus', review: undefined }, { assistant: 'claude-opus', model: 'x' }, { assistant_model_family: 'claude-opus' },
    ]) {
      await expect(setAiModels(ORG, input, actor)).rejects.toMatchObject({ status: 400, code: 'invalid_model_family' });
    }
    const stored = (await readAiSettings(ORG))!;
    expect(stored.assistant_model_family).toBeUndefined();
    expect(stored.review_model_family).toBeUndefined();
  });

  it('is kept when the key is replaced, reset when it is removed, and separate per organization', async () => {
    const { setAiKey, setAiModels, setAiReview, setAiSiteAccess, removeAiKey, readAiSettings, aiSettingsSummary } = await lib();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await setAiKey(OTHER, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await setAiModels(ORG, { assistant: 'claude-opus', review: 'claude-sonnet' }, actor);
    expect((await aiSettingsSummary(OTHER)).models).toMatchObject({ assistant: { family: 'claude-sonnet' }, review: { family: 'claude-haiku' } });
    // The other settings do not touch it.
    await setAiSiteAccess(ORG, actor, { mode: 'all' });
    expect((await setAiReview(ORG, actor, { review_changes: false })).models).toMatchObject({ assistant: { family: 'claude-opus' }, review: { family: 'claude-sonnet' } });

    const replaced = await setAiKey(ORG, actor, `${FAKE_KEY.slice(0, -4)}NEW1`, anthropicAnswers(200) as never);
    expect(replaced).toMatchObject({ key: { last4: 'NEW1' }, review_changes: false, models: { assistant: { family: 'claude-opus' }, review: { family: 'claude-sonnet' } } });

    const removed = await removeAiKey(ORG, actor);
    expect(removed.models).toMatchObject({ assistant: { family: 'claude-sonnet' }, review: { family: 'claude-haiku' } });
    const stored = (await readAiSettings(ORG))!;
    expect(stored.assistant_model_family).toBeUndefined();
    expect(stored.review_model_family).toBeUndefined();
    expect((await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never)).models).toMatchObject({ assistant: { family: 'claude-sonnet' }, review: { family: 'claude-haiku' } });
  });

  it('answers with the default for a stored value that is not a family', async () => {
    const { setAiKey, readAiSettings, aiSettingsSummary } = await lib();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await (await store()).setDoc(paths.organizationAiSettings(ORG), { ...(await readAiSettings(ORG))!, assistant_model_family: 'claude-9', review_model_family: 'tiny' });
    expect((await aiSettingsSummary(ORG)).models).toMatchObject({ assistant: { family: 'claude-sonnet' }, review: { family: 'claude-haiku' } });
    // Replacing the key does not carry the unknown value along.
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    expect((await readAiSettings(ORG))!.assistant_model_family).toBeUndefined();
  });
});

describe('Site access', () => {
  it('needs a key, accepts only the organization’s own Sites and validates the shape', async () => {
    const { setAiKey, setAiSiteAccess } = await lib();
    await expect(setAiSiteAccess(ORG, actor, { mode: 'all' })).rejects.toMatchObject({ status: 409, code: 'ai_key_required' });
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    await expect(setAiSiteAccess(ORG, actor, { mode: 'selected', site_ids: ['gamma'] })).rejects.toMatchObject({ code: 'unknown_site' });
    await expect(setAiSiteAccess(ORG, actor, { mode: 'some' })).rejects.toMatchObject({ code: 'invalid_site_access' });
    await expect(setAiSiteAccess(ORG, actor, { mode: 'selected', site_ids: 'alpha' })).rejects.toMatchObject({ code: 'invalid_site_access' });
    const summary = await setAiSiteAccess(ORG, actor, { mode: 'selected', site_ids: ['beta', 'alpha', 'beta'] });
    expect(summary.site_access).toEqual({ mode: 'selected', site_ids: ['alpha', 'beta'] });
  });
});

describe('resolution', () => {
  it('returns a key only for an allowed Site of the owner organization', async () => {
    const { setAiKey, setAiSiteAccess, removeAiKey, resolveAnthropicKey, isAiEnabledForSite, getAnthropicForSite } = await lib();
    expect(await resolveAnthropicKey({ orgId: ORG, siteId: 'alpha' })).toBeNull();

    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    // Default: no Sites selected.
    expect(await isAiEnabledForSite({ orgId: ORG, siteId: 'alpha' })).toBe(false);

    await setAiSiteAccess(ORG, actor, { mode: 'selected', site_ids: ['alpha'] });
    expect(await resolveAnthropicKey({ orgId: ORG, siteId: 'alpha' })).toBe(FAKE_KEY);
    expect(await getAnthropicForSite({ orgId: ORG, siteId: 'alpha' })).not.toBeNull();
    expect(await resolveAnthropicKey({ orgId: ORG, siteId: 'beta' })).toBeNull();
    // Another organization's Site never resolves through this key.
    expect(await resolveAnthropicKey({ orgId: OTHER, siteId: 'gamma' })).toBeNull();

    await setAiSiteAccess(ORG, actor, { mode: 'all' });
    expect(await resolveAnthropicKey({ orgId: ORG, siteId: 'beta' })).toBe(FAKE_KEY);
    // "All sites" includes Sites created later.
    await (await store()).setDoc(paths.site(ORG, 'later'), { name: 'Later', created_at: '2026-02-01' });
    expect(await isAiEnabledForSite({ orgId: ORG, siteId: 'later' })).toBe(true);

    await removeAiKey(ORG, actor);
    expect(await resolveAnthropicKey({ orgId: ORG, siteId: 'alpha' })).toBeNull();
    expect(await isAiEnabledForSite({ orgId: ORG, siteId: 'later' })).toBe(false);
  });

  it('refuses a sealed key copied into another organization and never falls back to the environment', async () => {
    const { setAiKey, setAiSiteAccess, readAiSettings, resolveAnthropicKey } = await lib();
    await setAiKey(ORG, actor, FAKE_KEY, anthropicAnswers(200) as never);
    const copied = await readAiSettings(ORG);
    await (await store()).setDoc(paths.organizationAiSettings(OTHER), { ...copied, site_access: { mode: 'all', site_ids: [] } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await resolveAnthropicKey({ orgId: OTHER, siteId: 'gamma' })).toBeNull();

    vi.stubEnv('ANTHROPIC_API_KEY', FAKE_KEY);
    await setAiSiteAccess(ORG, actor, { mode: 'selected', site_ids: [] });
    expect(await resolveAnthropicKey({ orgId: ORG, siteId: 'alpha' })).toBeNull();
  });
});

describe('AI workflow helpers', () => {
  it('fail with ai_not_enabled when the Site has no access', async () => {
    const { generateText } = await import('../../lib/ai/claude');
    await expect(generateText({ orgId: ORG, siteId: 'alpha' }, 'system', 'user')).rejects.toMatchObject({ code: 'ai_not_enabled' });
  });

  it('let the SEO audit fall back to its issue list without AI access', async () => {
    const { seoAuditWorkflow } = await import('../../lib/workflows/seo-audit');
    const logs: string[] = [];
    const audits = [{ page_id: 'p', url: '/p', title: 'P', issues: ['No H1 heading'], score: 50 }];
    const step = seoAuditWorkflow.steps.find((s) => s.name === 'ai_recommendations')!;
    const out = await step.run({ orgId: ORG, siteId: 'alpha', workflowId: 'w', config: {}, state: { audits, overall_score: 50 },
      store: await store(), log: (m: string) => logs.push(m), setProgress: () => {} } as never);
    expect(out).toMatchObject({ results: { recommendations: audits } });
    expect(logs.join('\n')).toContain('Organization settings → AI assistant');
  });
});
