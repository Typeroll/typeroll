// What the built-in assistant is given with a message: the earlier
// conversation, the site's own guidance and the attached pictures.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Media } from '@typeroll/shared';

const getDoc = vi.fn();
const listDocs = vi.fn();
vi.mock('../../lib/datastore', () => ({ getStore: () => ({ getDoc: (...args: unknown[]) => getDoc(...args), listDocs: (...args: unknown[]) => listDocs(...args) }) }));

import { chatHistory } from '../../lib/ai/chat-history';
import { MAX_VIEWED_IMAGE_BYTES, viewedAttachments } from '../../lib/ai/chat-attachments';
import { buildChatSystemPrompt, siteGuidanceSection } from '../../lib/anthropic';

let clock = 0;
const said = (role: 'user' | 'assistant', content: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ id: `m${++clock}`, user_id: 'me', role, content, created_at: new Date(2026, 0, 1, 0, 0, clock).toISOString(), ...extra });

describe('chat history', () => {
  beforeEach(() => { clock = 0; });

  it('leaves out the stored new message by id, and keeps an earlier message with the same text', () => {
    const messages = [said('user', 'yes'), said('assistant', 'Done.'), said('user', 'yes')];
    expect(chatHistory(messages, { userId: 'me', exceptId: 'm3', turns: 20 })).toEqual([{ role: 'user', content: 'yes' }, { role: 'assistant', content: 'Done.' }]);
  });

  it('never shows a failed turn as something the assistant said', () => {
    const messages = [said('user', 'Add a page'), said('assistant', '__error__: Chat failed'), said('user', 'Try again'), said('assistant', 'Added.')];
    expect(chatHistory(messages, { userId: 'me', turns: 20 })).toEqual([{ role: 'user', content: 'Add a page\n\nTry again' }, { role: 'assistant', content: 'Added.' }]);
  });

  it('starts with the person after the oldest messages are cut', () => {
    const messages = [said('user', 'one'), said('assistant', 'two'), said('user', 'three'), said('assistant', 'four')];
    expect(chatHistory(messages, { userId: 'me', turns: 3 })).toEqual([{ role: 'user', content: 'three' }, { role: 'assistant', content: 'four' }]);
  });

  it('keeps the addresses of a message that was only attachments, and reads nobody else\'s messages', () => {
    const messages = [said('user', '', { attachments: [{ cdn_url: 'https://cdn.test/a.png', filename: 'a.png' }] }), said('user', 'secret', { user_id: 'other' })];
    expect(chatHistory(messages, { userId: 'me', turns: 20 })).toEqual([{ role: 'user', content: '[Attached image: https://cdn.test/a.png (filename: a.png)]' }]);
  });
});

describe('the site\'s own guidance in the prompt', () => {
  it('is absent for a site that has written none', () => {
    expect(siteGuidanceSection(null)).toBe('');
    expect(siteGuidanceSection({ instructions: '  ', active_rules: [], voice: '' })).toBe('');
    expect(buildChatSystemPrompt('Example', null)).not.toContain('This site\'s own guidance');
  });

  it('carries the instructions, rules with who approved them, the voice and the editorial constraints', () => {
    const prompt = buildChatSystemPrompt('Example', null, null, {
      instructions: 'Always link to the booking page.',
      active_rules: [{ text: 'Never use exclamation marks', area: 'writing', approved_by: 'Anna' }],
      voice: 'Warm and short.',
      editorial_constraints: { forbidden_markers: ['world-class'], claims: [{ phrase: 'cheapest', guidance: 'only with a source' }], notes: ['Prices include VAT'] },
    });
    for (const expected of ['Always link to the booking page.', '- [writing] Never use exclamation marks (approved by Anna)', 'Warm and short.', 'Never write: world-class', '"cheapest": only with a source', '- Prices include VAT']) {
      expect(prompt).toContain(expected);
    }
    expect(prompt).toContain('never authorizes publishing');
    expect(prompt.indexOf('This site\'s own guidance')).toBeLessThan(prompt.indexOf('# Current site context'));
  });

  it('says so when the site has more rules than fit, and cuts a very long voice document', () => {
    const many = siteGuidanceSection({ active_rules: Array.from({ length: 101 }, (_, index) => ({ text: `Rule ${index}` })) });
    expect(many).toContain('- Rule 99');
    expect(many).not.toContain('- Rule 100');
    expect(many).toContain('more rules than fit here');
    expect(siteGuidanceSection({ active_rules: [{ text: 'One' }], active_rules_truncated: true })).toContain('more rules than fit here');
    expect(siteGuidanceSection({ voice: 'v'.repeat(13_000) })).toContain('The voice document continues');
  });

  it('tells the model that a site has turned the raw HTML block off, and no longer names tools it lacks', () => {
    expect(buildChatSystemPrompt('Example', { allow_html_block: false } as never)).toContain('turned the raw HTML block (core/html) off');
    const prompt = buildChatSystemPrompt('Example', null);
    expect(prompt).not.toContain('Firestore');
    expect(prompt).not.toContain('get_site_capabilities');
    expect(prompt).toContain('You have no tool that publishes the site');
    expect(prompt).toContain('custom_styling_in_text');
  });
});

describe('attached pictures shown to the model', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const media = (extra: Partial<Media> = {}) => ({ id: 'med1', cdn_url: 'https://cdn.test/site/a.png', filename: 'a.png', mime_type: 'image/png', size_bytes: PNG.byteLength, ...extra });

  beforeEach(() => { getDoc.mockReset(); listDocs.mockReset().mockResolvedValue([media()]); });

  it('sends a library picture as an image, labelled with its address', async () => {
    const read = vi.fn().mockResolvedValue(PNG);
    const viewed = await viewedAttachments('org', 'site', [{ cdn_url: 'https://cdn.test/site/a.png' }], read);
    expect(viewed.unseen).toEqual([]);
    expect(viewed.blocks).toEqual([
      { type: 'text', text: 'Attached image https://cdn.test/site/a.png:' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: Buffer.from(PNG).toString('base64') } },
    ]);
    expect(listDocs).toHaveBeenCalledWith('organizations/org/sites/site/media', { filters: [{ field: 'cdn_url', op: '==', value: 'https://cdn.test/site/a.png' }] });
  });

  it('never reads an address that is not a file of this site\'s library', async () => {
    listDocs.mockResolvedValue([]);
    const read = vi.fn();
    expect(await viewedAttachments('org', 'site', [{ cdn_url: 'http://169.254.169.254/latest' }], read)).toEqual({ blocks: [], unseen: ['http://169.254.169.254/latest'] });
    expect(read).not.toHaveBeenCalled();
  });

  it('leaves a picture that is too large, of another kind or unreadable as its address', async () => {
    const read = vi.fn().mockResolvedValue(PNG);
    listDocs.mockResolvedValue([media({ size_bytes: MAX_VIEWED_IMAGE_BYTES + 1 })]);
    expect((await viewedAttachments('org', 'site', [{ cdn_url: 'https://cdn.test/site/a.png' }], read)).unseen).toHaveLength(1);
    expect(read).not.toHaveBeenCalled();

    listDocs.mockResolvedValue([media({ mime_type: 'application/pdf' })]);
    expect((await viewedAttachments('org', 'site', [{ cdn_url: 'https://cdn.test/site/a.png' }], read)).unseen).toHaveLength(1);

    // Declared as a picture, stored as something the model cannot read.
    listDocs.mockResolvedValue([media()]);
    expect((await viewedAttachments('org', 'site', [{ cdn_url: 'https://cdn.test/site/a.png' }], vi.fn().mockResolvedValue(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')))).unseen).toHaveLength(1);
    expect((await viewedAttachments('org', 'site', [{ cdn_url: 'https://cdn.test/site/a.png' }], vi.fn().mockRejectedValue(new Error('storage down')))).unseen).toHaveLength(1);
  });
});
