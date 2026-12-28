import { describe, expect, it, vi } from 'vitest';
import {
  answerParts, coalesce, fileParts, httpUrl, initialConversation, isFilmAttachment, newMessagesChangingPage,
  reconcileMessages, uploadFilmParts,
  type FilmUploadTarget, type OptimisticMessage,
} from '../../lib/chat/client';
import type { ChatConversationSummary, ChatSnapshotMessage } from '../../lib/chat/types';

const at = '2026-01-01T00:00:00.000Z';
const stored = (id: string, role: 'user' | 'assistant', extra: Partial<ChatSnapshotMessage> = {}): ChatSnapshotMessage =>
  ({ id, role, text: id, created_at: at, ...extra });
const local = (id: string, state: OptimisticMessage['state'], extra: Partial<OptimisticMessage> = {}): OptimisticMessage =>
  ({ id, text: id, state, created_at: at, ...extra });
const conversation = (id: string, pageId?: string): ChatConversationSummary =>
  ({ id, title: id, status: 'idle', created_at: at, updated_at: at, ...(pageId ? { page_id: pageId } : {}) });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('tables in an answer', () => {
  it('are split from the text around them', () => {
    expect(answerParts('Here are the pages:\n\n| Sida | Adress |\n| --- | :---: |\n| Start | / |\n| Kontakt | /kontakt |\n\nAnything else?')).toEqual([
      { kind: 'text', text: 'Here are the pages:' },
      { kind: 'table', header: ['Sida', 'Adress'], rows: [['Start', '/'], ['Kontakt', '/kontakt']] },
      { kind: 'text', text: 'Anything else?' },
    ]);
  });

  it('give every row the header\'s number of cells and keep an escaped bar', () => {
    expect(answerParts('| A | B |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |\n| a \\| b | c |')).toEqual([
      { kind: 'table', header: ['A', 'B'], rows: [['1', ''], ['1', '2'], ['a | b', 'c']] },
    ]);
  });

  it('leave text that is not a whole table as text', () => {
    expect(answerParts('Plain text.')).toEqual([{ kind: 'text', text: 'Plain text.' }]);
    // Still being written: no row of dashes yet.
    expect(answerParts('| Sida | Adress |')).toEqual([{ kind: 'text', text: '| Sida | Adress |' }]);
    expect(answerParts('| A | B |\n| --- |')).toEqual([{ kind: 'text', text: '| A | B |\n| --- |' }]);
    expect(answerParts('a | b\n--- | ---')).toEqual([{ kind: 'text', text: 'a | b\n--- | ---' }]);
    expect(answerParts('')).toEqual([]);
  });
});

describe('links and attachments', () => {
  it('keeps only http and https addresses', () => {
    expect(httpUrl('https://example.com/a')).toBe('https://example.com/a');
    expect(httpUrl('http://example.com')).toBe('http://example.com');
    expect(httpUrl('javascript:alert(1)')).toBeNull();
    expect(httpUrl('/app/sites/x')).toBeNull();
    expect(httpUrl(undefined)).toBeNull();
  });

  it('tells a film from a picture', () => {
    expect(isFilmAttachment({ cdn_url: '', upload_id: 'up_1', filename: 'a.mp4', mime_type: 'video/mp4' })).toBe(true);
    expect(isFilmAttachment({ cdn_url: 'https://cdn.example/a.jpg', filename: 'a.jpg', mime_type: 'image/jpeg' })).toBe(false);
  });
});

describe('reconciling local messages with a snapshot', () => {
  it('appends a message the snapshot does not have yet', () => {
    const { messages, remaining } = reconcileMessages([stored('m1', 'user'), stored('m2', 'assistant')], [local('local-0001', 'sending')]);
    expect(messages.map(message => message.id)).toEqual(['m1', 'm2', 'local-0001']);
    expect(messages[2]).toMatchObject({ role: 'user', local: 'sending' });
    expect(remaining).toHaveLength(1);
  });

  it('never shows a message twice once the snapshot has its id', () => {
    const { messages, remaining } = reconcileMessages([stored('local-0001', 'user'), stored('m2', 'assistant')], [local('local-0001', 'sent')]);
    expect(messages.map(message => message.id)).toEqual(['local-0001', 'm2']);
    expect(messages[0].local).toBeUndefined();
    expect(remaining).toEqual([]);
  });

  it('keeps a failed message with its reason and attachments', () => {
    const attachments = [{ cdn_url: 'https://cdn.example/a.jpg', filename: 'a.jpg', mime_type: 'image/jpeg' }];
    const { messages } = reconcileMessages([], [local('local-0001', 'failed', { error: 'Too many messages.', attachments })]);
    expect(messages[0]).toMatchObject({ local: 'failed', send_error: 'Too many messages.', attachments });
    expect(messages[0].error).toBeUndefined();
  });
});

describe('the conversation opened first', () => {
  const list = [conversation('c3'), conversation('c2', 'page-a'), conversation('c1', 'page-a')];

  it('is the most recent one on the Site page', () => {
    expect(initialConversation(list)?.id).toBe('c3');
    expect(initialConversation([])).toBeNull();
  });

  it('is the most recent one of the page in the page editor, else none', () => {
    expect(initialConversation(list, 'page-a')?.id).toBe('c2');
    expect(initialConversation(list, 'page-b')).toBeNull();
  });
});

describe('answers that changed the open page', () => {
  it('reports only unseen assistant messages with an action on the page', () => {
    const messages = [
      stored('a1', 'assistant', { actions: [{ type: 'update_page', description: 'x', target: 'page-a' }] }),
      stored('a2', 'assistant', { actions: [{ type: 'update_page', description: 'x', target: 'page-b' }] }),
      stored('a3', 'assistant', { actions: [{ type: 'update_page', description: 'x', target: 'page-a' }] }),
      stored('u1', 'user'),
    ];
    expect(newMessagesChangingPage(messages, new Set(['a1']), 'page-a')).toEqual(['a3']);
    expect(newMessagesChangingPage(messages, new Set(['a1', 'a3']), 'page-a')).toEqual([]);
  });
});

describe('splitting a file into parts', () => {
  it('covers the file with a shorter last part', () => {
    expect(fileParts(25, 10, 3)).toEqual([
      { part_number: 1, start: 0, end: 10 },
      { part_number: 2, start: 10, end: 20 },
      { part_number: 3, start: 20, end: 25 },
    ]);
  });

  it('handles an exact multiple and a single part', () => {
    expect(fileParts(20, 10, 2).map(part => part.end)).toEqual([10, 20]);
    expect(fileParts(5, 10, 1)).toEqual([{ part_number: 1, start: 0, end: 5 }]);
  });

  it('returns nothing for an unusable split', () => {
    expect(fileParts(0, 10, 1)).toEqual([]);
    expect(fileParts(10, 0, 1)).toEqual([]);
    expect(fileParts(10, 10, 0)).toEqual([]);
  });
});

describe('uploading a film in parts', () => {
  const target: FilmUploadTarget = {
    upload_id: 'up_1', part_size: 4, parts: 3,
    part_url: 'https://app.example/uploads/up_1/parts/{n}?token=t', complete_url: 'https://app.example/uploads/up_1/complete?token=t',
  };
  const file = new Blob(['0123456789']);

  it('sends every part without credentials, then the list of parts', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init: init ?? {} });
      const part = url.match(/parts\/(\d+)/);
      return part ? json({ part_number: Number(part[1]), etag: `etag-${part[1]}` }) : json({ upload_id: 'up_1', size: 10 });
    }) as unknown as typeof fetch;
    const progress: number[] = [];

    const result = await uploadFilmParts(file, target, { fetchImpl, onProgress: percent => progress.push(percent), sleep: async () => undefined });

    expect(result).toEqual({ upload_id: 'up_1', size: 10 });
    expect(calls.map(call => `${call.init.method} ${call.url}`)).toEqual([
      'PUT https://app.example/uploads/up_1/parts/1?token=t',
      'PUT https://app.example/uploads/up_1/parts/2?token=t',
      'PUT https://app.example/uploads/up_1/parts/3?token=t',
      'POST https://app.example/uploads/up_1/complete?token=t',
    ]);
    expect(calls.every(call => call.init.credentials === 'omit')).toBe(true);
    expect(calls.slice(0, 3).map(call => (call.init.body as Blob).size)).toEqual([4, 4, 2]);
    expect(JSON.parse(String(calls[3].init.body))).toEqual({ parts: [
      { part_number: 1, etag: 'etag-1' }, { part_number: 2, etag: 'etag-2' }, { part_number: 3, etag: 'etag-3' },
    ] });
    expect(new Headers(calls[3].init.headers).get('Content-Type')).toBe('application/json');
    expect(progress).toEqual([0, 33, 66, 100]);
  });

  it('retries a part and gives up after four tries', async () => {
    let failures = 2;
    const sleeps: number[] = [];
    const flaky = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (!url.includes('/parts/')) return json({ upload_id: 'up_1', size: 10 });
      if (url.includes('/parts/2') && failures-- > 0) return json({ error: 'busy' }, 503);
      return json({ part_number: 1, etag: 'e' });
    }) as unknown as typeof fetch;
    await expect(uploadFilmParts(file, target, { fetchImpl: flaky, sleep: async ms => { sleeps.push(ms); } })).resolves.toMatchObject({ upload_id: 'up_1' });
    expect(sleeps).toEqual([500, 1500]);

    const broken = vi.fn(async () => json({ error: 'no' }, 500)) as unknown as typeof fetch;
    await expect(uploadFilmParts(file, target, { fetchImpl: broken, sleep: async () => undefined })).rejects.toThrow('Upload failed (500).');
    expect(broken).toHaveBeenCalledTimes(4);
  });

  it('stops when the attachment is removed', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(async () => { controller.abort(); return json({ part_number: 1, etag: 'e' }); }) as unknown as typeof fetch;
    await expect(uploadFilmParts(file, target, { fetchImpl, signal: controller.signal, sleep: async () => undefined })).rejects.toThrow('Upload cancelled.');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('coalescing snapshot reads', () => {
  it('runs one at a time and once more for calls that arrived meanwhile', async () => {
    const releases: (() => void)[] = [];
    let running = 0, most = 0, runs = 0;
    const refresh = coalesce(async () => {
      runs++; running++; most = Math.max(most, running);
      await new Promise<void>(resolve => releases.push(resolve));
      running--;
    });
    const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };

    refresh(); refresh(); refresh(); refresh();
    expect(runs).toBe(1);
    releases.shift()!(); await settle();
    expect(runs).toBe(2);
    releases.shift()!(); await settle();
    expect(runs).toBe(2);
    expect(most).toBe(1);

    refresh();
    expect(runs).toBe(3);
    releases.shift()!(); await settle();
    expect(running).toBe(0);
  });

  it('keeps working after a failed run', async () => {
    let runs = 0;
    const refresh = coalesce(async () => { runs++; if (runs === 1) throw new Error('offline'); });
    refresh();
    for (let i = 0; i < 5; i++) await Promise.resolve();
    refresh();
    expect(runs).toBe(2);
  });
});
