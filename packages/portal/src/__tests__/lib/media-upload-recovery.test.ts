import { expect, it, vi } from 'vitest';
import { finalizeUpload, finalizedMediaRecord, MediaFinalizeError } from '../../lib/media/client-upload';

const upload = { mediaId: 'one', finalizeUrl: '/api/sites/site/media/one/finalize' };
const interrupted = (status = 200) => new Response(new ReadableStream({ start(controller) { controller.error(new Error('synthetic private transport detail')); } }), { status });

it('recovers lost network/server/body responses using only the same idempotent finalize URL', async () => {
  const responses = [() => { throw Error('synthetic private transport detail'); }, () => interrupted(503), () => Response.json({ ok: true, result: { sha256: 'verified' } })];
  const fetcher = vi.fn(async () => responses.shift()!()) as unknown as typeof fetch, sleep = vi.fn(async () => {});
  await expect(finalizeUpload('site', upload, fetcher, sleep)).resolves.toEqual({ sha256: 'verified' });
  expect(vi.mocked(fetcher).mock.calls.map(([url, init]) => [url, init?.method])).toEqual(Array(3).fill([upload.finalizeUrl, 'POST']));
  expect(sleep.mock.calls).toEqual([[500], [2000]]);
  for (const [, init] of vi.mocked(fetcher).mock.calls) expect(init?.signal).toBeInstanceOf(AbortSignal);
});

it('retries an interrupted successful response and never repeats the upload or deletes its record', async () => {
  let attempt = 0;
  const fetcher = vi.fn(async () => ++attempt === 1 ? interrupted() : Response.json({ result: { sha256: 'verified' } })) as unknown as typeof fetch;
  await expect(finalizeUpload('site', upload, fetcher, async () => {})).resolves.toEqual({ sha256: 'verified' });
  expect(vi.mocked(fetcher).mock.calls).toHaveLength(2);
  expect(vi.mocked(fetcher).mock.calls.every(([url, init]) => url === upload.finalizeUrl && init?.method === 'POST')).toBe(true);
});

it.each(['network', 'server', 'body'] as const)('leaves a recoverable record after the bounded %s retry budget', async kind => {
  const fetcher = vi.fn(async () => {
    if (kind === 'network') throw Error('synthetic private transport detail');
    return kind === 'server' ? Response.json({ error: 'Temporary storage problem.' }, { status: 503 }) : interrupted();
  }) as unknown as typeof fetch;
  const error = await finalizeUpload('site', upload, fetcher, async () => {}).catch(error => error);
  expect(error).toBeInstanceOf(MediaFinalizeError);
  expect(error).toMatchObject({ removed: false, retryable: true });
  if (!(error instanceof MediaFinalizeError)) throw new Error('Expected a recoverable media verification error');
  expect(error.message).toContain('Retry verification');
  expect(error.message).not.toContain('synthetic private transport detail');
  expect(vi.mocked(fetcher).mock.calls).toHaveLength(3);
  expect(vi.mocked(fetcher).mock.calls.every(([url, init]) => url === upload.finalizeUrl && init?.method === 'POST')).toBe(true);
});

it.each([401, 403, 400, 409])('does not retry or remove a definite refusal with an unreadable body (%s)', async status => {
  const fetcher = vi.fn(async () => interrupted(status)) as unknown as typeof fetch;
  await expect(finalizeUpload('site', upload, fetcher, async () => {})).rejects.toMatchObject({ status, removed: false, retryable: false });
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([415, 422])('retains terminal-file cleanup even when its explanatory body failed (%s)', async status => {
  const fetcher = vi.fn(async (_url, init) => init?.method === 'DELETE' ? Response.json({ ok: true }) : interrupted(status)) as unknown as typeof fetch;
  await expect(finalizeUpload('site', upload, fetcher, async () => {})).rejects.toMatchObject({ status, removed: true, retryable: false });
  expect(vi.mocked(fetcher).mock.calls.map(([url, init]) => [url, init?.method])).toEqual([[upload.finalizeUrl, 'POST'], ['/api/sites/site/media/one', 'DELETE']]);
});

it('marks a lost finalized-record response recoverable without writing or creating a second media identity', async () => {
  const fetcher = vi.fn(async () => interrupted()) as unknown as typeof fetch;
  await expect(finalizedMediaRecord('site', upload, fetcher, async () => {})).rejects.toMatchObject({ removed: false, retryable: true });
  expect(vi.mocked(fetcher).mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual(Array(3).fill(['/api/sites/site/media/one', 'GET']));
});


it.each(['network', 'server', 'rate', 'body', 'null'] as const)('automatically recovers one temporary finalized-record %s read on the same GET', async kind => {
  let attempt = 0;
  const media = { id: 'one', cdn_url: '/api/sites/site/media/one/content', storage: { state: 'ready' } };
  const fetcher = vi.fn(async () => {
    if (++attempt > 1) return Response.json(media);
    if (kind === 'network') throw Error('private transport detail');
    return kind === 'server' ? Response.json({}, { status: 502 }) : kind === 'rate' ? Response.json({}, { status: 429 }) : kind === 'null' ? Response.json(null) : interrupted();
  }) as unknown as typeof fetch, sleep = vi.fn(async () => {});
  await expect(finalizedMediaRecord('site', upload, fetcher, sleep)).resolves.toEqual(media);
  expect(sleep).toHaveBeenCalledExactlyOnceWith(500);
  expect(vi.mocked(fetcher).mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual(Array(2).fill(['/api/sites/site/media/one', 'GET']));
});

it.each([401, 403])('stops finalized-record authentication failures without retries or another finalize (%s)', async status => {
  const fetcher = vi.fn(async () => Response.json({}, { status })) as unknown as typeof fetch, sleep = vi.fn(async () => {});
  await expect(finalizedMediaRecord('site', upload, fetcher, sleep)).rejects.toMatchObject({ status, removed: false, retryable: false });
  expect(fetcher).toHaveBeenCalledTimes(1); expect(sleep).not.toHaveBeenCalled();
});

it('never selects a wrong finalized-record identity or retries until that identity happens to change', async () => {
  const fetcher = vi.fn(async () => Response.json({ id: 'other', cdn_url: '/wrong', storage: { state: 'ready' } })) as unknown as typeof fetch;
  await expect(finalizedMediaRecord('site', upload, fetcher, async () => {})).rejects.toThrow('not complete');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it.each([null, [], 'not a response', 7])('does not accept malformed successful finalize JSON: %j', async value => {
  const fetcher = vi.fn(async () => Response.json(value)) as unknown as typeof fetch;
  await expect(finalizeUpload('site', upload, fetcher, async () => {})).rejects.toMatchObject({ removed: false, retryable: true });
  expect(fetcher).toHaveBeenCalledTimes(3);
});
