// The request a chat turn sends to the model: one cached system block with the
// site's guidance in it, and the attached pictures with the new message.

import { beforeEach, describe, expect, it, vi } from 'vitest';

const create = vi.fn();
const notebook = vi.fn();
vi.mock('../../lib/ai/organization-ai', async original => ({
  ...(await original<typeof import('../../lib/ai/organization-ai')>()),
  getAnthropicForSite: async () => ({ messages: { create: (...args: unknown[]) => create(...args) } }),
}));
vi.mock('../../lib/version-store', () => ({ vstore: { settings: async () => ({ agent_instructions: 'Write in Swedish.' }) } }));
vi.mock('../../lib/site-records/notebook', () => ({ notebookSummary: (...args: unknown[]) => notebook(...args) }));
vi.mock('../../lib/datastore', () => ({ getStore: () => ({}) }));

import { runChatTurn } from '../../lib/anthropic';

const turn = (extra: Record<string, unknown> = {}) => runChatTurn({
  orgId: 'org', siteId: 'site', versionId: 'main', siteName: 'Example', site: { id: 'site', name: 'Example' } as never, version: null,
  portalOrigin: 'https://portal.test', message: 'Hello', history: [], permission: 'write', ...extra,
});

beforeEach(() => {
  create.mockReset().mockResolvedValue({ stop_reason: 'end_turn', content: [{ type: 'text', text: 'Hi' }] });
  notebook.mockReset().mockResolvedValue({
    index: [], active_rules: [{ data: { text: 'No exclamation marks', area: 'writing', approved_by: 'Anna' } }], active_rules_truncated: false,
    voice: { markdown: 'Warm.', exists: true, updated_at: null },
  });
});

describe('a chat turn\'s request', () => {
  it('sends the prompt as one cached block that holds the site\'s instructions, rules and voice', async () => {
    expect((await turn()).reply).toBe('Hi');
    const request = create.mock.calls[0]![0];
    expect(request.system).toHaveLength(1);
    expect(request.system[0].cache_control).toEqual({ type: 'ephemeral' });
    for (const expected of ['Write in Swedish.', 'No exclamation marks', 'Warm.']) expect(request.system[0].text).toContain(expected);
    expect(notebook).toHaveBeenCalledWith({ orgId: 'org', siteId: 'site' }, 'write');
    expect(request.max_tokens).toBe(8192);
  });

  it('still answers, on the settings\' instructions alone, when the notebook cannot be read', async () => {
    notebook.mockRejectedValue(new Error('unavailable'));
    expect((await turn()).reply).toBe('Hi');
    const text = create.mock.calls[0]![0].system[0].text;
    expect(text).toContain('Write in Swedish.');
    expect(text).not.toContain('## Active rules');
  });

  it('sends attached pictures with the new message and plain text without them', async () => {
    await turn();
    // The conversation array grows after the call; the first entry is what was sent.
    expect(create.mock.calls[0]![0].messages[0]).toEqual({ role: 'user', content: 'Hello' });
    const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } };
    await turn({ attachmentBlocks: [{ type: 'text', text: 'Attached image https://cdn.test/a.png:' }, image] });
    expect(create.mock.calls[1]![0].messages[0].content).toEqual([{ type: 'text', text: 'Hello' }, { type: 'text', text: 'Attached image https://cdn.test/a.png:' }, image]);
  });
});
