// The AI workflow helpers (lib/ai/claude.ts): one request on the assistant's
// model with the Organization's key. The Anthropic SDK is replaced, so nothing
// reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '@typeroll/shared';
import { makeTmpFixtures, resetDatastore } from '../helpers/tmp-fixtures';

const create = vi.hoisted(() => vi.fn());
const keys = vi.hoisted(() => [] as string[]);
vi.mock('@anthropic-ai/sdk', () => ({
  default: class {
    messages = { create };
    constructor(options: { apiKey: string }) { keys.push(options.apiKey); }
  },
}));

const ORG = 'org-a';
const SITE = 'alpha';
const FAKE_KEY = 'sk-ant-api03-FAKE-test-key-not-real-0000WXYZ';
const scope = { orgId: ORG, siteId: SITE };

const text = (value: string) => ({ type: 'text', text: value });
function answers(response: { content: unknown[]; stop_reason: string }) {
  create.mockResolvedValueOnce({ id: 'msg_test', type: 'message', role: 'assistant', model: 'synthetic', ...response });
}
async function claude() { return import('../../lib/ai/claude'); }

beforeEach(async () => {
  makeTmpFixtures();
  await resetDatastore();
  create.mockReset();
  keys.length = 0;
  vi.stubEnv('INTEGRATIONS_SECRET_KEY', 'synthetic-encryption-key-for-tests-only-32chars');
  vi.stubEnv('ANTHROPIC_BASE_URL', '');
  await (await import('../../lib/datastore')).getStore().setDoc(paths.site(ORG, SITE), { name: 'Alpha', created_at: '2026-01-01' });
  const { setAiKey, setAiSiteAccess } = await import('../../lib/ai/organization-ai');
  await setAiKey(ORG, { userId: 'owner' }, FAKE_KEY, (async () => new Response('{}', { status: 200 })) as never);
  await setAiSiteAccess(ORG, { userId: 'owner' }, { mode: 'all' });
});
afterEach(() => { vi.unstubAllEnvs(); });

describe('generateText', () => {
  it('asks the assistant model with room for thinking and no sampling or thinking parameters', async () => {
    const { generateText } = await claude();
    const { ASSISTANT_MODEL } = await import('../../lib/ai/models');
    answers({ content: [{ type: 'thinking', thinking: 'weighing' }, text(' First. '), text('Second.')], stop_reason: 'end_turn' });
    expect(await generateText(scope, 'system prompt', 'user prompt')).toBe('First. \nSecond.');
    expect(keys).toEqual([FAKE_KEY]);
    expect(create).toHaveBeenCalledTimes(1);
    const request = create.mock.calls[0]![0];
    expect(request).toEqual({
      model: ASSISTANT_MODEL,
      max_tokens: 16000,
      system: 'system prompt',
      messages: [{ role: 'user', content: 'user prompt' }],
    });
    expect(ASSISTANT_MODEL).toBe('claude-sonnet-5-5');
    for (const parameter of ['temperature', 'top_p', 'top_k', 'thinking']) expect(request).not.toHaveProperty(parameter);
  });

  it('asks the newest model of the family the Organization chose for its assistant', async () => {
    const { generateText } = await claude();
    const { setAiModels } = await import('../../lib/ai/organization-ai');
    const { familyModel } = await import('../../lib/ai/models');
    await setAiModels(ORG, { assistant: 'claude-opus' }, { userId: 'owner' });
    answers({ content: [text('ok')], stop_reason: 'end_turn' });
    await generateText(scope, 's', 'u');
    expect(create.mock.calls[0]![0].model).toBe(familyModel('claude-opus').id);
  });

  it('never asks for less than the default, and passes a larger limit on', async () => {
    const { generateText } = await claude();
    answers({ content: [text('ok')], stop_reason: 'end_turn' });
    answers({ content: [text('ok')], stop_reason: 'end_turn' });
    await generateText(scope, 's', 'u', { maxTokens: 6000 });
    await generateText(scope, 's', 'u', { maxTokens: 32000 });
    expect(create.mock.calls.map((call) => call[0].max_tokens)).toEqual([16000, 32000]);
  });

  it('fails when the model declines, even with text in the answer', async () => {
    const { generateText } = await claude();
    answers({ content: [], stop_reason: 'refusal' });
    await expect(generateText(scope, 's', 'u')).rejects.toThrow('The model declined this request.');
    answers({ content: [text('I cannot help with that.')], stop_reason: 'refusal' });
    await expect(generateText(scope, 's', 'u')).rejects.toThrow('The model declined this request.');
  });

  it('fails when the answer was cut off before any text, and returns text that was cut off later', async () => {
    const { generateText } = await claude();
    answers({ content: [{ type: 'thinking', thinking: 'still thinking' }], stop_reason: 'max_tokens' });
    await expect(generateText(scope, 's', 'u')).rejects.toThrow(/ran out of room/);
    answers({ content: [text('A partial answer')], stop_reason: 'max_tokens' });
    expect(await generateText(scope, 's', 'u')).toBe('A partial answer');
  });

  it('does not call the model for a Site without access', async () => {
    const { generateText } = await claude();
    const { setAiSiteAccess } = await import('../../lib/ai/organization-ai');
    await setAiSiteAccess(ORG, { userId: 'owner' }, { mode: 'selected', site_ids: [] });
    await expect(generateText(scope, 's', 'u')).rejects.toMatchObject({ code: 'ai_not_enabled' });
    expect(create).not.toHaveBeenCalled();
  });
});

describe('generateJson', () => {
  it('parses the answer, tolerating a code fence and stray prose', async () => {
    const { generateJson } = await claude();
    answers({ content: [text('Here it is:\n```json\n{"title":"Hello","tags":["a"]}\n```\nDone.')], stop_reason: 'end_turn' });
    expect(await generateJson(scope, 'system', 'user')).toEqual({ title: 'Hello', tags: ['a'] });
    expect(create.mock.calls[0]![0].system).toContain('Respond with valid JSON only.');
  });

  it('fails with the refusal, not with a JSON error', async () => {
    const { generateJson } = await claude();
    answers({ content: [], stop_reason: 'refusal' });
    await expect(generateJson(scope, 'system', 'user')).rejects.toThrow('The model declined this request.');
  });
});
