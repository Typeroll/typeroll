// What the built-in assistant is given with a message: the earlier
// conversation, the site's own guidance and the attached pictures.

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatMessage, Media } from '@typeroll/shared';

const getDoc = vi.fn();
const listDocs = vi.fn();
vi.mock('../../lib/datastore', () => ({ getStore: () => ({ getDoc: (...args: unknown[]) => getDoc(...args), listDocs: (...args: unknown[]) => listDocs(...args) }) }));

const prepared = vi.fn();
vi.mock('../../lib/media/prepared-image-source', () => ({ preparedImageSource: (...args: unknown[]) => prepared(...args) }));

import { chatHistory } from '../../lib/ai/chat-history';
import { MAX_PREVIEW_CHARS, MAX_VIEWED_IMAGE_BYTES, viewedAttachments, viewedMedia } from '../../lib/ai/chat-attachments';
import { buildChatSystemPrompt, siteGuidanceSection } from '../../lib/chat/prompt';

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
    const prompt = buildChatSystemPrompt('Example', null, {
      instructions: 'Always link to the booking page.',
      active_rules: [{ text: 'Never use exclamation marks', area: 'writing', approved_by: 'Anna' }],
      voice: 'Warm and short.',
      editorial_constraints: { forbidden_markers: ['world-class'], claims: [{ phrase: 'cheapest', guidance: 'only with a source' }], notes: ['Prices include VAT'] },
    });
    for (const expected of ['Always link to the booking page.', '- [writing] Never use exclamation marks (approved by Anna)', 'Warm and short.', 'Never write: world-class', '"cheapest": only with a source', '- Prices include VAT']) {
      expect(prompt).toContain(expected);
    }
    expect(prompt).toContain('never authorizes publishing');
    // After the general advice it goes before, and ahead of the closing facts about the site.
    expect(prompt.indexOf('# How to work')).toBeLessThan(prompt.indexOf('This site\'s own guidance'));
    expect(prompt.indexOf('This site\'s own guidance')).toBeLessThan(prompt.indexOf('# This site\n'));
  });

  it('says so when the site has more rules than fit, and cuts a very long voice document', () => {
    const many = siteGuidanceSection({ active_rules: Array.from({ length: 101 }, (_, index) => ({ text: `Rule ${index}` })) });
    expect(many).toContain('- Rule 99');
    expect(many).not.toContain('- Rule 100');
    expect(many).toContain('more rules than fit here');
    expect(siteGuidanceSection({ active_rules: [{ text: 'One' }], active_rules_truncated: true })).toContain('more rules than fit here');
    expect(siteGuidanceSection({ voice: 'v'.repeat(13_000) })).toContain('The voice document continues');
  });
});

describe('attached pictures shown to the model', () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const media = (extra: Partial<Media> = {}) => ({ id: 'med1', cdn_url: 'https://cdn.test/site/a.png', filename: 'a.png', mime_type: 'image/png', size_bytes: PNG.byteLength, ...extra });

  beforeEach(() => { getDoc.mockReset(); listDocs.mockReset().mockResolvedValue([media()]); prepared.mockReset().mockReturnValue(null); });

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

  const ADDRESS = 'https://cdn.test/site/a.png';
  const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 4, 0, 0, 0, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20]);
  const small = Buffer.from(JPEG).toString('base64');

  it('shows a picture that is too large as its prepared smaller version', async () => {
    listDocs.mockResolvedValue([media({ size_bytes: 13_000_000 })]);
    prepared.mockReturnValue('/api/sites/site/media/med1/content?variant=w1280.webp');
    const read = vi.fn(), readVariant = vi.fn().mockResolvedValue(WEBP);
    const viewed = await viewedAttachments('org', 'site', [{ cdn_url: ADDRESS }], read, { [ADDRESS]: small }, readVariant);
    expect(viewed.unseen).toEqual([]);
    expect(viewed.blocks).toEqual([
      { type: 'text', text: `Attached image ${ADDRESS}, shown to you reduced in size (the file in the library is the full one):` },
      { type: 'image', source: { type: 'base64', media_type: 'image/webp', data: Buffer.from(WEBP).toString('base64') } },
    ]);
    // The full file is never read, and the library's own version goes before the sender's copy.
    expect(read).not.toHaveBeenCalled();
    expect(readVariant).toHaveBeenCalledWith('org', 'site', expect.objectContaining({ id: 'med1' }), 'w1280.webp');
  });

  it('shows the sender\'s small copy of a large picture that has no prepared version yet', async () => {
    listDocs.mockResolvedValue([media({ size_bytes: 13_000_000 })]);
    const readVariant = vi.fn();
    const viewed = await viewedAttachments('org', 'site', [{ cdn_url: ADDRESS }], vi.fn(), { [ADDRESS]: small }, readVariant);
    expect(viewed.unseen).toEqual([]);
    expect(viewed.blocks[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: small } });
    expect(readVariant).not.toHaveBeenCalled();
  });

  it('takes a small copy only when it is a JPEG of bounded size, and only for a file of this site\'s library', async () => {
    listDocs.mockResolvedValue([media({ size_bytes: 13_000_000 })]);
    for (const copy of [Buffer.from(WEBP).toString('base64'), 'not base64 at all!', 'A'.repeat(MAX_PREVIEW_CHARS + 4)]) {
      expect((await viewedAttachments('org', 'site', [{ cdn_url: ADDRESS }], vi.fn(), { [ADDRESS]: copy }, vi.fn())).unseen).toEqual([ADDRESS]);
    }
    listDocs.mockResolvedValue([]);
    expect(await viewedAttachments('org', 'site', [{ cdn_url: ADDRESS }], vi.fn(), { [ADDRESS]: small }, vi.fn())).toEqual({ blocks: [], unseen: [ADDRESS] });
  });

  it('a prepared version that cannot be read leaves the sender\'s copy', async () => {
    listDocs.mockResolvedValue([media({ size_bytes: 13_000_000 })]);
    prepared.mockReturnValue('/api/sites/site/media/med1/content?variant=w1280.webp');
    const viewed = await viewedAttachments('org', 'site', [{ cdn_url: ADDRESS }], vi.fn(), { [ADDRESS]: small }, vi.fn().mockRejectedValue(new Error('storage down')));
    expect(viewed.blocks[1]).toEqual({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: small } });
  });

  it('library pictures the assistant asks to look at are read by id on this site only', async () => {
    getDoc.mockImplementation(async (path: string) => path === 'organizations/org/sites/site/media/med1' ? { ...media({ alt_text: 'A loaf' }), id: undefined } : null);
    const seen = await viewedMedia('org', 'site', ['med1', 'gone', '../other'], 10_000_000, vi.fn().mockResolvedValue(PNG));
    expect(seen.map(item => [item.id, item.picture?.mediaType ?? null, item.missing === true])).toEqual([['med1', 'image/png', false], ['gone', null, true], ['../other', null, true]]);
    expect(seen[0]).toMatchObject({ filename: 'a.png', alt_text: 'A loaf' });
    expect(getDoc).toHaveBeenCalledTimes(2);
  });
});
