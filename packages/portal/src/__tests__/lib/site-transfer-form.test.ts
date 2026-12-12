// The portal side of site transfers (lib/site-transfer-form.ts): the dialog
// sections and the loop that accepts and continues until the move is done.

import { describe, expect, it } from 'vitest';
import { runTransferAction, transferFailureMessage, transferSections } from '../../lib/site-transfer-form';

const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('site transfer dialog', () => {
  it('lists blockers first and leaves out empty sections', () => {
    const sections = transferSections({
      moves: [{ kind: 'content', message: '12 pages move.' }], stays: [], revoked: [{ kind: 'site_api_keys', message: '1 API key is revoked.' }], needs_reconnect: [],
      blockers: [{ code: 'target_not_found', message: 'There is no Organization "x".' }], digest: 'sha256:x',
    });
    expect(sections.map(section => section.heading)).toEqual(['Resolve first', 'Moves to the receiving Organization', 'Revoked']);
  });

  it('explains refusals with their details', () => {
    expect(transferFailureMessage(409, { error: 'Taken.', code: 'site_id_taken', details: { suggested_site_id: 'shop-2' } })).toBe('Taken. For example: shop-2.');
    expect(transferFailureMessage(409, { error: 'Blocked.', code: 'site_transfer_blocked', details: { blockers: [{ message: 'Archived.' }] } })).toBe('Blocked. Archived.');
  });
});

describe('accepting in the portal', () => {
  it('continues while the move is under way and retries a service that did not answer', async () => {
    const calls: string[] = [];
    const answers = [
      reply(202, { status: 'executing', transfer: { execution: { step: 'copy_documents', counts: { copied: 10 } } } }),
      reply(503, { error: 'Busy', code: 'site_transfer_hook_failed', details: { retryable: true } }),
      reply(202, { status: 'executing' }),
      reply(200, { status: 'completed' }),
    ];
    const progress: string[] = [];
    const result = await runTransferAction({
      url: '/t/accept', body: { confirm_digest: 'sha256:x' }, continueUrl: '/t/continue', wait: async () => {}, onProgress: text => progress.push(text),
      fetchImpl: (async (url: string) => { calls.push(url); return answers.shift()!; }) as never,
    });
    expect(result).toEqual({ ok: true, body: { status: 'completed' } });
    expect(calls).toEqual(['/t/accept', '/t/continue', '/t/continue', '/t/continue']);
    expect(progress[0]).toBe('Moving the site: copy documents (10 records copied)…');
  });

  it('continues a cancellation of a moving transfer until it has been rolled back', async () => {
    const calls: string[] = [];
    const answers = [reply(202, { status: 'cancelling' }), reply(202, { status: 'cancelling' }), reply(200, { status: 'cancelled' })];
    const progress: string[] = [];
    const result = await runTransferAction({
      url: '/t/cancel', body: { reason: 'Wrong site' }, continueUrl: '/t/continue', wait: async () => {}, onProgress: text => progress.push(text),
      fetchImpl: (async (url: string) => { calls.push(url); return answers.shift()!; }) as never,
    });
    expect(result).toEqual({ ok: true, body: { status: 'cancelled' } });
    expect(calls).toEqual(['/t/cancel', '/t/continue', '/t/continue']);
    expect(progress[0]).toContain('Cancelling');
  });

  it('stops on a refusal, on a publication that holds the site and on a domain change awaiting approval', async () => {
    const refused = await runTransferAction({ url: '/t/accept', body: {}, continueUrl: '/t/continue', wait: async () => {},
      fetchImpl: (async () => reply(409, { error: 'Mismatch', code: 'site_transfer_digest_mismatch' })) as never });
    expect(refused).toMatchObject({ ok: false, status: 409, message: 'Mismatch' });
    let count = 0;
    const waiting = await runTransferAction({ url: '/t/continue', body: {}, continueUrl: '/t/continue', wait: async () => {},
      fetchImpl: (async () => { count++; return reply(409, { error: 'A publication is running.', code: 'publication_in_progress', details: { retryable: true } }); }) as never });
    expect(waiting).toMatchObject({ ok: false, message: 'A publication is running.' });
    expect(count).toBe(1);
    count = 0;
    const approval = await runTransferAction({ url: '/t/continue', body: {}, continueUrl: '/t/continue', wait: async () => {},
      fetchImpl: (async () => { count++; return reply(409, { error: 'Approve the domain change first.', code: 'domain_cutover_pending', details: { retryable: true } }); }) as never });
    expect(approval).toMatchObject({ ok: false, message: 'Approve the domain change first.' });
    expect(count).toBe(1);
  });

  it('stops on a failed backup or verification and shows what did not match', async () => {
    let count = 0;
    const failed = await runTransferAction({ url: '/t/continue', body: {}, continueUrl: '/t/continue', wait: async () => {},
      fetchImpl: (async () => { count++; return reply(409, { error: 'The target did not pass verification.', code: 'site_transfer_verification_failed', details: { retryable: true, problems: [{ message: 'pages/p1 differs.' }] } }); }) as never });
    expect(failed).toMatchObject({ ok: false, message: 'The target did not pass verification. pages/p1 differs. Select Continue to copy and verify again.' });
    expect(count).toBe(1);
  });
});
